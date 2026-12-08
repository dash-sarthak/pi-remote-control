/** How much the page must grow before it counts as the keyboard closing. */
const KEYBOARD_MIN_PX = 120

/**
 * Whether a page resize means the on-screen keyboard went away: the shell
 * pads the WebView by the keyboard, so the page grows by roughly its
 * height. Smaller changes (a suggestion strip) and shrinking (the keyboard
 * opening) do not count.
 *
 * @param {number} before the page height before the resize, in css px
 * @param {number} after the page height after it
 * @returns {boolean}
 */
export const keyboardDismissed = (before, after) => after - before >= KEYBOARD_MIN_PX

/**
 * The typing field to blur after a resize: Back closes the keyboard but
 * leaves its field focused, and a focused field keeps the screen in its
 * typing layout (tabs away). Only the app's typing fields are released.
 *
 * @template T
 * @param {number} before the page height before the resize, in css px
 * @param {number} after the page height after it
 * @param {T | null} active the focused element
 * @param {T[]} fields the typing fields: the chat box and the search field
 * @returns {T | null} the field to blur, or null when nothing should change
 */
export const fieldToRelease = (before, after, active, fields) =>
  active !== null && keyboardDismissed(before, after) && fields.includes(active) ? active : null
