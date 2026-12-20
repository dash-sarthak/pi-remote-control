import {
  authorizationHeader,
  isServerMessage,
  type ClientRequest,
  type ServerMessage,
} from '@pirc/protocol';
import { openNodeWebSocket } from '../../src/net/node-websocket.js';
import { openTlsWebSocket } from './tls.js';

/** A bridge `response` frame. */
export type ResponseMessage = Extract<ServerMessage, { type: 'response' }>;

/** A request as the test writes it; the client fills in `id`. */
export type TestRequest = ClientRequest extends infer R
  ? R extends ClientRequest
    ? Omit<R, 'id'>
    : never
  : never;

/**
 * A phone stand-in: a real WebSocket client (Node's built-in `WebSocket`)
 * that records every frame the bridge sends, in order.
 */
export interface BridgeTestClient {
  /** Every valid frame received so far. */
  readonly messages: readonly ServerMessage[];
  /** Sends `request` with a fresh id and resolves with the matching response. */
  readonly request: (request: TestRequest) => Promise<ResponseMessage>;
  /** Sends `text` as one frame, as is. */
  readonly sendRaw: (text: string) => void;
  /** Resolves with the first frame (already received or future) matching `predicate`. */
  readonly waitFor: (
    predicate: (message: ServerMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<ServerMessage>;
  /** Resolves once the socket is closed. */
  readonly closed: Promise<{ code: number }>;
  /** Closes the socket and waits for the close to complete. */
  readonly close: () => Promise<void>;
}

let nextClientNumber = 1;

/**
 * The part of a WebSocket the test client uses. Node's built-in `WebSocket`
 * (plain `ws://`) and the `ws` package's (`wss://` with a test CA) both have
 * it, with event types too different to unify otherwise.
 */
interface TestSocket {
  readonly readyState: number;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (event: { readonly code: number }) => void): void;
  addEventListener(type: 'open' | 'error', listener: () => void): void;
  send(data: string): void;
  close(): void;
}

/** Options for {@link connectBridge}. */
export interface ConnectBridgeOptions {
  /** PEM certificate to trust, for a `wss://` bridge (see `tls.ts`); plain `ws://` needs none. */
  readonly ca?: string;
}

/**
 * Connects to the bridge at `url` and resolves once the socket is open.
 *
 * @param secret - Paired client secret, sent as `Authorization: Bearer`; omit to connect unpaired.
 * @param options - The CA to trust for a `wss://` bridge.
 * @throws When the connection is refused, or the bridge sends a frame that is not a valid ServerMessage.
 */
export async function connectBridge(
  url: string,
  secret?: string,
  options: ConnectBridgeOptions = {},
): Promise<BridgeTestClient> {
  const headers: Record<string, string> =
    secret === undefined ? {} : { authorization: authorizationHeader(secret) };
  const socket = (
    options.ca === undefined
      ? openNodeWebSocket(url, secret === undefined ? undefined : headers)
      : openTlsWebSocket(url, headers, options.ca)
  ) as TestSocket;
  const clientNumber = nextClientNumber++;
  const messages: ServerMessage[] = [];
  const waiters = new Set<() => void>();
  let nextRequest = 1;
  let protocolError: Error | undefined;

  socket.addEventListener('message', (event) => {
    const text = String(event.data);
    const parsed: unknown = JSON.parse(text);
    if (!isServerMessage(parsed)) {
      protocolError = new Error(`bridge sent an invalid frame: ${text}`);
    } else {
      messages.push(parsed);
    }
    for (const wake of waiters) wake();
  });
  const closed = new Promise<{ code: number }>((resolve) => {
    socket.addEventListener('close', (event) => {
      resolve({ code: event.code });
      for (const wake of waiters) wake();
    });
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => {
      resolve();
    });
    socket.addEventListener('error', () => {
      reject(new Error(`could not connect to ${url}`));
    });
  });

  const waitFor = (
    predicate: (message: ServerMessage) => boolean,
    timeoutMs = 30_000,
  ): Promise<ServerMessage> =>
    new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (protocolError !== undefined) {
          reject(protocolError);
          return true;
        }
        const found = messages.find(predicate);
        if (found === undefined) return false;
        resolve(found);
        return true;
      };
      if (check()) return;
      const timer = setTimeout(() => {
        waiters.delete(wake);
        reject(
          new Error(`no matching frame within ${timeoutMs} ms; got ${JSON.stringify(messages)}`),
        );
      }, timeoutMs);
      const wake = (): void => {
        if (check()) {
          clearTimeout(timer);
          waiters.delete(wake);
        }
      };
      waiters.add(wake);
    });

  return {
    messages,
    request: async (request) => {
      const id = `c${clientNumber}-r${nextRequest++}`;
      socket.send(JSON.stringify({ ...request, id }));
      return (await waitFor(
        (message) => message.type === 'response' && message.id === id,
      )) as ResponseMessage;
    },
    sendRaw: (text) => {
      socket.send(text);
    },
    waitFor,
    closed,
    close: async () => {
      if (socket.readyState !== WebSocket.CLOSED) socket.close();
      await closed;
    },
  };
}
