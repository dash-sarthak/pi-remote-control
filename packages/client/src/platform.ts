/**
 * The few platform facilities the client needs, injected so the same code
 * runs in React Native (the app) and Node (tests and tools). Nothing here
 * imports a platform module.
 */

/** The subset of the WebSocket API the client uses; React Native's and Node's both satisfy it. */
export interface WebSocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code: number; readonly reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/**
 * Opens a WebSocket to `url` sending `headers` with the upgrade request.
 * React Native: `new WebSocket(url, undefined, { headers })`; Node:
 * `new WebSocket(url, { headers })`.
 */
export type OpenSocket = (url: string, headers: Readonly<Record<string, string>>) => WebSocketLike;

/** The subset of `fetch` the client uses. */
export type FetchLike = (
  url: string,
  init?: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  },
) => Promise<{ readonly status: number; json(): Promise<unknown> }>;

/** Fills `bytes` with cryptographically secure random values and returns it (`crypto.getRandomValues`). */
export type GetRandomValues = (bytes: Uint8Array) => Uint8Array;

/**
 * Base of the bridge's HTTP endpoints (pairing, auth check), from its WebSocket URL:
 * `ws://` → `http://`, `wss://` → `https://`; host, port and path stay as they are.
 */
export function httpBaseOf(bridgeUrl: string): string {
  return bridgeUrl.replace(/^ws(s?):/, 'http$1:');
}
