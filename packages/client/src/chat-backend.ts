import type { PiEvent, ResultByRequest, RunningCommand } from '@pirc/protocol';
import type { BridgeClient, ConnectionState, RequestWithoutId } from './bridge-client.js';
import { ChatStore, type StoredMark } from './chat-store.js';
import {
  BridgeRequestError,
  ConnectionLostError,
  NotConnectedError,
  ProtocolError,
} from './errors.js';
import { MemoryStore, type LocalStore } from './local-store.js';
import {
  createThinkingTimer,
  modelInfo,
  usageOf,
  wireMessage,
  wireEvent,
  type ChatUsage,
  type ModelInfo,
  type PiContextUsage,
  type PiSessionStats,
  type WireEvent,
  type WireImage,
  type WireMessage,
} from './pichat-wire.js';

/** A model and effort together, as PiChat's model sheet offers them. */
export interface ModelChoice {
  readonly provider: string;
  readonly model: string;
  readonly thinking: string;
}

/** A chat as PiChat's drawer lists it. */
export interface RecentChat {
  readonly id: string;
  readonly title: string;
  /** Last change, in milliseconds since the Unix epoch. */
  readonly modified: number;
  readonly cwd: string;
}

/** A chat a search found; `snippet` is the matched text beyond the title, empty for a title match. */
export interface SearchHit extends RecentChat {
  readonly snippet: string;
}

/** The folders a chat can run in. */
export interface Workspaces {
  /** The laptop's home directory, which the bridge does not report: always `null`. */
  readonly home: string | null;
  /** The folder a new chat starts in: the bridge's first project. */
  readonly defaultPath: string;
  /** Every allowlisted project. */
  readonly workspaces: readonly string[];
}

/** Options for {@link ChatBackend}. */
export interface ChatBackendOptions {
  readonly client: BridgeClient;
  /**
   * The phone's own storage, where chats, the chat list and the workspaces
   * are kept between launches. Default: a {@link MemoryStore}, which keeps
   * them only while the process lives.
   */
  readonly store?: LocalStore;
  /** How long a call waits for the connection to open before failing. Default 15 s. */
  readonly connectTimeoutMs?: number;
}

/** A chat's model, title and effort, as a snapshot shows them. */
interface ChatParts {
  readonly model: ModelInfo | null;
  readonly title: string | null;
  readonly thinking: string;
}

/** What a stream listener needs from a snapshot to start. */
interface SnapshotParts extends ChatParts {
  readonly messages: readonly WireMessage[];
}

/** The last history read from the bridge, and the bridge's mark of it. */
interface Synced {
  readonly messages: readonly WireMessage[];
  readonly mark: StoredMark;
}

/** A run this phone started, recorded from just before its prompt (pi-serve's `runs.mjs`). */
interface Recording extends SnapshotParts {
  readonly events: WireEvent[];
}

/** One attached stream. */
interface Listener {
  /** `pending` while its snapshot is read; `live` once it follows the session. */
  phase: 'pending' | 'live';
  /** Pending only: whether pi's state was read, so later run starts and ends count. */
  stateKnown: boolean;
  /** Pending only: a run start or end seen after the state was read. */
  runningSeen: boolean | undefined;
  /** Live only: true until the open reply has been introduced to it (see `deliverTo`). */
  joining: boolean;
  readonly deliver: (event: WireEvent) => void;
  readonly end: (settled: boolean) => void;
}

/** One block of the reply pi is streaming, as heard so far. */
interface HeardBlock {
  readonly kind: 'text' | 'thinking' | 'toolCall';
  text: string;
}

/** What the backend keeps per session it has seen events for. */
interface Track {
  timer: (event: WireEvent) => WireEvent[];
  recording: Recording | null;
  /**
   * The chat's messages as pi holds them now, in wire form, or `null` when
   * not known: read once with `get_history`, then kept current from pi's
   * own events (see `ChatBackend.history`). Forgotten whenever the
   * connection drops, the session's pi process closes, or pi emits an
   * event that may rewrite the transcript.
   */
  history: WireMessage[] | null;
  /** The history as it stood when last known, kept after `history` is forgotten, for a stream's first snapshot. */
  lastKnown: readonly WireMessage[] | null;
  /** The last history read from the bridge (or the store), which the next read asks only the rest of. */
  synced: Synced | null;
  /** The chat's model, title and effort, as last read from pi. */
  parts: ChatParts | null;
  /** Whether the agent was running, as last heard from pi. */
  running: boolean;
  /** How many of the agent's runs have been heard to start or settle, to tell whether one did during a read. */
  runNews: number;
  /**
   * The user's own commands still running, by id: as the last history read
   * listed them, then kept current from their events.
   */
  commands: Map<string, RunningCommand>;
  /** How many commands have been heard to start or end, to tell whether one did during a read. */
  commandNews: number;
  /**
   * The `resume_session` that made the session's pi process live, sent or
   * answered; `null` when it is not known to be live (never resumed, closed
   * since, or the connection dropped).
   */
  live: Promise<void> | null;
  /** How many of pi's events have been heard for the session, to tell whether any arrived during a read. */
  heardCount: number;
  /**
   * The reply pi is streaming, accumulated from its updates since its start
   * (or since the first update heard, when its start came before this
   * connection); `null` between replies. pi's RPC updates carry only the
   * update, never the partial message, so this is how a joining stream
   * learns what streamed before it came.
   */
  open: (HeardBlock | undefined)[] | null;
  readonly listeners: Set<Listener>;
}

