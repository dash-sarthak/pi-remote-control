/**
 * Phone ⇄ bridge WebSocket protocol. Every frame is one JSON object with a
 * `type` discriminator. The phone sends {@link ClientRequest}s; the bridge
 * answers each with one `response` carrying the same `id`, and pushes
 * {@link ServerMessage}s of the other types on its own. Session-scoped
 * messages carry `sessionId`, which multiplexes many pi sessions over one
 * socket. Validate every frame read from the socket with
 * {@link parseClientRequest} (bridge) or {@link isServerMessage} (phone).
 */

/**
 * Version the bridge announces in `hello`; bumped on any incompatible change.
 * 2: connections must authenticate (see `./pairing.ts`).
 * 3: `get_history`, the transcript with user photos and tool images shrunk for the phone.
 * 4: `heartbeat`, which the phone sends to notice a stalled socket.
 * 5: `run_command`, the user's own shell commands, and `runningCommands` in `get_history`.
 */
export const PROTOCOL_VERSION = 5;

/** A project directory the bridge allows sessions in. */
export interface ProjectSummary {
  /** Absolute, symlink-resolved path; the project's identity on the wire. */
  readonly cwd: string;
  /** Last path segment, for display. */
  readonly name: string;
}

/**
 * One pi session, stored on disk, running in the bridge, or both. Matches
 * the `{ id, title, modified, cwd }` shape of PiChat's `pi-serve`, plus `live`.
 */
export interface SessionSummary {
  /** pi's session id. */
  readonly id: string;
  /** Project the session belongs to. */
  readonly cwd: string;
  /** The session's display name, else its first prompt's first line, else `New session`. */
  readonly title: string;
  /** Last change, in milliseconds since the Unix epoch. */
  readonly modified: number;
  /** True while the bridge runs a pi process for this session. */
  readonly live: boolean;
}

/**
 * The longest edge, in pixels, of an image in a `get_history` result: a
 * user's photo or an image a tool handed back. Larger images come back
 * scaled down to it as JPEG, unless that would not make them smaller. Live
 * events carry images at full size.
 */
export const HISTORY_IMAGE_MAX_EDGE = 1280;

/**
 * How far a phone holds a session's history: pi's first `count` messages,
 * and their `fingerprint`, which the bridge computes and the phone keeps
 * as given. The empty history is `{ count: 0, fingerprint: '' }`.
 */
export interface HistoryMark {
  readonly count: number;
  readonly fingerprint: string;
}

/** A shell command the user started in a session with `run_command`, still running. */
export interface RunningCommand {
  /** The bridge's id for it, which its `bash_execution_*` events carry. */
  readonly id: string;
  readonly command: string;
  /** True when its output is kept from the model (terminal pi's `!!`). */
  readonly excludeFromContext: boolean;
  /** Every `delta` its `bash_execution_update` events carried so far, joined. */
  readonly output: string;
}

/**
 * A `get_history` answer: pi's messages from index `from` on (all of them
 * when `from` is 0), and the mark of the whole history, `count` messages
 * long, for the next request's `since`. `from` equals the request's
 * `since.count` when pi's first `since.count` messages still have that
 * fingerprint; otherwise (pi compacted or rewrote them, or `since` names
 * more than pi holds) it is 0 and every message comes back.
 * `from + messages.length === count`.
 *
 * `runningCommands` are the user's commands that have not ended yet; an
 * ended one is a `bashExecution` message instead. The two are read one
 * after the other, so a phone that hears a command start or end between its
 * request and this answer asks again.
 */
export interface HistoryResult extends HistoryMark {
  readonly messages: readonly unknown[];
  readonly from: number;
  readonly runningCommands: readonly RunningCommand[];
}

/** A pi RPC command forwarded verbatim to a session's pi process (pi's `docs/rpc-commands.md`). */
export interface PiCommand {
  readonly type: string;
  readonly [field: string]: unknown;
}

