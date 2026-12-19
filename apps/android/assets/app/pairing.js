// The pairing screen's pure logic: what each failure means for the person
// pairing, in PiChat's note style (its pairing.js, adapted to this project's
// pairing: a one-time link from `pair`, redeemed with the phone's own secret).

/**
 * Why pairing failed: the bridge's refusal codes, or the client-side ones
 * `@pirc/client` adds.
 *
 * @typedef {'invalid_request' | 'invalid_code' | 'pairing_locked' | 'invalid_link' | 'unreachable' | 'unexpected_response'} PairFailure
 */

/** The line under the heading before anything was tried. */
export const INITIAL_NOTE =
  'Paste the pirc://pair?… link the laptop prints under its QR code, or scan the code with the camera.';

/** @type {Record<PairFailure, string>} */
const REFUSALS = {
  invalid_link:
    'That text is not a pairing code. Copy the whole pirc://pair?… link, not just the code.',
  unreachable:
    'Cannot reach the laptop. Is the bridge running, and does its address suit this network? (RUNBOOK.md, "Pair a phone")',
  invalid_code:
    'That code expired or was already used. Run pair again, then scan or paste the new link.',
  pairing_locked:
    'Pairing locked after five wrong codes. Restart the bridge (Ctrl-C, then serve again) to unlock.',
  invalid_request: 'The laptop refused the pairing request as malformed. Run pair again.',
  unexpected_response: 'Something answered there, but not as a pi-remote-control bridge.',
};

/**
 * @param {PairFailure | null} failure why the last step failed; null before any did
 * @returns {{ text: string, error: boolean }} the note line under the heading
 */
export const pairNote = (failure) =>
  failure === null
    ? { text: INITIAL_NOTE, error: false }
    : { text: REFUSALS[failure] ?? 'Pairing failed. Try again.', error: true };
