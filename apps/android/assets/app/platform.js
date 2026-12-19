// The browser platform @pirc/client runs on, and the shell's small persistent
// state: the pairing secret lives in the shell's Keystore-backed store (bridge:
// shellBridge), the bridge address in this origin's localStorage — stable since
// the asset server binds a fixed port.

import { webSocketUrlWithSecret } from '@pirc/protocol';

/** The WebSocket the browser opens cannot carry headers, so the secret rides the URL. */
export const platform = {
  openSocket: (url, headers) => {
    const bearer = headers?.authorization ?? '';
    const secret = bearer.startsWith('Bearer ') ? bearer.slice('Bearer '.length) : '';
    return new WebSocket(webSocketUrlWithSecret(url, secret));
  },
  fetch: (url, init) => fetch(url, init),
  getRandomValues: (bytes) => crypto.getRandomValues(bytes),
};

/**
 * Reads what a completed pairing left behind.
 *
 * @returns {{ secret: string, bridgeUrl: string } | null} null before the first pairing
 */
export const paired = () => {
  const secret = shellBridge.getSecret();
  const bridgeUrl = localStorage.getItem('pirc.bridge');
  return secret && bridgeUrl ? { secret, bridgeUrl } : null;
};

/**
 * Remembers the bridge address of a successful pairing; the secret is already in the shell.
 *
 * @param {string} bridgeUrl the paired bridge's ws:// URL
 */
export const rememberBridge = (bridgeUrl) => {
  localStorage.setItem('pirc.bridge', bridgeUrl);
};

/**
 * A pairing link pushed into the page from outside (the shell's pirc:// deep
 * link or the QR scanner) goes to the pairing screen at once when one is open,
 * else waits here for the next one.
 *
 * @type {string | null}
 */
let pendingLink = null;

/** @type {((link: string) => void) | null} the open pairing screen's consumer */
let linkConsumer = null;

/**
 * Offers a link: consumed at once by an open pairing screen, else held for the next one.
 *
 * @param {string} link a pairing link
 */
export const offerLink = (link) => {
  const consume = linkConsumer;
  if (consume) {
    consume(link);
    return;
  }
  pendingLink = link;
};

/**
 * Takes the offered link, if any.
 *
 * @returns {string | null} the link, or null when none waits
 */
export const takeLink = () => {
  const link = pendingLink;
  pendingLink = null;
  return link;
};

/**
 * Registers the open pairing screen as the links' consumer, replacing any earlier one.
 *
 * @param {(link: string) => void} consume called for every link offered while registered
 */
export const onLink = (consume) => {
  linkConsumer = consume;
};
