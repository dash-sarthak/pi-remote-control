import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import {
  parseClientRequest,
  PROTOCOL_VERSION,
  type BridgeError,
  type ClientRequest,
  type ResultByRequest,
  type ServerMessage,
} from '@pirc/protocol';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { forComponent, type Logger } from '../logging/logger.js';
import {
  PiRpcCommandError,
  PiRpcExitedError,
  PiRpcStartError,
  PiRpcTimeoutError,
} from '../pi-rpc/errors.js';
import { BridgeRequestError } from '../sessions/errors.js';
import type { SessionRegistry } from '../sessions/session-registry.js';

/** WebSocket close code sent to phones when the bridge shuts down ("going away"). */
export const CLOSE_CODE_SHUTDOWN = 1001;

/** Options for {@link BridgeServer.start}. */
export interface BridgeServerOptions {
  readonly host: string;
  /** TCP port; `0` picks a free one (read it back from {@link BridgeServer.port}). */
  readonly port: number;
  readonly registry: SessionRegistry;
  readonly logger: Logger;
}

/**
 * The phone-facing WebSocket server. Each connection gets `hello`, may send
 * any number of concurrent requests (each answered by one `response` with
 * the same id), and receives every live session's events and
 * `session_closed` notices. Invalid frames are answered with
 * `invalid_request` and never close the socket.
 */
export class BridgeServer {
  private readonly sockets = new Set<WebSocket>();
  private readonly unsubscribe: (() => void)[];

  private constructor(
    private readonly wss: WebSocketServer,
    private readonly registry: SessionRegistry,
    private readonly logger: Logger,
    /** Interface the server is bound to. */
    readonly host: string,
    /** Port the server is bound to. */
    readonly port: number,
  ) {
    wss.on('connection', (socket, request) => {
      this.accept(socket, request.socket.remoteAddress);
    });
    this.unsubscribe = [
      registry.onEvent((sessionId, event) => {
        this.broadcast({ type: 'event', sessionId, event });
      }),
      registry.onClosed((sessionId, reason) => {
        this.broadcast({ type: 'session_closed', sessionId, reason });
      }),
    ];
  }

  /**
   * Binds the server and resolves once it is listening.
   *
   * @throws When the address cannot be bound (for example, the port is in use).
   */
  static async start(options: BridgeServerOptions): Promise<BridgeServer> {
    const logger = forComponent(options.logger, 'bridge-server');
    const wss = new WebSocketServer({ host: options.host, port: options.port });
    await Promise.race([
      once(wss, 'listening'),
      once(wss, 'error').then(([error]) => Promise.reject(error as Error)),
    ]);
    const { port } = wss.address() as AddressInfo;
    logger.info({ host: options.host, port }, 'bridge listening');
    return new BridgeServer(wss, options.registry, logger, options.host, port);
  }

  /** `ws://` URL phones connect to. */
  get url(): string {
    const host = this.host.includes(':') ? `[${this.host}]` : this.host;
    return `ws://${host}:${this.port}`;
  }

  /** Disconnects every phone with {@link CLOSE_CODE_SHUTDOWN} and stops listening. Live sessions keep running. */
  async close(): Promise<void> {
    for (const stop of this.unsubscribe) stop();
    for (const socket of this.sockets) socket.close(CLOSE_CODE_SHUTDOWN, 'bridge shutting down');
    await new Promise<void>((resolve, reject) => {
      this.wss.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    this.logger.info('bridge stopped listening');
  }

  private accept(socket: WebSocket, remoteAddress: string | undefined): void {
    this.sockets.add(socket);
    const log = this.logger.child({ remoteAddress });
    log.info('phone connected');
    socket.on('close', (code) => {
      this.sockets.delete(socket);
      log.info({ code }, 'phone disconnected');
    });
    socket.on('error', (error) => {
      log.warn({ err: error }, 'phone socket error');
    });
    socket.on('message', (data, isBinary) => {
      void this.handleFrame(socket, log, data, isBinary);
    });
    send(socket, { type: 'hello', protocolVersion: PROTOCOL_VERSION });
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
    log.debug({ requestId: request.id, requestType: request.type }, 'request received');
    try {
      const result = await this.dispatch(request);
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

  private async dispatch(request: ClientRequest): Promise<ResultByRequest[ClientRequest['type']]> {
    switch (request.type) {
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
      case 'pi_command':
        return { data: await this.registry.command(request.sessionId, request.command) };
    }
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
    for (const socket of this.sockets) send(socket, message);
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