/**
 * A pi RPC event forwarded from a session's pi process (pi's `docs/json.md`),
 * or one of the two the bridge adds around pi's `bash_execution_update` for
 * a command the user runs (`run_command`), because pi announces neither its
 * start nor its end:
 *
 * - `bash_execution_start`: `{ id, command, excludeFromContext }`.
 * - `bash_execution_end`: `{ id, output, exitCode, cancelled }`. `output` is
 *   the whole output as pi stores it (its end, when long); `exitCode` is
 *   `null` when the command was stopped or could not run.
 */
export interface PiEvent {
  readonly type: string;
  readonly [field: string]: unknown;
}

/** Every phone → bridge request type. */
export const CLIENT_REQUEST_TYPES = [
  'heartbeat',
  'list_projects',
  'list_sessions',
  'create_session',
  'resume_session',
  'close_session',
  'get_history',
  'run_command',
  'pi_command',
] as const;

/** One of {@link CLIENT_REQUEST_TYPES}. */
export type ClientRequestType = (typeof CLIENT_REQUEST_TYPES)[number];

/**
 * A phone → bridge request. `id` is chosen by the phone and echoed by the
 * matching response.
 *
 * - `heartbeat`: a liveness probe, answered at once with no session involved; the phone sends
 *   one every interval while connected and drops the socket when one goes unanswered, which
 *   is the only way its app code can tell a stalled path from a live one (WebViews answer
 *   WebSocket pings themselves).
 * - `list_projects`: the bridge's allowlisted projects.
 * - `list_sessions`: stored and live sessions of one project, newest first.
 * - `create_session`: start a new pi session in an allowlisted project.
 * - `resume_session`: run a stored session again (or return it if already live).
 * - `close_session`: stop a live session's pi process; the session stays stored.
 * - `get_history`: a live session's messages, as pi's `get_messages` returns them, except
 *   that every image is shrunk to fit a phone screen (see
 *   {@link HISTORY_IMAGE_MAX_EDGE}), the user's own photos as much as a tool's
 *   screenshots. With `since` (a {@link HistoryMark} from an earlier answer) only the
 *   messages after it come back, when pi still holds exactly the messages it marks; see
 *   {@link HistoryResult}.
 * - `run_command`: run a shell command of the user's own in a live session's project, as
 *   terminal pi's `!` does. Answered once it has started; it may run for any length of time
 *   and outlives the connection. Every phone hears it as `bash_execution_*` events (see
 *   {@link PiEvent}), and pi stores its result in the session. With `excludeFromContext`
 *   (terminal pi's `!!`) the model never sees it. pi's `abort_bash` stops it.
 * - `pi_command`: send one pi RPC command to a live session; the result is pi's `data`.
 */
export type ClientRequest =
  | { readonly type: 'heartbeat'; readonly id: string }
  | { readonly type: 'list_projects'; readonly id: string }
  | { readonly type: 'list_sessions'; readonly id: string; readonly cwd: string }
  | { readonly type: 'create_session'; readonly id: string; readonly cwd: string }
  | { readonly type: 'resume_session'; readonly id: string; readonly sessionId: string }
  | { readonly type: 'close_session'; readonly id: string; readonly sessionId: string }
  | {
      readonly type: 'get_history';
      readonly id: string;
      readonly sessionId: string;
      readonly since?: HistoryMark;
    }
  | {
      readonly type: 'run_command';
      readonly id: string;
      readonly sessionId: string;
      readonly command: string;
      readonly excludeFromContext?: boolean;
    }
  | {
      readonly type: 'pi_command';
      readonly id: string;
      readonly sessionId: string;
      readonly command: PiCommand;
    };

/** The `result` of a successful response, by the type of the request it answers. */
export interface ResultByRequest {
  heartbeat: Record<string, never>;
  list_projects: { readonly projects: readonly ProjectSummary[] };
  list_sessions: { readonly sessions: readonly SessionSummary[] };
  create_session: { readonly session: SessionSummary };
  resume_session: { readonly session: SessionSummary };
  close_session: Record<string, never>;
  get_history: HistoryResult;
  run_command: Record<string, never>;
  pi_command: { readonly data: unknown };
}

