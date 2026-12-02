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
