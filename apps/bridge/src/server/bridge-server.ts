import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  CLOSE_CODE_SHUTDOWN,
  CLOSE_CODE_UNPAIRED,
  parseClientRequest,
  presentedSecret,
  PROTOCOL_VERSION,
  secretFromUrlQuery,
  type BridgeError,
  type ClientRequest,
  type ResultByRequest,
  type ServerMessage,
} from '@pirc/protocol';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  createHistoryImageShrinker,
  type HistoryImageShrinker,
} from '../history/history-images.js';
import { historySince } from '../history/history-since.js';
import { forComponent, type Logger } from '../logging/logger.js';
import type { PairedClient, PairingStore } from '../pairing/pairing-store.js';
import {
  PiRpcCommandError,
  PiRpcExitedError,
  PiRpcStartError,
  PiRpcTimeoutError,
} from '../pi-rpc/errors.js';
import { BridgeRequestError } from '../sessions/errors.js';
import type { SessionRegistry } from '../sessions/session-registry.js';
import { handleBridgeHttp } from './pairing-http.js';
import {
  DEFAULT_TLS_CHECK_MS,
  loadTls,
  TlsCertificateWatcher,
  type TlsFiles,
} from './tls-certificate.js';

export { CLOSE_CODE_SHUTDOWN, CLOSE_CODE_UNPAIRED };

/** How often connected phones are re-checked against the pairing store, by default. */
export const DEFAULT_REVOCATION_CHECK_MS = 2_000;

/** How often connected phones are pinged, by default; see {@link BridgeServerOptions.pingIntervalMs}. */
export const DEFAULT_PING_INTERVAL_MS = 10_000;

/** Options for {@link BridgeServer.start}. */
export interface BridgeServerOptions {
  readonly host: string;
  /** TCP port; `0` picks a free one (read it back from {@link BridgeServer.port}). */
  readonly port: number;
  readonly registry: SessionRegistry;
  /** Pairings: who may connect, and where `POST /pair` records new phones. */
  readonly pairing: PairingStore;
  readonly logger: Logger;
  /** Interval between revocation checks; defaults to {@link DEFAULT_REVOCATION_CHECK_MS}. */
  readonly revocationCheckMs?: number;
  /**
   * Interval between liveness pings; defaults to {@link DEFAULT_PING_INTERVAL_MS}. A phone
   * that has not answered the previous ping is dropped, so a stalled connection
   * lasts at most two intervals.
   */
  readonly pingIntervalMs?: number;
  /**
   * Serve `https://` and `wss://` with this certificate and key instead of plain
   * `http://` and `ws://`. The files are read again when they change (see
   * `TlsCertificateWatcher`).
   */
  readonly tls?: TlsFiles;
  /** How often the TLS files are checked; defaults to `DEFAULT_TLS_CHECK_MS`. */
  readonly tlsCheckMs?: number;
  /** Current time in milliseconds since the epoch, for certificate expiry; defaults to `Date.now`. */
  readonly clock?: () => number;
}

/**
 * The phone-facing server: one port serving the WebSocket protocol and the
 * pairing endpoints (`POST /pair`, `GET /auth`, see `pairing-http.ts`), over
 * plain HTTP or, with {@link BridgeServerOptions.tls}, only over TLS.
 *
 * A WebSocket upgrade must carry `Authorization: Bearer <secret>` of a paired
 * client, or the same secret in its URL query (`?secret=…`, for WebViews whose
 * `WebSocket` cannot send headers), or it is refused with HTTP 401 before any
 * frame is sent.
 * Each accepted connection gets `hello`, may send any number of concurrent
 * requests (each answered by one `response` with the same id), and receives
 * every live session's events and `session_closed` notices. Invalid frames
 * are answered with `invalid_request` and never close the socket. A phone
 * whose pairing is revoked is disconnected with {@link CLOSE_CODE_UNPAIRED}
 * within one revocation check.
 *
 * Every {@link BridgeServerOptions.pingIntervalMs} each phone is pinged at the
 * WebSocket level, which phones answer without any app code. A phone that has
 * not answered its previous ping is dropped without a close frame: the bridge's
 * side of a stalled path (a radio handoff, a carrier NAT rebind) is freed
 * within two intervals instead of waiting for TCP, and the phone reconnects
 * and resyncs as after any other drop. The phone's own side is freed by its
 * `heartbeat` requests: the bridge answers each at once, with no session
 * involved, so the answer is never queued behind a busy prompt.
 */
export class BridgeServer {
  private readonly sockets = new Map<WebSocket, PairedClient>();
  /** Phones whose last ping has not been answered yet. */
  private readonly awaitingPong = new WeakSet<WebSocket>();
  private readonly unsubscribe: (() => void)[];
  private readonly revocationTimer: NodeJS.Timeout;
  private readonly pingTimer: NodeJS.Timeout;
  private readonly shrinkHistory: HistoryImageShrinker = createHistoryImageShrinker();

