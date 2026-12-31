import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type {
  PiCommand,
  PiEvent,
  ProjectSummary,
  RunningCommand,
  SessionClosedReason,
  SessionSummary,
} from '@pirc/protocol';
import { forComponent, type Logger } from '../logging/logger.js';
import { PiRpcClient, PiRpcCommandError } from '../pi-rpc/client.js';
import { isObject } from '../pi-rpc/records.js';
import { BridgeRequestError } from './errors.js';
import { listStoredSessions, UNTITLED_SESSION, type StoredSession } from './session-store.js';

/**
 * pi commands that make a pi process load or start a different session. The
 * registry maps one process to one session id, so these are refused; the
 * phone uses `create_session` and `resume_session` instead.
 */
export const SESSION_SWITCHING_COMMANDS: readonly string[] = [
  'new_session',
  'switch_session',
  'fork',
  'clone',
];

/**
 * The tools every session offers the model: pi's defaults, fixed for all
 * sessions. Tool calls run without approval (auto mode); nothing else may
 * add tools (PLAN.md, "Tool policy").
 */
export const FIXED_TOOLS: readonly string[] = ['read', 'bash', 'edit', 'write'];

/**
 * pi flags every session process starts with, ahead of the config's
 * `pi.args`: exactly {@link FIXED_TOOLS}, no extensions, no MCP servers, and
 * no trust-gated project resources (`.pi/settings.json`, `.pi/extensions`,
 * project skills, `.pi/mcp.json`). Context files such as AGENTS.md still load.
 */
export const SESSION_PI_FLAGS: readonly string[] = [
  '--tools',
  FIXED_TOOLS.join(','),
  '--no-extensions',
  '--no-mcp',
  '--no-approve',
];

/**
 * Extension UI methods that block pi until the client answers (pi's
 * `docs/rpc-extension-ui.md`). Nobody is asked in auto mode, so the
 * registry cancels each one as it arrives.
 */
export const DIALOG_METHODS: readonly string[] = ['select', 'confirm', 'input', 'editor'];

/**
 * How much of a user's command's output, in characters, is sent while it
 * runs. A command that prints without end would otherwise fill the phone's
 * connection; past this the phone hears nothing more until the command's
 * end, which carries the output pi stores.
 */
export const LIVE_OUTPUT_LIMIT = 256 * 1024;

/** Options for {@link SessionRegistry}. */
export interface SessionRegistryOptions {
  /** Absolute, symlink-resolved project directories sessions may run in. */
  readonly projects: readonly string[];
  /** Session process executable and the extra arguments after `--mode rpc`. */
  readonly pi: { readonly command: string; readonly args: readonly string[] };
  /** Environment for session processes; also locates stored sessions (see `sessionDirFor`). */
  readonly env: NodeJS.ProcessEnv;
  readonly logger: Logger;
  /** Per-command deadline for session processes (default: `PiRpcClient`'s). */
  readonly requestTimeoutMs?: number;
  /** Shutdown grace period for session processes (default: `PiRpcClient`'s). */
  readonly closeGraceMs?: number;
}

interface LiveSession {
  readonly id: string;
  readonly cwd: string;
  readonly client: PiRpcClient;
  /** Title and time to report while pi has not written the session file yet. */
  readonly title: string;
  readonly startedAt: number;
  /** The user's commands still running, by id. */
  readonly commands: Map<string, RunningCommand>;
  closing: boolean;
}

type EventListener = (sessionId: string, event: PiEvent) => void;
type ClosedListener = (sessionId: string, reason: SessionClosedReason) => void;

/**
 * The bridge's sessions: the allowlisted projects, the sessions pi has stored
 * for them, and one `pi --mode rpc` process per live session, keyed by pi's
 * session id. Every process runs with {@link SESSION_PI_FLAGS}. Live sessions
 * outlive phone connections; they stop only on {@link close},
 * {@link closeAll}, or when their pi process exits.
 */
export class SessionRegistry {
  private readonly live = new Map<string, LiveSession>();
  private readonly resuming = new Map<string, Promise<SessionSummary>>();
  private readonly eventListeners = new Set<EventListener>();
  private readonly closedListeners = new Set<ClosedListener>();
  private readonly logger: Logger;

