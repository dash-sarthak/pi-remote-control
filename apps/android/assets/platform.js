import { webSocketUrlWithSecret } from './pirc/protocol/index.js'

/**
 * The browser platform @pirc/client runs on, and the shell's small
 * persistent state: the pairing secret lives in the shell's Keystore-backed
 * store (`shellBridge`), the bridge address in this origin's localStorage,
 * stable since the asset server binds a fixed port.
 */

/** The localStorage key of the paired bridge's address. */
const BRIDGE_KEY = 'pirc.bridge'

/**
 * The localStorage key of the chat to reopen after a reload: a chat the page
 * opened is remembered, going home forgets it, so a cold boot (the system
 * killed the app in the background) returns to where the app was.
 */
export const LAST_CHAT_KEY = 'pirc-open-chat'

/** The localStorage key of the composer's draft, saved each time the app goes to the background. */
export const DRAFT_KEY = 'pirc-draft'

/** The platform `@pirc/client` needs; a browser WebSocket cannot carry headers, so the secret rides the URL. */
export const platform = {
  /**
   * @param {string} url
   * @param {Record<string, string> | undefined} headers
   */
  openSocket: (url, headers) => {
    const bearer = headers?.authorization ?? ''
    const secret = bearer.startsWith('Bearer ') ? bearer.slice('Bearer '.length) : ''
    return new WebSocket(webSocketUrlWithSecret(url, secret))
  },
  /**
   * @param {string} url
   * @param {RequestInit} [init]
   */
  fetch: (url, init) => fetch(url, init),
  /** @param {Uint8Array} bytes */
  getRandomValues: (bytes) => crypto.getRandomValues(bytes),
}

/**
 * Calls `back` each time the app comes back to the screen.
 *
 * @param {Pick<Document, 'addEventListener' | 'visibilityState'>} page
 * @param {() => void} back
 */
export const onReturn = (page, back) => {
  page.addEventListener('visibilitychange', () => {
    if (page.visibilityState === 'visible') back()
  })
}

/**
 * Reads what a completed pairing left behind.
 *
 * @returns {{ secret: string, bridgeUrl: string } | null} null before the first pairing
 */
export const paired = () => {
  const secret = shellBridge.getSecret()
  const bridgeUrl = localStorage.getItem(BRIDGE_KEY)
  return secret && bridgeUrl ? { secret, bridgeUrl } : null
}

/**
 * Keeps what a successful pairing returned: the secret in the shell, the address here.
 *
 * @param {{ secret: string, bridgeUrl: string }} pairing
 */
export const rememberPairing = (pairing) => {
  shellBridge.putSecret(pairing.secret)
  localStorage.setItem(BRIDGE_KEY, pairing.bridgeUrl)
}

/** Forgets the paired bridge, so the next start shows the pairing screen. */
export const forgetPairing = () => {
  localStorage.removeItem(BRIDGE_KEY)
}

/**
 * A pairing link pushed into the page from outside (the shell's pirc://
 * deep link) goes to the pairing screen at once when one is open, else
 * waits here for the next one.
 *
 * @type {string | null}
 */
let pendingLink = null

/** @type {((link: string) => void) | null} the open pairing screen's consumer */
let linkConsumer = null

/**
 * Offers a link: consumed at once by an open pairing screen, else held for the next one.
 *
 * @param {string} link a pairing link
 */
export const offerLink = (link) => {
  if (linkConsumer !== null) {
    linkConsumer(link)
    return
  }
  pendingLink = link
}

/**
 * Takes the offered link, if any.
 *
 * @returns {string | null} the link, or null when none waits
 */
export const takeLink = () => {
  const link = pendingLink
  pendingLink = null
  return link
}

/**
 * Registers the open pairing screen as the links' consumer, replacing any
 * earlier one; null unregisters it.
 *
 * @param {((link: string) => void) | null} consume called for every link offered while registered
 */
export const onLink = (consume) => {
  linkConsumer = consume
}