  private constructor(
    private readonly http: HttpServer | HttpsServer,
    private readonly tlsWatcher: TlsCertificateWatcher | undefined,
    private readonly wss: WebSocketServer,
    private readonly registry: SessionRegistry,
    private readonly pairing: PairingStore,
    private readonly logger: Logger,
    /** Interface the server is bound to. */
    readonly host: string,
    /** Port the server is bound to. */
    readonly port: number,
    revocationCheckMs: number,
    pingIntervalMs: number,
  ) {
    http.on('request', (request, response) => {
      handleBridgeHttp(request, response, pairing, logger).catch((error: unknown) => {
        logger.error({ err: error, path: request.url }, 'http request failed');
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.upgrade(request, socket, head);
    });
    this.unsubscribe = [
      registry.onEvent((sessionId, event) => {
        this.broadcast({ type: 'event', sessionId, event });
      }),
      registry.onClosed((sessionId, reason) => {
        this.broadcast({ type: 'session_closed', sessionId, reason });
      }),
    ];
    this.revocationTimer = setInterval(() => {
      void this.dropRevoked();
    }, revocationCheckMs);
    this.revocationTimer.unref();
    this.pingTimer = setInterval(() => {
      this.pingEveryPhone();
    }, pingIntervalMs);
    this.pingTimer.unref();
  }

  /**
   * Binds the server and resolves once it is listening.
   *
   * @throws When the address cannot be bound (for example, the port is in use).
   */
  static async start(options: BridgeServerOptions): Promise<BridgeServer> {
    const logger = forComponent(options.logger, 'bridge-server');
    const tls = options.tls === undefined ? undefined : await loadTls(options.tls);
    const http =
      tls === undefined ? createServer() : createHttpsServer({ cert: tls.cert, key: tls.key });
    const wss = new WebSocketServer({ noServer: true });
    http.listen(options.port, options.host);
    await Promise.race([
      once(http, 'listening'),
      once(http, 'error').then(([error]) => Promise.reject(error as Error)),
    ]);
    const { port } = http.address() as AddressInfo;
    logger.info({ host: options.host, port, tls: tls !== undefined }, 'bridge listening');
    const tlsWatcher =
      tls === undefined || options.tls === undefined
        ? undefined
        : new TlsCertificateWatcher({
            server: http as HttpsServer,
            files: options.tls,
            initial: tls,
            logger,
            checkMs: options.tlsCheckMs ?? DEFAULT_TLS_CHECK_MS,
            clock: options.clock ?? Date.now,
          });
    return new BridgeServer(
      http,
      tlsWatcher,
      wss,
      options.registry,
      options.pairing,
      logger,
      options.host,
      port,
      options.revocationCheckMs ?? DEFAULT_REVOCATION_CHECK_MS,
      options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS,
    );
  }

  /**
   * URL phones connect to on this machine: `ws://`, or `wss://` with TLS. The pairing
   * endpoints share its host and port over `http://` or `https://`.
   */
  get url(): string {
    const host = this.host.includes(':') ? `[${this.host}]` : this.host;
    const scheme = this.tlsWatcher === undefined ? 'ws' : 'wss';
    return `${scheme}://${host}:${String(this.port)}`;
  }

  /** Disconnects every phone with {@link CLOSE_CODE_SHUTDOWN} and stops listening. Live sessions keep running. */
  async close(): Promise<void> {
    clearInterval(this.revocationTimer);
    clearInterval(this.pingTimer);
    this.tlsWatcher?.stop();
    for (const stop of this.unsubscribe) stop();
    for (const socket of this.sockets.keys()) {
      socket.close(CLOSE_CODE_SHUTDOWN, 'bridge shutting down');
    }
    await new Promise<void>((resolve, reject) => {
      this.wss.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await new Promise<void>((resolve) => {
      this.http.close(() => {
        resolve();
      });
      this.http.closeAllConnections();
    });
    this.logger.info('bridge stopped listening');
  }

  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const remoteAddress = request.socket.remoteAddress;
    let client: PairedClient | undefined;
    try {
      const presented =
        presentedSecret(request.headers.authorization) ?? secretFromUrlQuery(request.url);
      client = await this.pairing.authorize(presented);
    } catch (error) {
      this.logger.error({ err: error, remoteAddress }, "could not check a connection's pairing");
    }
    if (client === undefined) {
      this.logger.warn({ remoteAddress }, 'refused an unpaired connection');
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const paired = client;
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.accept(ws, paired, remoteAddress);
    });
  }

  private accept(socket: WebSocket, client: PairedClient, remoteAddress: string | undefined): void {
    this.sockets.set(socket, client);
    const log = this.logger.child({ remoteAddress, clientId: client.id, clientName: client.name });
    log.info('phone connected');
    socket.on('close', (code) => {
      this.sockets.delete(socket);
      log.info({ code }, 'phone disconnected');
    });
    socket.on('error', (error) => {
      log.warn({ err: error }, 'phone socket error');
    });
    socket.on('pong', () => {
      this.awaitingPong.delete(socket);
    });
    socket.on('message', (data, isBinary) => {
      void this.handleFrame(socket, log, data, isBinary);
    });
    send(socket, { type: 'hello', protocolVersion: PROTOCOL_VERSION });
  }

  /**
   * Pings every phone. One that has not answered its previous ping is dropped
   * without a close frame: the path stalled (no frame would get through), so the
   * socket would otherwise stay open until TCP gave up, about 90 s on mobile data.
   */
  private pingEveryPhone(): void {
    for (const [socket, client] of this.sockets) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (this.awaitingPong.delete(socket)) {
        this.logger.warn(
          { clientId: client.id, clientName: client.name },
          'disconnected an unresponsive phone',
        );
        socket.terminate();
        continue;
      }
      this.awaitingPong.add(socket);
      socket.ping();
    }
  }

  /** Closes the sockets of clients whose pairing was revoked since they connected. */
  private async dropRevoked(): Promise<void> {
    for (const [socket, client] of this.sockets) {
      if (await this.pairing.isPaired(client.id)) continue;
      this.logger.warn(
        { clientId: client.id, clientName: client.name },
        'disconnected a revoked phone',
      );
      socket.close(CLOSE_CODE_UNPAIRED, 'pairing revoked');
    }
  }

  private async handleFrame(
    socket: WebSocket,
    log: Logger,
    data: RawData,
    isBinary: boolean,
  ): Promise<void> {
    if (isBinary) {
      this.refuse(socket, log, null, 'binary frames are not part of the protocol');
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(rawDataToString(data));
    } catch (error) {
      this.refuse(socket, log, null, `frame is not valid JSON (${(error as Error).message})`);
      return;
    }
    const parsed = parseClientRequest(value);
    if (!parsed.ok) {
      this.refuse(socket, log, parsed.id, parsed.reason);
      return;
    }
    const request = parsed.request;
    log.debug(
      {
        requestId: request.id,
        requestType: request.type,
        ...(request.type === 'pi_command' ? { commandType: request.command.type } : {}),
      },
      'request received',
    );
    try {
      const result = await this.dispatch(request, log);
      send(socket, { type: 'response', id: request.id, ok: true, result });
    } catch (error) {
      const failure = toBridgeError(error);
      const level = failure.code === 'internal_error' ? 'error' : 'info';
      log[level](
        { err: error, requestId: request.id, requestType: request.type, code: failure.code },
        'request failed',
      );
      send(socket, { type: 'response', id: request.id, ok: false, error: failure });
    }
  }

  private async dispatch(
    request: ClientRequest,
    log: Logger,
  ): Promise<ResultByRequest[ClientRequest['type']]> {
    switch (request.type) {
      case 'heartbeat':
        return {};
      case 'list_projects':
        return { projects: this.registry.listProjects() };
      case 'list_sessions':
        return { sessions: await this.registry.listSessions(request.cwd) };
      case 'create_session':
        return { session: await this.registry.create(request.cwd) };
      case 'resume_session':
        return { session: await this.registry.resume(request.sessionId) };
      case 'close_session':
        await this.registry.close(request.sessionId);
        return {};
      case 'get_history': {
        const answer = historySince(await this.piMessages(request.sessionId), request.since);
        log.debug(
          {
            sessionId: request.sessionId,
            from: answer.from,
            count: answer.count,
            sent: answer.messages.length,
          },
          'history sent',
        );
        return {
          ...answer,
          messages: this.shrinkHistory(answer.messages),
          runningCommands: this.registry.runningCommands(request.sessionId),
        };
      }
      case 'run_command':
        this.registry.runCommand(
          request.sessionId,
          request.command,
          request.excludeFromContext === true,
        );
        return {};
      case 'pi_command':
        return { data: await this.registry.command(request.sessionId, request.command) };
    }
  }

  /** pi's `get_messages` list for a live session; empty when pi answers without one. */
  private async piMessages(sessionId: string): Promise<unknown[]> {
    const data = await this.registry.command(sessionId, { type: 'get_messages' });
    const messages: unknown =
      data !== null && typeof data === 'object' && 'messages' in data ? data.messages : undefined;
    return Array.isArray(messages) ? (messages as unknown[]) : [];
  }

  private refuse(socket: WebSocket, log: Logger, id: string | null, reason: string): void {
    log.warn({ requestId: id, reason }, 'invalid request');
    send(socket, {
      type: 'response',
      id,
      ok: false,
      error: { code: 'invalid_request', message: reason },
    });
  }

  private broadcast(message: ServerMessage): void {
    for (const socket of this.sockets.keys()) send(socket, message);
  }
}

/** Maps a failure while serving a request to the error the phone receives. */
function toBridgeError(error: unknown): BridgeError {
  if (error instanceof BridgeRequestError) return { code: error.code, message: error.message };
  if (error instanceof PiRpcCommandError) return { code: 'pi_rejected', message: error.message };
  if (
    error instanceof PiRpcStartError ||
    error instanceof PiRpcTimeoutError ||
    error instanceof PiRpcExitedError
  ) {
    return { code: 'pi_unavailable', message: error.message };
  }
  return { code: 'internal_error', message: 'the bridge failed; see its log' };
}

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function rawDataToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}