/**
 * Every error code a response can carry:
 * `invalid_request` the frame is not JSON or not a valid request;
 * `project_not_allowed` the cwd is not in the bridge's allowlist;
 * `session_not_found` no stored or live session has that id in an allowed project;
 * `session_not_live` the session exists but has no running pi process;
 * `command_not_allowed` the pi command would replace the session behind the bridge's back;
 * `pi_rejected` pi answered the command with `success: false`;
 * `pi_unavailable` pi could not be started, timed out, or exited;
 * `internal_error` the bridge failed unexpectedly (details are in its log).
 */
export const ERROR_CODES = [
  'invalid_request',
  'project_not_allowed',
  'session_not_found',
  'session_not_live',
  'command_not_allowed',
  'pi_rejected',
  'pi_unavailable',
  'internal_error',
] as const;

/** One of {@link ERROR_CODES}. */
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Why a request failed. */
export interface BridgeError {
  readonly code: ErrorCode;
  /** Human-readable detail, safe to show to the user. */
  readonly message: string;
}

/** Why a live session stopped: `closed` on request, `exited` when its pi process ended on its own. */
export type SessionClosedReason = 'closed' | 'exited';

/**
 * A bridge → phone message.
 *
 * - `hello`: first frame on every connection.
 * - `response`: answers the request with the same `id` (`null` when the request had no usable id).
 * - `event`: a pi event from a live session, in the order pi emitted it.
 * - `session_closed`: a live session stopped; later requests to it fail with `session_not_live`.
 */
export type ServerMessage =
  | { readonly type: 'hello'; readonly protocolVersion: number }
  | {
      readonly type: 'response';
      readonly id: string | null;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly type: 'response';
      readonly id: string | null;
      readonly ok: false;
      readonly error: BridgeError;
    }
  | { readonly type: 'event'; readonly sessionId: string; readonly event: PiEvent }
  | {
      readonly type: 'session_closed';
      readonly sessionId: string;
      readonly reason: SessionClosedReason;
    };

/** Outcome of {@link parseClientRequest}. */
export type ParsedClientRequest =
  | { readonly ok: true; readonly request: ClientRequest }
  | {
      readonly ok: false;
      /** The frame's `id` when it was a non-empty string, so the error can be correlated. */
      readonly id: string | null;
      readonly reason: string;
    };

/**
 * Validates an untrusted phone → bridge frame.
 *
 * @param value - Output of `JSON.parse` on one socket frame.
 */
export function parseClientRequest(value: unknown): ParsedClientRequest {
  if (!isObject(value)) return reject(null, 'request is not a JSON object');
  const id = isNonEmptyString(value.id) ? value.id : null;
  if (id === null) return reject(null, 'request has no non-empty string "id"');
  const type = value.type;
  if (!(CLIENT_REQUEST_TYPES as readonly unknown[]).includes(type)) {
    return reject(id, `unknown request type ${JSON.stringify(type)}`);
  }
  switch (type as ClientRequestType) {
    case 'heartbeat':
    case 'list_projects':
      return accept(value);
    case 'list_sessions':
    case 'create_session':
      return isNonEmptyString(value.cwd)
        ? accept(value)
        : reject(id, `${String(type)} needs a non-empty string "cwd"`);
    case 'resume_session':
    case 'close_session':
      return isNonEmptyString(value.sessionId)
        ? accept(value)
        : reject(id, `${String(type)} needs a non-empty string "sessionId"`);
    case 'get_history':
      if (!isNonEmptyString(value.sessionId)) {
        return reject(id, 'get_history needs a non-empty string "sessionId"');
      }
      return value.since === undefined || isHistoryMark(value.since)
        ? accept(value)
        : reject(
            id,
            'get_history "since" must be { count: a whole number ≥ 0, fingerprint: a string }',
          );
    case 'run_command':
      if (!isNonEmptyString(value.sessionId)) {
        return reject(id, 'run_command needs a non-empty string "sessionId"');
      }
      if (!isNonEmptyString(value.command) || value.command.trim() === '') {
        return reject(id, 'run_command needs a "command" string that is not blank');
      }
      return value.excludeFromContext === undefined || typeof value.excludeFromContext === 'boolean'
        ? accept(value)
        : reject(id, 'run_command "excludeFromContext" must be a boolean');
    case 'pi_command':
      if (!isNonEmptyString(value.sessionId)) {
        return reject(id, 'pi_command needs a non-empty string "sessionId"');
      }
      return isObject(value.command) && isNonEmptyString(value.command.type)
        ? accept(value)
        : reject(id, 'pi_command needs a "command" object with a non-empty string "type"');
  }
}