  /** @param options - Projects, how to run pi, and where to log. */
  constructor(private readonly options: SessionRegistryOptions) {
    this.logger = forComponent(options.logger, 'session-registry');
  }

  /** The allowlisted projects, in config order. */
  listProjects(): ProjectSummary[] {
    return this.options.projects.map((cwd) => ({ cwd, name: basename(cwd) }));
  }

  /**
   * Stored and live sessions of one project, newest first. A live session pi
   * has not written to disk yet is listed with its start time.
   *
   * @throws {BridgeRequestError} `project_not_allowed` when `cwd` is not allowlisted.
   */
  async listSessions(cwd: string): Promise<SessionSummary[]> {
    this.requireProject(cwd);
    const stored = await listStoredSessions(cwd, this.options.env);
    const summaries: SessionSummary[] = stored.map((session) => ({
      id: session.id,
      cwd: session.cwd,
      title: session.title,
      modified: session.modified,
      live: this.live.has(session.id),
    }));
    for (const session of this.live.values()) {
      if (session.cwd === cwd && !stored.some((entry) => entry.id === session.id)) {
        summaries.push(liveSummary(session));
      }
    }
    return summaries.sort((a, b) => b.modified - a.modified);
  }

  /**
   * Starts a new pi session in an allowlisted project.
   *
   * @throws {BridgeRequestError} `project_not_allowed` when `cwd` is not allowlisted.
   * @throws {PiRpcStartError | PiRpcTimeoutError | PiRpcExitedError} When pi cannot be started.
   */
  async create(cwd: string): Promise<SessionSummary> {
    this.requireProject(cwd);
    const session = await this.startSession(cwd, [], UNTITLED_SESSION);
    this.logger.info({ sessionId: session.id, cwd }, 'session created');
    return liveSummary(session);
  }

  /**
   * Runs a stored session again, or returns it unchanged when it is already live.
   * Concurrent resumes of one session share one pi process.
   *
   * @throws {BridgeRequestError} `session_not_found` when no allowlisted project stores it.
   * @throws {PiRpcStartError | PiRpcTimeoutError | PiRpcExitedError} When pi cannot be started.
   */
  async resume(sessionId: string): Promise<SessionSummary> {
    const running = this.live.get(sessionId);
    if (running !== undefined) return this.summaryOf(running);
    const pending = this.resuming.get(sessionId);
    if (pending !== undefined) return pending;
    const resumption = this.resumeStored(sessionId).finally(() => {
      this.resuming.delete(sessionId);
    });
    this.resuming.set(sessionId, resumption);
    return resumption;
  }

  /**
   * Stops a live session's pi process. The session stays stored and can be resumed.
   *
   * @throws {BridgeRequestError} `session_not_live` when the session has no pi process.
   */
  async close(sessionId: string): Promise<void> {
    const session = this.requireLive(sessionId);
    session.closing = true;
    await session.client.close();
  }

  /**
   * Sends one pi RPC command to a live session and returns pi's `data` (`null` when absent).
   *
   * @throws {BridgeRequestError} `command_not_allowed` for {@link SESSION_SWITCHING_COMMANDS},
   *   `session_not_live` when the session has no pi process.
   * @throws {PiRpcCommandError | PiRpcTimeoutError | PiRpcExitedError} As `PiRpcClient.request`.
   */
  async command(sessionId: string, command: PiCommand): Promise<unknown> {
    if (SESSION_SWITCHING_COMMANDS.includes(command.type)) {
      throw new BridgeRequestError(
        'command_not_allowed',
        `"${command.type}" would replace the session; use create_session or resume_session`,
      );
    }
    const session = this.requireLive(sessionId);
    const response = await session.client.request(command);
    return response.data ?? null;
  }

