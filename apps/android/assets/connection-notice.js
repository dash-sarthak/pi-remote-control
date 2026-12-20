/**
 * The notice that says why the app is not talking to the laptop, from the
 * client's connection state (`@pirc/client`'s `ConnectionState`). The
 * shell's own: PiChat ran beside its server and never lost it.
 *
 * A dropped connection is announced only after {@link NOTICE_DELAY_MS}, so
 * a cold start's first connect, or a blip the client recovers from at once,
 * shows nothing. A version mismatch is announced at once: no retry fixes it.
 *
 * @typedef {{ status: string }} ConnectionStateLike
 */

/** How long the connection may be down before the notice appears. */
export const NOTICE_DELAY_MS = 1500

/** Shown while the client retries a dropped or failed connection. */
export const RECONNECTING = 'Reconnecting to your laptop…'

/** Shown when the bridge speaks another protocol version; terminal. */
export const VERSION_MISMATCH =
  "This app and the laptop's bridge are different versions: update both"

/**
 * @template Timer
 * @param {{
 *   show: (text: string) => void,
 *   hide: () => void,
 *   setTimer?: (run: () => void, ms: number) => Timer,
 *   clearTimer?: (timer: Timer) => void,
 * }} options how the notice is drawn, and the clock (the browser's by default)
 * @returns {(state: ConnectionStateLike) => void} call with every connection state
 */
export const createConnectionNotice = ({
  show,
  hide,
  setTimer = /** @type {any} */ (setTimeout), // the browser's timers, typed loosely by design
  clearTimer = /** @type {any} */ (clearTimeout),
}) => {
  /** @type {Timer | null} */
  let pending = null
  let reconnecting = false
  const cancel = () => {
    if (pending !== null) clearTimer(pending)
    pending = null
  }
  return (state) => {
    if (state.status === 'connecting' || state.status === 'waiting') {
      if (pending !== null || reconnecting) return
      pending = setTimer(() => {
        pending = null
        reconnecting = true
        show(RECONNECTING)
      }, NOTICE_DELAY_MS)
      return
    }
    cancel()
    reconnecting = false
    if (state.status === 'incompatible') show(VERSION_MISMATCH)
    else hide()
  }
}

/**
 * Draws the notice as a pill under the header, in PiChat's tokens (shell.css).
 *
 * @param {Document} doc
 * @returns {(state: ConnectionStateLike) => void} call with every connection state
 */
export const mountConnectionNotice = (doc) => {
  const pill = doc.createElement('div')
  pill.className = 'connection-notice'
  pill.setAttribute('role', 'status')
  pill.hidden = true
  doc.body.append(pill)
  return createConnectionNotice({
    show: (text) => {
      pill.textContent = text
      pill.hidden = false
    },
    hide: () => {
      pill.hidden = true
    },
  })
}
