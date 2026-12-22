/**
 * Node's built-in WebSocket constructor as it really is: undici accepts
 * `{ headers }` as the second argument. A program that also loads DOM
 * typings (as a browser-like test environment would) sees only the browser's
 * `(url, protocols)` signature, so the constructor is typed here explicitly.
 */
type NodeWebSocketConstructor = new (
  url: string,
  init?: { readonly headers?: Readonly<Record<string, string>> },
) => WebSocket;

/**
 * Opens a WebSocket with Node's built-in client, sending `headers` with the upgrade.
 *
 * @param url - `ws://host:port`.
 * @param headers - Upgrade request headers, for example `authorization`.
 */
export function openNodeWebSocket(
  url: string,
  headers?: Readonly<Record<string, string>>,
): WebSocket {
  const NodeWebSocket = WebSocket as unknown as NodeWebSocketConstructor;
  return headers === undefined ? new NodeWebSocket(url) : new NodeWebSocket(url, { headers });
}