  /**
   * Starts a shell command of the user's own in a live session's project and
   * returns without waiting for it: its `bash_execution_*` events (see
   * `PiEvent` in `@pirc/protocol`) reach {@link onEvent} listeners, and pi
   * stores its result in the session. It has no deadline; pi's `abort_bash`
   * stops it.
   *
   * @param excludeFromContext - Whether its output is kept from the model.
   * @throws {BridgeRequestError} `session_not_live` when the session has no pi process.
   */
  runCommand(sessionId: string, command: string, excludeFromContext: boolean): void {
    const session = this.requireLive(sessionId);
    const id = `command-${randomUUID()}`;
    session.commands.set(id, { id, command, excludeFromContext, output: '' });
    this.logger.info({ sessionId, commandId: id }, 'user command started');
    this.emit(sessionId, { type: 'bash_execution_start', id, command, excludeFromContext });
    session.client
      .request({ type: 'bash', command, excludeFromContext }, { id, timeoutMs: null })
      .then(
        ({ data }) => {
          this.endCommand(session, id, isObject(data) ? data : {});
        },
        (error: unknown) => {
          this.logger.warn({ err: error, sessionId, commandId: id }, 'user command failed');
          this.endCommand(
            session,
            id,
            error instanceof PiRpcCommandError ? { output: error.message } : { cancelled: true },
          );
        },
      );
  }

  /**
   * The user's commands still running in a live session, oldest first.
   *
   * @throws {BridgeRequestError} `session_not_live` when the session has no pi process.
   */
  runningCommands(sessionId: string): RunningCommand[] {
    return [...this.requireLive(sessionId).commands.values()];
  }

  /**
   * Registers `listener` for every event of every live session, in each session's stream order:
   * pi's, and the start and end of the user's commands ({@link runCommand}).
   *
   * @returns A function that removes the listener.
   */
  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /**
   * Registers `listener` for live sessions stopping, whether closed or exited.
   *
   * @returns A function that removes the listener.
   */
  onClosed(listener: ClosedListener): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  /** Closes every live session; used on bridge shutdown. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((sessionId) => this.close(sessionId)));
  }

  private async resumeStored(sessionId: string): Promise<SessionSummary> {
    const stored = await this.findStored(sessionId);
    if (stored === undefined) {
      throw new BridgeRequestError(
        'session_not_found',
        `no allowlisted project has a session ${sessionId}`,
      );
    }
    const session = await this.startSession(
      stored.cwd,
      ['--session', stored.path],
      stored.title,
      stored.modified,
    );
    if (session.id !== sessionId) {
      await session.client.close();
      throw new Error(`pi opened session ${session.id} instead of ${sessionId} (${stored.path})`);
    }
    this.logger.info({ sessionId, cwd: stored.cwd }, 'session resumed');
    return this.summaryOf(session);
  }

  private async findStored(sessionId: string): Promise<StoredSession | undefined> {
    for (const cwd of this.options.projects) {
      const found = (await listStoredSessions(cwd, this.options.env)).find(
        (session) => session.id === sessionId,
      );
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private async startSession(
    cwd: string,
    sessionArgs: readonly string[],
    title: string,
    startedAt = Date.now(),
  ): Promise<LiveSession> {
    const client = await PiRpcClient.start({
      command: this.options.pi.command,
      args: ['--mode', 'rpc', ...SESSION_PI_FLAGS, ...this.options.pi.args, ...sessionArgs],
      cwd,
      env: this.options.env,
      logger: this.logger,
      ...(this.options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: this.options.requestTimeoutMs }),
      ...(this.options.closeGraceMs === undefined
        ? {}
        : { closeGraceMs: this.options.closeGraceMs }),
    });
    let id: string;
    try {
      id = sessionIdOf((await client.request({ type: 'get_state' })).data);
    } catch (error) {
      await client.close();
      throw error;
    }
    const session: LiveSession = {
      id,
      cwd,
      client,
      title,
      startedAt,
      commands: new Map(),
      closing: false,
    };
    this.live.set(id, session);
    client.onEvent((event) => {
      if (isDialogRequest(event)) this.cancelDialog(session, event);
      const heard = withinLiveLimit(session, event);
      if (heard !== null) this.emit(id, heard);
    });
    void client.exited.then((exit) => {
      this.live.delete(id);
      for (const commandId of [...session.commands.keys()]) {
        this.endCommand(session, commandId, { cancelled: true });
      }
      const reason: SessionClosedReason = session.closing ? 'closed' : 'exited';
      this.logger[reason === 'closed' ? 'info' : 'warn'](
        { sessionId: id, ...exit },
        'session stopped',
      );
      for (const listener of this.closedListeners) listener(id, reason);
    });
    return session;
  }

  private emit(sessionId: string, event: PiEvent): void {
    for (const listener of this.eventListeners) listener(sessionId, event);
  }

  /**
   * Announces the end of a user's command, once: the pi process's exit and
   * the command's own failure both report it.
   *
   * @param result - pi's `BashResult`; a missing output is the output heard so far.
   */
  private endCommand(
    session: LiveSession,
    id: string,
    result: Readonly<Record<string, unknown>>,
  ): void {
    const running = session.commands.get(id);
    if (running === undefined) return;
    session.commands.delete(id);
    const exitCode = typeof result.exitCode === 'number' ? result.exitCode : null;
    const cancelled = result.cancelled === true;
    this.logger.info(
      { sessionId: session.id, commandId: id, exitCode, cancelled },
      'user command ended',
    );
    this.emit(session.id, {
      type: 'bash_execution_end',
      id,
      output: typeof result.output === 'string' ? result.output : running.output,
      exitCode,
      cancelled,
    });
  }