/**
 * Returns true when `value` is a well-formed {@link ServerMessage}. Checks the
 * frame, not the contents of a success `result`.
 *
 * @param value - Output of `JSON.parse` on one socket frame.
 */
export function isServerMessage(value: unknown): value is ServerMessage {
  if (!isObject(value)) return false;
  switch (value.type) {
    case 'hello':
      return typeof value.protocolVersion === 'number';
    case 'response':
      if (value.id !== null && !isNonEmptyString(value.id)) return false;
      if (value.ok === true) return 'result' in value;
      return value.ok === false && isBridgeError(value.error);
    case 'event':
      return (
        isNonEmptyString(value.sessionId) &&
        isObject(value.event) &&
        isNonEmptyString(value.event.type)
      );
    case 'session_closed':
      return (
        isNonEmptyString(value.sessionId) &&
        (value.reason === 'closed' || value.reason === 'exited')
      );
    default:
      return false;
  }
}

/**
 * Returns true when `value` is a valid `result` for a successful response to
 * a request of type `type` (see {@link ResultByRequest}). Use on the phone
 * before reading a result; `pi_command` data and `get_history` messages are pi's and
 * are not checked further.
 *
 * @param type - The type of the request the response answers.
 * @param value - The response's untrusted `result`.
 */
export function isResultFor<T extends ClientRequestType>(
  type: T,
  value: unknown,
): value is ResultByRequest[T] {
  if (!isObject(value)) return false;
  switch (type) {
    case 'list_projects':
      return Array.isArray(value.projects) && value.projects.every(isProjectSummary);
    case 'list_sessions':
      return Array.isArray(value.sessions) && value.sessions.every(isSessionSummary);
    case 'create_session':
    case 'resume_session':
      return isSessionSummary(value.session);
    case 'heartbeat':
    case 'close_session':
    case 'run_command':
      return true;
    case 'get_history':
      return (
        Array.isArray(value.messages) &&
        isHistoryMark(value) &&
        isCount(value.from) &&
        value.from + value.messages.length === value.count &&
        Array.isArray(value.runningCommands) &&
        value.runningCommands.every(isRunningCommand)
      );
    case 'pi_command':
      return 'data' in value;
    default:
      return false;
  }
}

/**
 * Returns true when `value` has the shape of a {@link ProjectSummary}.
 *
 * @param value - Untrusted input.
 */
export function isProjectSummary(value: unknown): value is ProjectSummary {
  return isObject(value) && isNonEmptyString(value.cwd) && typeof value.name === 'string';
}

/**
 * Returns true when `value` has the shape of a {@link SessionSummary}.
 *
 * @param value - Untrusted input.
 */
export function isSessionSummary(value: unknown): value is SessionSummary {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.cwd) &&
    typeof value.title === 'string' &&
    typeof value.modified === 'number' &&
    typeof value.live === 'boolean'
  );
}

/**
 * Returns true when `value` has the shape of a {@link HistoryMark}.
 *
 * @param value - Untrusted input.
 */
export function isHistoryMark(value: unknown): value is HistoryMark {
  return isObject(value) && isCount(value.count) && typeof value.fingerprint === 'string';
}

function isRunningCommand(value: unknown): value is RunningCommand {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    typeof value.command === 'string' &&
    typeof value.excludeFromContext === 'boolean' &&
    typeof value.output === 'string'
  );
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isBridgeError(value: unknown): value is BridgeError {
  return (
    isObject(value) &&
    (ERROR_CODES as readonly unknown[]).includes(value.code) &&
    typeof value.message === 'string'
  );
}

function accept(value: Record<string, unknown>): ParsedClientRequest {
  return { ok: true, request: value as unknown as ClientRequest };
}

function reject(id: string | null, reason: string): ParsedClientRequest {
  return { ok: false, id, reason };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export * from './pairing.js';
