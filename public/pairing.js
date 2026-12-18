/**
 * The pairing screen's pure logic. Before pi-serve answers this app, the
 * app pairs once: pi-serve posts a six-digit code as a notification and
 * the person types it here (src/pairing.mjs holds the rules).
 *
 * @typedef {'wait' | 'locked' | 'wrong' | 'expired' | 'no-secret' | 'offline'} PairRefusal
 */

/** How many digits a pairing code has. */
export const PAIR_DIGITS = 6

/**
 * @param {string} raw what the code field holds, typed or pasted
 * @returns {string} its digits, at most {@link PAIR_DIGITS}
 */
export const digitsOf = (raw) => raw.replace(/\D/g, '').slice(0, PAIR_DIGITS)

/** The line under the boxes after the person asked for a new code and one was sent. */
export const NEW_CODE_SENT = 'A new code is on its way. Check your notifications.'

/** @type {Record<PairRefusal, string>} */
const REFUSALS = {
  wrong: 'That code didn’t match. A new one is on its way.',
  expired: 'That code expired. A new one is on its way.',
  wait: 'A code was sent a moment ago. Check your notifications.',
  locked: 'Pairing is locked after five wrong codes. Run just restart in Termux to try again.',
  'no-secret': 'This app has no secret to pair with. Close PiChat and open it again.',
  offline: 'Can’t reach pi-serve. Is it running?',
}

/**
 * @param {PairRefusal | null} refusal why the last step failed; null before any did
 * @returns {{ text: string, error: boolean }} the line under the heading
 */
export const pairNote = (refusal) =>
  refusal === null
    ? { text: 'Type the 6-digit code pi-serve just sent to your notifications.', error: false }
    : { text: REFUSALS[refusal], error: true }

/**
 * @param {PairRefusal} refusal
 * @returns {boolean} whether the screen asks pi-serve for a fresh code after it
 */
export const sendsNewCode = (refusal) => refusal === 'wrong' || refusal === 'expired'