  /** Answers a blocking extension dialog with `cancelled: true` so the session never waits on a person. */
  private cancelDialog(session: LiveSession, request: DialogRequest): void {
    this.logger.warn(
      { sessionId: session.id, dialogId: request.id, method: request.method, title: request.title },
      'cancelled an extension dialog (auto mode asks nobody)',
    );
    session.client
      .send({ type: 'extension_ui_response', id: request.id, cancelled: true })
      .catch((error: unknown) => {
        this.logger.warn(
          { err: error, sessionId: session.id },
          'could not cancel an extension dialog',
        );
      });
  }

  private async summaryOf(session: LiveSession): Promise<SessionSummary> {
    const stored = (await listStoredSessions(session.cwd, this.options.env)).find(
      (entry) => entry.id === session.id,
    );
    if (stored === undefined) return liveSummary(session);
    return {
      id: stored.id,
      cwd: stored.cwd,
      title: stored.title,
      modified: stored.modified,
      live: true,
    };
  }

  private requireProject(cwd: string): void {
    if (!this.options.projects.includes(cwd)) {
      throw new BridgeRequestError('project_not_allowed', `${cwd} is not an allowlisted project`);
    }
  }

  private requireLive(sessionId: string): LiveSession {
    const session = this.live.get(sessionId);
    if (session === undefined) {
      throw new BridgeRequestError('session_not_live', `session ${sessionId} is not running`);
    }
    return session;
  }
}

function liveSummary(session: LiveSession): SessionSummary {
  return {
    id: session.id,
    cwd: session.cwd,
    title: session.title,
    modified: session.startedAt,
    live: true,
  };
}

/**
 * Adds a user's command's output to what is kept of it, and cuts the event
 * at {@link LIVE_OUTPUT_LIMIT}.
 *
 * @returns The event to send, `null` once the limit is reached; any other event as it is.
 */
function withinLiveLimit(session: LiveSession, event: PiEvent): PiEvent | null {
  if (event.type !== 'bash_execution_update' || typeof event.id !== 'string') return event;
  const running = session.commands.get(event.id);
  if (running === undefined || typeof event.delta !== 'string') return event;
  const delta = event.delta.slice(0, LIVE_OUTPUT_LIMIT - running.output.length);
  if (delta === '') return null;
  session.commands.set(running.id, { ...running, output: running.output + delta });
  return { ...event, delta };
}

function sessionIdOf(state: unknown): string {
  if (isObject(state) && typeof state.sessionId === 'string' && state.sessionId.length > 0) {
    return state.sessionId;
  }
  throw new Error(`pi's get_state reported no session id: ${JSON.stringify(state)}`);
}

interface DialogRequest {
  readonly type: 'extension_ui_request';
  readonly id: string;
  readonly method: string;
  readonly title?: unknown;
}

function isDialogRequest(event: PiEvent): event is PiEvent & DialogRequest {
  return (
    event.type === 'extension_ui_request' &&
    typeof event.id === 'string' &&
    typeof event.method === 'string' &&
    DIALOG_METHODS.includes(event.method)
  );
}
