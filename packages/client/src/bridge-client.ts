import {
  AUTH_CHECK_PATH,
  authorizationHeader,
  CLOSE_CODE_UNPAIRED,
  isResultFor,
  isServerMessage,
  PROTOCOL_VERSION,
  type ClientRequest,
  type PiEvent,
  type ResultByRequest,
  type ServerMessage,
  type SessionClosedReason,
} from '@pirc/protocol';
import {
  BridgeRequestError,
  ConnectionLostError,
  NotConnectedError,
  ProtocolError,
  RequestTimeoutError,
} from './errors.js';
import { httpBaseOf, type FetchLike, type OpenSocket, type WebSocketLike } from './platform.js';

/** Delays between reconnection attempts, by default; the last one repeats. */
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 1_000, 2_000, 5_000, 10_000];

/**
 * How often a heartbeat request is sent while the connection is open, by
 * default. A heartbeat still unanswered when the next is due means no frame is
 * coming back: the socket is declared stalled and dropped, so a dead path
 * lasts at most two intervals instead of the ~90 s TCP takes on mobile data.
 */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;

/** How long a request may wait for its response, by default. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Where the connection stands.
 *
 * - `connecting`: a socket is opening (until the bridge's `hello`).
 * - `open`: requests can be sent; events arrive.
 * - `waiting`: the connection dropped or failed; another attempt starts in `retryInMs`.
 * - `unpaired`: terminal; the bridge refused the secret (pair again).
 * - `incompatible`: terminal; the bridge speaks another protocol version (update one side).
 * - `closed`: terminal; {@link BridgeClient.close} was called.
 */
export type ConnectionState =
  | { readonly status: 'connecting'; readonly attempt: number }
  | { readonly status: 'open' }
  | { readonly status: 'waiting'; readonly attempt: number; readonly retryInMs: number }
  | { readonly status: 'unpaired'; readonly reason: string }
  | { readonly status: 'incompatible'; readonly bridgeVersion: number }
  | { readonly status: 'closed' };

/** A request as the caller writes it; the client assigns `id`. */
export type RequestWithoutId = ClientRequest extends infer R
  ? R extends ClientRequest
    ? Omit<R, 'id'>
    : never
  : never;

/** Options for {@link BridgeClient}. */
export interface BridgeClientOptions {
  /** `ws://host:port` of the bridge. */
  readonly url: string;
  /** This phone's paired secret. */
  readonly secret: string;
  readonly openSocket: OpenSocket;
  /** Used for the `GET /auth` check that tells "unpaired" from "unreachable". */
  readonly fetch: FetchLike;
  /** Defaults to {@link DEFAULT_RETRY_DELAYS_MS}. */
  readonly retryDelaysMs?: readonly number[];
  /** Defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
  readonly requestTimeoutMs?: number;
  /**
   * Interval between heartbeat requests while the connection is open; defaults
   * to {@link DEFAULT_HEARTBEAT_INTERVAL_MS}. `0` disables the heartbeat, and
   * with it the phone's own stall detection.
   */
  readonly heartbeatIntervalMs?: number;
}

interface PendingRequest {
  readonly type: ClientRequest['type'];
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * The phone's connection to the bridge. Connects on construction and keeps
 * reconnecting (with {@link BridgeClientOptions.retryDelaysMs}) until it is
 * closed, unpaired, or incompatible. Requests are correlated by id and their
 * results validated; requests in flight when the connection drops fail with
 * {@link ConnectionLostError} and are never resent, because a prompt must not
 * run twice. Listen to {@link onStateChange} to resync after each `open`.
 *
 * While open, a `heartbeat` request is sent every
 * {@link BridgeClientOptions.heartbeatIntervalMs}. A path that stalls without
 * a close frame (a radio handoff, a carrier NAT rebind) looks open to the
 * socket, and a WebView answers WebSocket pings itself, so this is the only
 * probe the app controls: one heartbeat unanswered by the time the next is due
 * drops the socket and reconnects as after any other drop. A stall is noticed
 * within two intervals, not the ~90 s TCP takes.
 */
export class BridgeClient {
  private current: ConnectionState = { status: 'connecting', attempt: 1 };
  private socket: WebSocketLike | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryIndex = 0;
  private attempt = 0;
  private nextRequestId = 1;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly stateListeners = new Set<(state: ConnectionState) => void>();
  private readonly eventListeners = new Set<(sessionId: string, event: PiEvent) => void>();
  private readonly closedListeners = new Set<
    (sessionId: string, reason: SessionClosedReason) => void
  >();
  private readonly retryDelaysMs: readonly number[];
  private readonly requestTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  /** True from sending a heartbeat until its response arrives. */
  private heartbeatOutstanding = false;