/** pi's `get_state` fields the backend reads. */
interface PiState {
  readonly model?: unknown;
  readonly thinkingLevel?: unknown;
  readonly isStreaming?: unknown;
  readonly sessionName?: unknown;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

const UNKNOWN_PARTS: ChatParts = { model: null, title: null, thinking: 'off' };

function partsOf(state: PiState): ChatParts {
  return {
    model: modelInfo(state.model),
    title: typeof state.sessionName === 'string' ? state.sessionName : null,
    thinking: typeof state.thinkingLevel === 'string' ? state.thinkingLevel : 'off',
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

/** Whether the connection has ended for good: no wait will open it again. */
function isTerminal(state: ConnectionState): boolean {
  return (
    state.status === 'unpaired' || state.status === 'incompatible' || state.status === 'closed'
  );
}

/** Whether a failure only means the connection went away; the app retries those. */
function isDisconnect(error: unknown): boolean {
  return error instanceof ConnectionLostError || error instanceof NotConnectedError;
}

/** The block kind each of pi's assistant-message update types concerns. */
const UPDATE_KINDS: Readonly<Record<string, HeardBlock['kind']>> = {
  text_start: 'text',
  text_delta: 'text',
  thinking_start: 'thinking',
  thinking_delta: 'thinking',
  toolcall_start: 'toolCall',
  toolcall_delta: 'toolCall',
};

/** Folds one of pi's `assistantMessageEvent`s into the reply heard so far. */
function hear(open: (HeardBlock | undefined)[], update: unknown): void {
  if (
    !isRecord(update) ||
    typeof update.type !== 'string' ||
    typeof update.contentIndex !== 'number'
  ) {
    return;
  }
  const kind = UPDATE_KINDS[update.type];
  if (kind === undefined) return;
  const block = open[update.contentIndex] ?? { kind, text: '' };
  open[update.contentIndex] = block;
  if (
    (update.type === 'text_delta' || update.type === 'thinking_delta') &&
    typeof update.delta === 'string'
  ) {
    block.text += update.delta;
  }
}

/**
 * The events that open a reply for a stream that joins it mid-message: its
 * start, then each block heard so far with its whole text (a tool call's
 * arguments arrive with the reply's end).
 */
function introduce(open: readonly (HeardBlock | undefined)[]): WireEvent[] {
  const events: WireEvent[] = [{ type: 'message_start' }];
  open.forEach((block, index) => {
    if (block === undefined) return;
    events.push({ type: 'block_start', index, kind: block.kind });
    if (block.kind !== 'toolCall' && block.text !== '') {
      events.push({ type: 'block_delta', index, delta: block.text });
    }
  });
  return events;
}

/** The events that show a running command to a stream that starts after it did: its start and its output so far. */
function introduceCommand(command: RunningCommand): WireEvent[] {
  const { id, output } = command;
  const start = {
    type: 'bash_start',
    id,
    command: command.command,
    excluded: command.excludeFromContext,
  };
  return output === '' ? [start] : [start, { type: 'bash_output', id, delta: output }];
}

/**
 * Folds one of a user's command's events into the commands running.
 *
 * @returns Whether pi's transcript is the same after it: not once a command
 *   ends, which stores it, nor for a command this backend never heard start.
 */
function hearCommand(track: Track, event: PiEvent): boolean {
  const id = String(event.id);
  if (event.type === 'bash_execution_update') {
    const command = track.commands.get(id);
    if (command === undefined) return false;
    track.commands.set(id, { ...command, output: command.output + String(event.delta) });
    return true;
  }
  track.commandNews += 1;
  if (event.type === 'bash_execution_end') {
    track.commands.delete(id);
    return false;
  }
  track.commands.set(id, {
    id,
    command: String(event.command),
    excludeFromContext: event.excludeFromContext === true,
    output: '',
  });
  return true;
}

/** Whether anything of the chat's is running: the agent, or a command of the user's. */
function isBusy(track: Track): boolean {
  return track.running || track.commands.size > 0;
}

/**
 * pi's events that leave a transcript as it was, or only append to it with
 * `message_end` (pi's `docs/json.md`). Any other event (compaction, retries,
 * extension entries, an unknown one) may rewrite what pi holds, so a kept
 * history is dropped on hearing it and read again when next needed.
 */
const KEEPS_HISTORY: ReadonlySet<string> = new Set([
  'agent_start',
  'agent_end',
  'agent_settled',
  'turn_start',
  'turn_end',
  'message_start',
  'message_update',
  'message_end',
  'tool_execution_start',
  'tool_execution_update',
  'tool_execution_end',
  'queue_update',
  'session_info_changed',
  'thinking_level_changed',
]);

/** The events of a command the user runs (`run_command` in `@pirc/protocol`). */
const COMMAND_EVENTS: ReadonlySet<string> = new Set([
  'bash_execution_start',
  'bash_execution_update',
  'bash_execution_end',
]);

/** Forgets a track's kept history, remembering it as last known. */
function forgetHistory(track: Track): void {
  track.lastKnown = track.history ?? track.lastKnown;
  track.history = null;
}

/** Whether a pi event belongs to an assistant reply; pi streams updates for replies only. */
function isReplyEvent(event: PiEvent): boolean {
  if (event.type === 'message_update') return true;
  return isRecord(event.message) && event.message.role === 'assistant';
}

/**
 * PiChat's server API, over the bridge: what PiChat's `public/api.js` asked
 * of `pi-serve`, answered with bridge requests and pi RPC commands, in
 * PiChat's wire vocabulary (`pichat-wire.ts`). The phone app's `api.js`
 * binds PiChat's UI to one of these.
 *
 * A stream (`attach`) gives what pi-serve's did: a snapshot, the run so far,
 * then live events until `settled`. A run this backend prompted is recorded
 * from just before the prompt, so a stream attached after the send replays
 * it from its start; a run already streaming when a stream attaches is
 * joined mid-reply, its open message introduced with what streamed so far.
 *
 * The user's own commands (`runBash`) belong to the same stream: a chat
 * runs while its agent or any command does, and `settled` comes when the
 * last of them ends. A stream that starts while a command runs shows it with
 * its output so far, whichever phone started it, after a reconnect too.
 *
 * A chat's history is read from the bridge once and then kept current from
 * pi's events, so sending, reattaching after a run, and coming back to the
 * app cost no transcript transfer. After each run settles, and whenever the
 * kept history is forgotten (the connection drops, the session's pi process
 * closes, or pi emits an event that may rewrite it), it is read again with
 * `get_history` `since` the last read's mark, so the bridge sends only what
 * pi appended since; the whole history comes only when pi rewrote it.
 *
 * Everything read is kept on the phone's {@link LocalStore} too (see
 * {@link ChatStore}). A stream starts with a snapshot of the chat as the
 * phone last knew it, before the bridge answers or while it is unreachable,
 * and then a second snapshot only if the bridge's differs. The chat list and
 * workspaces come from the store while the connection is not open, and
 * search finds words in every stored chat.
 *
 * Every call waits for the connection to open (up to `connectTimeoutMs`),
 * except a stream, which waits however long it takes. A dropped connection
 * ends every live stream unsettled; the app reattaches, which reads the
 * session again.
 */
export class ChatBackend {
  private readonly client: BridgeClient;
  private readonly store: ChatStore;
  private readonly connectTimeoutMs: number;
  private readonly tracks = new Map<string, Track>();
  private readonly stops: (() => void)[];
  /** Saves and reads started in the background, until they finish. */
  private readonly background = new Set<Promise<void>>();

  /** @param options - The connection and storage to use. */
  constructor(options: ChatBackendOptions) {
    this.client = options.client;
    this.store = new ChatStore(options.store ?? new MemoryStore());
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.stops = [
      this.client.onEvent((sessionId, event) => {
        this.heard(sessionId, event);
      }),
      this.client.onStateChange((state) => {
        if (state.status !== 'open') this.dropped();
      }),
      this.client.onSessionClosed((sessionId) => {
        const track = this.trackOf(sessionId);
        forgetHistory(track);
        track.live = null;
        track.running = false;
        track.commands.clear();
      }),
    ];
  }

  /** Stops listening to the connection; open streams end unsettled. */
  dispose(): void {
    for (const stop of this.stops) stop();
    this.dropped();
  }

  /**
   * Resolves once everything this backend has heard and read so far is
   * saved on the phone, background reads after a run included.
   */
  async whenSaved(): Promise<void> {
    while (this.background.size > 0) await Promise.allSettled([...this.background]);
  }

  /**
   * The bridge's projects as PiChat's workspaces; the ones last saved on
   * the phone while the connection is not open.
   */
  async workspaces(): Promise<Workspaces> {
    if (this.client.state.status !== 'open') {
      const saved = await this.store.workspaces();
      if (saved !== null) return saved;
    }
    const { projects } = await this.request({ type: 'list_projects' });
    const first = projects[0];
    if (first === undefined) throw new Error('the bridge allowlists no projects');
    const workspaces = {
      home: null,
      defaultPath: first.cwd,
      workspaces: projects.map((project) => project.cwd),
    };
    await this.store.saveWorkspaces(workspaces);
    return workspaces;
  }

  /**
   * The bridge's projects as PiChat's workspaces, waiting out any outage
   * however long it lasts when none are saved on the phone: for the app's
   * boot, which has nothing to show until it knows them.
   *
   * @throws `NotConnectedError` once the connection has ended for good
   *   (unpaired, incompatible or closed).
   */
  async waitForWorkspaces(): Promise<Workspaces> {
    for (;;) {
      try {
        return await this.workspaces();
      } catch (error) {
        if (!isDisconnect(error) || isTerminal(this.client.state)) throw error;
      }
    }
  }

  /**
   * Every project's chats, newest first; the list last saved on the phone
   * while the connection is not open.
   *
   * @param limit - The most to return.
   */
  async recent(limit: number): Promise<RecentChat[]> {
    if (this.client.state.status !== 'open') {
      const saved = await this.store.recents();
      if (saved !== null) return saved.slice(0, limit);
    }
    const { projects } = await this.request({ type: 'list_projects' });
    const lists = await Promise.all(
      projects.map((project) => this.request({ type: 'list_sessions', cwd: project.cwd })),
    );
    const all = lists
      .flatMap(({ sessions }) => sessions)
      .sort((a, b) => b.modified - a.modified)
      .map(({ id, title, modified, cwd }) => ({ id, title, modified, cwd }));
    await this.store.saveRecents(all);
    return all.slice(0, limit);
  }

  /**
   * Chats whose title, or whose text as saved on the phone (what you and
   * the assistant wrote), contains `query`, case ignored, newest first. A
   * text match carries a snippet around it; a title match an empty one.
   * Works offline over the saved chat list.
   *
   * @param query - The text to find; blank finds nothing.
   * @param limit - The most to return.
   */
  async search(query: string, limit = 30): Promise<SearchHit[]> {
    const needle = query.trim().toLowerCase();
    if (needle === '') return [];
    const all = await this.recent(Number.POSITIVE_INFINITY);
    const snippets = new Map(
      (await this.store.search(needle)).map((hit) => [hit.id, hit.snippet] as const),
    );
    return all
      .filter((chat) => chat.title.toLowerCase().includes(needle) || snippets.has(chat.id))
      .slice(0, limit)
      .map((chat) => ({
        ...chat,
        snippet: chat.title.toLowerCase().includes(needle) ? '' : (snippets.get(chat.id) ?? ''),
      }));
  }

  /**
   * Starts a chat in `cwd`, on `choice` when pi has its model, else on pi's default.
   *
   * @returns Its id and the model and effort it runs on.
   */
  async create(
    cwd: string,
    choice: ModelChoice | null,
  ): Promise<{ id: string; model: ModelInfo | null; thinking: string | null }> {
    const { session } = await this.request({ type: 'create_session', cwd });
    this.trackOf(session.id).live = Promise.resolve();
    if (choice !== null) {
      try {
        await this.applyChoice(session.id, choice);
      } catch (error) {
        // pi-serve's rule: a choice whose model this pi lacks leaves the chat on its default.
        if (!(error instanceof BridgeRequestError && error.code === 'pi_rejected')) throw error;
      }
    }
    const state = await this.state(session.id);
    this.trackOf(session.id).parts = partsOf(state);
    return {
      id: session.id,
      model: modelInfo(state.model),
      thinking: typeof state.thinkingLevel === 'string' ? state.thinkingLevel : null,
    };
  }

  /**
   * Opens chat `id`, or creates a chat in `cwd` when `id` is null. An
   * existing chat answers at once, so the app can show it from the phone;
   * its pi process is started (`resume_session`) in the background, and
   * every call that needs it waits for that.
   *
   * @returns The chat's id.
   */
  async open(cwd: string, id: string | null): Promise<string> {
    if (id === null) return (await this.create(cwd, null)).id;
    void this.ensureLive(id);
    return Promise.resolve(id);
  }

  /**
   * Puts a chat on a model and effort.
   *
   * @returns The model and effort pi applied (pi clamps an effort the model lacks).
   * @throws `BridgeRequestError` (`pi_rejected`) when pi has no such model.
   */
  async setChoice(
    id: string,
    choice: ModelChoice,
  ): Promise<{ model: ModelInfo; thinking: string }> {
    await this.applyChoice(id, choice);
    const state = await this.state(id);
    const model = modelInfo(state.model);
    if (model === null) throw new Error('pi reports no model for the chat');
    this.trackOf(id).parts = partsOf(state);
    return {
      model,
      thinking: typeof state.thinkingLevel === 'string' ? state.thinkingLevel : 'off',
    };
  }

  /**
   * Sends a prompt. On an idle chat it starts a run, recorded for streams
   * attached after; mid-reply it is queued for the agent's next step (pi's
   * steering).
   *
   * @returns Whether it joined a running reply.
   */
  async prompt(
    id: string,
    text: string,
    images: readonly WireImage[],
  ): Promise<{ queued: boolean }> {
    const message: Record<string, unknown> = { type: 'prompt', message: text };
    if (images.length > 0) {
      message.images = images.map((image) => ({ type: 'image', ...image }));
    }
    const state = await this.state(id);
    if (state.isStreaming === true) {
      return {
        queued:
          (await this.sendPrompt(id, { ...message, streamingBehavior: 'steer' })) === 'queued',
      };
    }
    const messages = await this.history(id);
    const track = this.trackOf(id);
    track.parts = partsOf(state);
    track.recording = {
      messages,
      ...track.parts,
      events: [...track.commands.values()].flatMap(introduceCommand),
    };
    // A command that ends before pi's `agent_start` is heard must not settle the chat.
    track.running = true;
    const notStarted = (): void => {
      track.recording = null;
      track.running = false;
    };
    try {
      const disposition = await this.sendPrompt(id, message);
      if (disposition === 'handled') notStarted();
      return { queued: disposition === 'queued' };
    } catch (error) {
      notStarted();
      throw error;
    }
  }

  /**
   * Runs a shell command of the user's own in the chat's folder on the
   * laptop, and returns once it has started; streams follow it to its end.
   *
   * @param excluded - Whether its output is kept from the model.
   */
  async runBash(id: string, command: string, excluded: boolean): Promise<void> {
    await this.liveRequest(id, {
      type: 'run_command',
      sessionId: id,
      command,
      excludeFromContext: excluded,
    });
  }

  /**
   * Stops the chat's run and the user's commands. Messages still queued are taken off the queue first.
   *
   * @returns The queued messages the stop handed back, steering first.
   */
  async abort(id: string): Promise<string[]> {
    const cleared = await this.piCommand(id, { type: 'clear_queue' });
    const restored = isRecord(cleared)
      ? [cleared.steering, cleared.followUp].flatMap((list) =>
          Array.isArray(list) ? list.map((each) => String(each)) : [],
        )
      : [];
    if (this.trackOf(id).commands.size > 0) await this.piCommand(id, { type: 'abort_bash' });
    await this.piCommand(id, { type: 'abort' });
    return restored;
  }

  /** The chat's context-window use and spend, as pi reports them. */
  async usage(id: string): Promise<ChatUsage> {
    const stats = (await this.piCommand(id, { type: 'get_session_stats' })) as PiSessionStats & {
      readonly contextUsage?: PiContextUsage;
    };
    return usageOf(stats, stats.contextUsage);
  }

  /**
   * Follows a chat: a `snapshot` (its stored messages and whether it runs),
   * then the run so far and its live events until `settled`. When the phone
   * knows the chat already, a first snapshot shows it as last known before
   * the bridge is asked, and the bridge's snapshot follows only if it
   * differs. Waits for the connection however long that takes.
   *
   * @param onEvent - Called with each wire event, in order.
   * @param signal - Ends the stream; the call then rejects with an `AbortError`.
   * @returns `true` once `settled` was delivered; `false` when the connection dropped first.
   */
  attach(id: string, onEvent: (event: WireEvent) => void, signal: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      const track = this.trackOf(id);
      const listener: Listener = {
        phase: 'pending',
        stateKnown: false,
        runningSeen: undefined,
        joining: false,
        deliver: onEvent,
        end: (settled) => {
          track.listeners.delete(listener);
          signal.removeEventListener('abort', aborted);
          resolve(settled);
        },
      };
      const aborted = (): void => {
        track.listeners.delete(listener);
        reject(abortError());
      };
      signal.addEventListener('abort', aborted, { once: true });
      track.listeners.add(listener);

      const recording = track.recording;
      if (recording !== null) {
        listener.phase = 'live';
        onEvent(this.snapshot(recording, true));
        for (const event of recording.events) onEvent(event);
        return;
      }
      let shown: string | null = null;
      let answered = false;
      this.lastKnown(id).then(
        (known) => {
          if (known === null || answered || !track.listeners.has(listener)) return;
          const first = this.opening(track, known, known.running);
          shown = JSON.stringify(first);
          for (const event of first) onEvent(event);
        },
        () => {
          // A store that cannot be read only means no early snapshot; the bridge's follows.
        },
      );
      this.follow(id, listener).then(
        (parts) => {
          answered = true;
          if (!track.listeners.has(listener)) return;
          const running = listener.runningSeen ?? parts.running;
          listener.phase = 'live';
          listener.joining = running;
          const opening = this.opening(track, parts, running);
          if (JSON.stringify(opening) !== shown) for (const event of opening) onEvent(event);
          if (!running && track.commands.size === 0) {
            onEvent({ type: 'settled' });
            listener.end(true);
          }
        },
        (error: unknown) => {
          if (!track.listeners.has(listener)) return;
          if (isDisconnect(error)) {
            listener.end(false);
            return;
          }
          track.listeners.delete(listener);
          signal.removeEventListener('abort', aborted);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  /**
   * The chat as the phone last knew it, without asking the bridge: what
   * this backend heard, else what the store holds; `null` for a chat the
   * phone never read.
   */
  private async lastKnown(
    id: string,
  ): Promise<(SnapshotParts & { readonly running: boolean }) | null> {
    const track = this.trackOf(id);
    const messages = track.history ?? track.lastKnown;
    if (messages !== null && track.parts !== null) {
      return { ...track.parts, messages: [...messages], running: track.running };
    }
    const saved = await this.store.chat(id);
    if (saved === null) return null;
    const { model, title, thinking } = saved;
    return { messages: saved.messages, model, title, thinking, running: false };
  }

  /**
   * Reads the chat for a stream, starting over after each disconnect until
   * it succeeds, the connection ends for good, or the stream goes away.
   */
  private async follow(
    id: string,
    listener: Listener,
  ): Promise<SnapshotParts & { readonly running: boolean }> {
    const track = this.trackOf(id);
    for (;;) {
      if (!track.listeners.has(listener)) throw abortError();
      try {
        return await this.readForStream(id, listener);
      } catch (error) {
        if (!isDisconnect(error) || isTerminal(this.client.state)) throw error;
        listener.stateKnown = false;
        listener.runningSeen = undefined;
      }
    }
  }

  /** Waits for the connection, then reads the chat's state and messages, marking the listener between. */
  private async readForStream(
    id: string,
    listener: Listener,
  ): Promise<SnapshotParts & { readonly running: boolean }> {
    await this.connected(null);
    const state = await this.state(id);
    listener.stateKnown = true;
    const parts = partsOf(state);
    this.trackOf(id).parts = parts;
    const messages = await this.history(id);
    return { ...parts, messages, running: state.isStreaming === true };
  }

  /** What a stream starts with: the chat's snapshot, then the user's commands still running. */
  private opening(track: Track, parts: SnapshotParts, running: boolean): WireEvent[] {
    const commands = [...track.commands.values()];
    return [
      this.snapshot(parts, running || commands.length > 0),
      ...commands.flatMap(introduceCommand),
    ];
  }

  private snapshot(parts: SnapshotParts, running: boolean): WireEvent {
    return {
      type: 'snapshot',
      running,
      messages: parts.messages,
      model: parts.model,
      title: parts.title,
      thinking: parts.thinking,
    };
  }

  /** Routes one of pi's events for `sessionId` to the recording and the streams. */
  private heard(sessionId: string, event: PiEvent): void {
    const track = this.trackOf(sessionId);
    track.heardCount += 1;
    if (event.type === 'agent_start' || event.type === 'agent_settled') {
      track.running = event.type === 'agent_start';
      track.runNews += 1;
    }
    const keepsHistory = COMMAND_EVENTS.has(event.type)
      ? hearCommand(track, event)
      : KEEPS_HISTORY.has(event.type);
    if (track.history !== null) {
      if (!keepsHistory) {
        forgetHistory(track);
      } else if (event.type === 'message_end') {
        const message = wireMessage(event.message);
        if (message !== null) track.history.push(message);
      }
    }
    for (const listener of track.listeners) {
      if (listener.phase !== 'pending' || !listener.stateKnown) continue;
      if (event.type === 'agent_start') listener.runningSeen = true;
      if (event.type === 'agent_settled') listener.runningSeen = false;
    }
    if (event.type === 'message_start' && isReplyEvent(event)) track.open = [];
    if (event.type === 'message_update') {
      track.open ??= [];
      hear(track.open, event.assistantMessageEvent);
    }
    const wired = wireEvent(event);
    if (event.type === 'message_end' && isReplyEvent(event)) track.open = null;
    if (wired === null) return;
    // The chat settles when the last of the agent and the user's commands ends.
    const settles =
      (event.type === 'agent_settled' || event.type === 'bash_execution_end') && !isBusy(track);
    const timed = track.timer(wired).filter((each) => each.type !== 'settled');
    if (settles) timed.push(...track.timer({ type: 'settled' }));
    track.recording?.events.push(...timed);
    for (const listener of [...track.listeners]) {
      if (listener.phase === 'live') this.deliverTo(listener, event, timed, track.open);
    }
    if (settles) {
      track.recording = null;
      if (track.synced !== null || track.history !== null) {
        this.inBackground(this.readAfterRun(sessionId));
      }
      for (const listener of [...track.listeners]) {
        if (listener.phase === 'live') listener.end(true);
      }
    }
  }

  /**
   * Delivers one pi event's wire events to a live stream. A stream that
   * joined while pi ran may meet a reply whose start it never saw: PiChat
   * would fold that reply's updates into the previous reply, so the first
   * update instead introduces the reply as heard so far, this update
   * included, and a bare end gets its start.
   */
  private deliverTo(
    listener: Listener,
    event: PiEvent,
    timed: readonly WireEvent[],
    open: readonly (HeardBlock | undefined)[] | null,
  ): void {
    if (listener.joining && isReplyEvent(event)) {
      listener.joining = false;
      if (event.type === 'message_update') {
        for (const each of introduce(open ?? [])) listener.deliver(each);
        return;
      }
      if (event.type === 'message_end') listener.deliver({ type: 'message_start' });
    }
    for (const each of timed) listener.deliver(each);
  }

  /**
   * After a run, reads what it appended (only that: `since` the last read)
   * and the chat's state, and saves the chat, so the next launch opens it as
   * it stands.
   */
  private async readAfterRun(id: string): Promise<void> {
    const state = await this.state(id);
    this.trackOf(id).parts = partsOf(state);
    await this.sync(id);
  }

  /**
   * Runs work nobody awaits, for {@link ChatBackend.whenSaved}. Its failure
   * is dropped: background work only saves or refreshes what the phone
   * keeps, and the next read that someone awaits tries again and reports.
   */
  private inBackground(work: Promise<void>): void {
    const tracked = work.catch(() => undefined);
    this.background.add(tracked);
    void tracked.then(() => this.background.delete(tracked));
  }

  /**
   * The connection left `open`: what was recorded or timed may have missed
   * events, and the bridge may have restarted every pi process. Live streams
   * end unsettled; a stream still reading retries once the connection opens.
   */
  private dropped(): void {
    for (const track of this.tracks.values()) {
      track.recording = null;
      track.open = null;
      forgetHistory(track);
      track.live = null;
      track.timer = createThinkingTimer();
      for (const listener of [...track.listeners]) {
        if (listener.phase === 'live') listener.end(false);
      }
    }
  }

  private trackOf(id: string): Track {
    let track = this.tracks.get(id);
    if (track === undefined) {
      track = {
        timer: createThinkingTimer(),
        recording: null,
        open: null,
        history: null,
        lastKnown: null,
        synced: null,
        parts: null,
        running: false,
        runNews: 0,
        commands: new Map(),
        commandNews: 0,
        live: null,
        heardCount: 0,
        listeners: new Set(),
      };
      this.tracks.set(id, track);
    }
    return track;
  }

  private async sendPrompt(id: string, command: Record<string, unknown>): Promise<string> {
    const data = await this.piCommand(id, { type: 'prompt', ...command });
    return isRecord(data) && typeof data.disposition === 'string' ? data.disposition : 'started';
  }

  private async applyChoice(id: string, choice: ModelChoice): Promise<void> {
    await this.piCommand(id, {
      type: 'set_model',
      provider: choice.provider,
      modelId: choice.model,
    });
    await this.piCommand(id, { type: 'set_thinking_level', level: choice.thinking });
  }

  private async state(id: string): Promise<PiState> {
    const track = this.trackOf(id);
    const newsBefore = track.runNews;
    const data = await this.piCommand(id, { type: 'get_state' });
    const state: PiState = isRecord(data) ? data : {};
    // A run heard to start or settle meanwhile is newer than the answer, or agrees with it.
    if (track.runNews === newsBefore) track.running = state.isStreaming === true;
    return state;
  }

  /** The chat's messages: a copy of the kept history, or read with {@link ChatBackend.sync}. */
  private async history(id: string): Promise<WireMessage[]> {
    const track = this.trackOf(id);
    if (track.history !== null) return [...track.history];
    return this.sync(id);
  }

  /**
   * Reads the chat's messages from the bridge, `since` the last read (this
   * backend's, else the store's), and saves the chat. The result is kept as
   * the history only when no event for the session arrived while the read
   * was in flight. pi may emit events just after answering, and those can
   * reach the phone before the answer does; with none in between, the
   * answer is the transcript as it stands, and every later event follows it
   * on the socket, in order.
   *
   * The answer also lists the user's commands still running. One heard to
   * start or end while the read was in flight may be missing from it, or be
   * listed though it ended, so the chat is then read again.
   */
  private async sync(id: string): Promise<WireMessage[]> {
    const track = this.trackOf(id);
    if (track.synced === null) {
      const saved = await this.store.chat(id);
      // Another read may have finished while the store was read; its result is newer.
      if (saved?.mark != null && this.trackOf(id).synced === null) {
        track.synced = {
          messages: saved.messages.slice(0, saved.mark.wireCount),
          mark: saved.mark,
        };
      }
    }
    const base = track.synced;
    const heardBefore = track.heardCount;
    const commandNewsBefore = track.commandNews;
    const answer = await this.liveRequest(
      id,
      base === null
        ? { type: 'get_history', sessionId: id }
        : {
            type: 'get_history',
            sessionId: id,
            since: { count: base.mark.count, fingerprint: base.mark.fingerprint },
          },
    );
    const fresh = answer.messages.flatMap((message: unknown) => wireMessage(message) ?? []);
    let messages: WireMessage[];
    if (answer.from === 0) messages = fresh;
    else if (base !== null && answer.from === base.mark.count)
      messages = [...base.messages, ...fresh];
    else throw new ProtocolError(`get_history answered from ${String(answer.from)}, not asked for`);
    track.synced = {
      messages,
      mark: { count: answer.count, fingerprint: answer.fingerprint, wireCount: messages.length },
    };
    if (track.heardCount === heardBefore) track.history = [...messages];
    else forgetHistory(track);
    track.lastKnown = messages;
    track.commands = new Map(answer.runningCommands.map((command) => [command.id, command]));
    if (track.commandNews !== commandNewsBefore) return this.sync(id);
    this.inBackground(this.save(id));
    return [...messages];
  }

  /** Saves the chat as last read, with what was heard since, on the phone. */
  private async save(id: string): Promise<void> {
    const track = this.trackOf(id);
    const synced = track.synced;
    if (synced === null) return;
    await this.store.saveChat({
      id,
      messages: track.history ?? synced.messages,
      mark: synced.mark,
      ...(track.parts ?? UNKNOWN_PARTS),
    });
  }

  /**
   * Starts the session's pi process unless it is known to be live; every
   * caller shares one `resume_session`. A failed resume is forgotten, so
   * the next caller tries again.
   */
  private ensureLive(id: string): Promise<void> {
    const track = this.trackOf(id);
    if (track.live === null) {
      const live = this.request({ type: 'resume_session', sessionId: id }).then(() => undefined);
      track.live = live;
      live.catch(() => {
        if (track.live === live) track.live = null;
      });
    }
    return track.live;
  }

  /**
   * Sends a request that needs the session's pi process, starting it
   * first. When the bridge says it is not live (it stopped without this
   * phone hearing), starts it again and retries once.
   */
  private async liveRequest<R extends RequestWithoutId>(
    id: string,
    request: R,
  ): Promise<ResultByRequest[R['type']]> {
    await this.ensureLive(id);
    try {
      return await this.request(request);
    } catch (error) {
      if (!(error instanceof BridgeRequestError && error.code === 'session_not_live')) throw error;
      this.trackOf(id).live = null;
      await this.ensureLive(id);
      return this.request(request);
    }
  }

  private async piCommand(
    id: string,
    command: { readonly type: string; readonly [field: string]: unknown },
  ): Promise<unknown> {
    const { data } = await this.liveRequest(id, { type: 'pi_command', sessionId: id, command });
    return data;
  }

  private async request<R extends RequestWithoutId>(
    request: R,
  ): Promise<ResultByRequest[R['type']]> {
    await this.connected(this.connectTimeoutMs);
    return this.client.request(request);
  }

  /**
   * Resolves once the connection is open; rejects when it ends for good or
   * takes longer than `timeoutMs` (never, when `null`).
   */
  private connected(timeoutMs: number | null): Promise<void> {
    const settledState = (state: ConnectionState): 'open' | 'failed' | 'wait' => {
      if (state.status === 'open') return 'open';
      if (
        state.status === 'unpaired' ||
        state.status === 'incompatible' ||
        state.status === 'closed'
      ) {
        return 'failed';
      }
      return 'wait';
    };
    const now = settledState(this.client.state);
    if (now === 'open') return Promise.resolve();
    if (now === 'failed') return Promise.reject(new NotConnectedError(this.client.state.status));
    return new Promise<void>((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              stop();
              reject(new NotConnectedError(this.client.state.status));
            }, timeoutMs);
      const stop = this.client.onStateChange((state) => {
        const next = settledState(state);
        if (next === 'wait') return;
        clearTimeout(timer);
        stop();
        if (next === 'open') resolve();
        else reject(new NotConnectedError(state.status));
      });
    });
  }
}