  /** @param options - Where to connect, with which secret, and the platform facilities. */
  constructor(private readonly options: BridgeClientOptions) {
    this.retryDelaysMs =
      options.retryDelaysMs !== undefined && options.retryDelaysMs.length > 0
        ? options.retryDelaysMs
        : DEFAULT_RETRY_DELAYS_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.connect();
  }

  /** The current connection state. */
  get state(): ConnectionState {
    return this.current;
  }

  /**
   * Registers `listener` for every state change.
   *
   * @returns A function that removes the listener.
   */
  onStateChange(listener: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /**
   * Registers `listener` for pi events of every live session, in the bridge's order.
   *
   * @returns A function that removes the listener.
   */
  onEvent(listener: (sessionId: string, event: PiEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /**
   * Registers `listener` for live sessions stopping.
   *
   * @returns A function that removes the listener.
   */
  onSessionClosed(listener: (sessionId: string, reason: SessionClosedReason) => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  /**
   * Sends one request and resolves with its validated result.
   *
   * @throws {NotConnectedError} When the connection is not open; nothing is sent.
   * @throws {BridgeRequestError} When the bridge refuses the request.
   * @throws {ConnectionLostError} When the connection drops before the answer.
   * @throws {RequestTimeoutError} When no answer arrives in time.
   * @throws {ProtocolError} When the answer's result is malformed.
   */
  request<R extends RequestWithoutId>(request: R): Promise<ResultByRequest[R['type']]> {
    const socket = this.socket;
    if (this.current.status !== 'open' || socket === undefined) {
      return Promise.reject(new NotConnectedError(this.current.status));
    }
    const id = `r${this.nextRequestId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RequestTimeoutError(request.type, this.requestTimeoutMs));
      }, this.requestTimeoutMs);
      this.pending.set(id, {
        type: request.type,
        resolve: resolve as (result: unknown) => void,
        reject,
        timer,
      });
      socket.send(JSON.stringify({ ...request, id }));
    });
  }

  /**
   * Connects afresh at once when not connected, for an app that comes back
   * to the screen: a retry delay is cut short, an attempt still under way is
   * abandoned, and the delays start over. An attempt made in the background,
   * where Android may cut the app's network, can hang long after the network
   * is back. Does nothing while open, or once the connection ended for good.
   */
  reconnectNow(): void {
    if (this.current.status === 'open' || this.isTerminal()) return;
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryIndex = 0;
    const abandoned = this.socket;
    this.connect();
    try {
      abandoned?.close();
    } catch {
      // Closing a socket that never opened may throw; it is already discarded.
    }
  }

  /** Closes the connection for good: no reconnection, pending requests fail. */
  close(): void {
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.stopHeartbeat();
    this.setState({ status: 'closed' });
    this.failPending();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close(1000, 'client closed');
  }

  private connect(): void {
    this.attempt += 1;
    this.setState({ status: 'connecting', attempt: this.attempt });
    const socket = this.options.openSocket(this.options.url, {
      authorization: authorizationHeader(this.options.secret),
    });
    this.socket = socket;
    let opened = false;
    const ended = (code: number): void => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.stopHeartbeat();
      this.failPending();
      void this.afterClose(opened, code);
    };
    socket.onopen = () => {
      opened = true;
    };
    socket.onmessage = (event) => {
      this.handleFrame(socket, event.data);
    };
    socket.onclose = (event) => {
      ended(event.code);
    };
    // A refused or unreachable handshake: Node's WebSocket reports only an
    // error (no close event follows), so the attempt ends here.
    socket.onerror = () => {
      if (opened) return;
      ended(1006);
      try {
        socket.close();
      } catch {
        // Closing a socket that never opened may throw; it is already discarded.
      }
    };
  }

  private async afterClose(opened: boolean, code: number): Promise<void> {
    if (this.isTerminal()) return;
    if (code === CLOSE_CODE_UNPAIRED) {
      this.setState({ status: 'unpaired', reason: `closed with ${CLOSE_CODE_UNPAIRED}` });
      return;
    }
    const attempt = this.attempt;
    const refused = !opened && (await this.secretIsRefused());
    // The check may take long; `close` or `reconnectNow` can have moved on meanwhile.
    if (this.isTerminal() || this.attempt !== attempt) return;
    if (refused) {
      this.setState({ status: 'unpaired', reason: 'the bridge does not recognise this secret' });
      return;
    }
    const delay =
      this.retryDelaysMs[Math.min(this.retryIndex, this.retryDelaysMs.length - 1)] ?? 1_000;
    this.retryIndex += 1;
    this.setState({ status: 'waiting', attempt: this.attempt, retryInMs: delay });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.isTerminal()) this.connect();
    }, delay);
  }

  /** True only when the bridge answers `GET /auth` with 401; unreachable is not refused. */
  private async secretIsRefused(): Promise<boolean> {
    try {
      const response = await this.options.fetch(
        `${httpBaseOf(this.options.url)}${AUTH_CHECK_PATH}`,
        {
          headers: { authorization: authorizationHeader(this.options.secret) },
        },
      );
      return response.status === 401;
    } catch {
      return false;
    }
  }

  private handleFrame(socket: WebSocketLike, data: unknown): void {
    let frame: unknown;
    try {
      frame = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!isServerMessage(frame)) return;
    this.dispatch(socket, frame);
  }

  private dispatch(socket: WebSocketLike, frame: ServerMessage): void {
    switch (frame.type) {
      case 'hello':
        if (frame.protocolVersion !== PROTOCOL_VERSION) {
          this.setState({ status: 'incompatible', bridgeVersion: frame.protocolVersion });
          socket.close(1000, 'incompatible protocol');
          return;
        }
        this.retryIndex = 0;
        this.setState({ status: 'open' });
        this.startHeartbeat(socket);
        return;
      case 'response': {
        const request = frame.id === null ? undefined : this.pending.get(frame.id);
        if (request === undefined || frame.id === null) return;
        clearTimeout(request.timer);
        this.pending.delete(frame.id);
        if (!frame.ok) {
          request.reject(new BridgeRequestError(frame.error.code, frame.error.message));
        } else if (!isResultFor(request.type, frame.result)) {
          request.reject(
            new ProtocolError(`the bridge sent a malformed result for "${request.type}"`),
          );
        } else {
          request.resolve(frame.result);
        }
        return;
      }
      case 'event':
        for (const listener of this.eventListeners) listener(frame.sessionId, frame.event);
        return;
      case 'session_closed':
        for (const listener of this.closedListeners) listener(frame.sessionId, frame.reason);
        return;
    }
  }

  private failPending(): void {
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer);
      this.pending.delete(id);
      request.reject(new ConnectionLostError(request.type));
    }
  }

  /**
   * Starts the heartbeat cycle for `socket`, the connection that just opened.
   * Each tick sends one heartbeat; the tick after an unanswered one drops the
   * socket (see {@link BridgeClient}'s docstring).
   */
  private startHeartbeat(socket: WebSocketLike): void {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      this.heartbeatTick(socket);
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    this.heartbeatOutstanding = false;
  }

  private heartbeatTick(socket: WebSocketLike): void {
    if (this.socket !== socket) return;
    if (this.heartbeatOutstanding) {
      this.stopHeartbeat();
      this.declareStalled(socket);
      return;
    }
    this.heartbeatOutstanding = true;
    void this.request({ type: 'heartbeat' }).then(
      () => {
        if (this.socket === socket) this.heartbeatOutstanding = false;
      },
      () => {
        // The heartbeat failed without an answer: the connection dropped (the
        // timer is stopped and the next socket restarts the cycle) or the
        // response is late; only an answer clears the outstanding heartbeat.
      },
    );
  }

  /**
   * A heartbeat went unanswered: no frame is coming back on this path, though
   * the socket would look open until TCP gave up. Fail what is in flight,
   * discard the socket, and reconnect as after any drop. The dead socket is
   * closed best effort; its close event, whenever it arrives, is ignored
   * because the socket is no longer current.
   */
  private declareStalled(socket: WebSocketLike): void {
    this.socket = undefined;
    this.failPending();
    socket.close(1000, 'heartbeat went unanswered');
    void this.afterClose(true, 1006);
  }

  private isTerminal(): boolean {
    const status = this.current.status;
    return status === 'closed' || status === 'unpaired' || status === 'incompatible';
  }

  private setState(state: ConnectionState): void {
    this.current = state;
    for (const listener of this.stateListeners) listener(state);
  }
}
