/**
 * `press` a long press, `confirm` send and delete; `word`, `sentence` and
 * `paragraph` a selection end passing that boundary, lightest to firmest.
 *
 * @typedef {'press' | 'confirm' | 'char' | 'word' | 'sentence' | 'paragraph'} HapticKind
 */

/** Fallback pulse lengths in ms for browsers without the app shell. */
const PULSE = { press: 15, confirm: 8, char: 2, word: 4, sentence: 7, paragraph: 12 }

/**
 * Haptic feedback that prefers the app shell's bridge to Android's native
 * haptics (system-tuned, honours the touch-feedback setting) and falls back
 * to a short vibration in a plain browser; silent when neither exists.
 *
 * @param {{
 *   shell?: { haptic?: (kind: string) => void },
 *   vibrate?: (ms: number) => boolean,
 * }} host in the page: `{ shell: window.PiChatShell, vibrate: (ms) => navigator.vibrate?.(ms) ?? false }`
 * @returns {(kind: HapticKind) => void}
 */
export const createHaptics = (host) => (kind) => {
  if (typeof host.shell?.haptic === 'function') host.shell.haptic(kind)
  else host.vibrate?.(PULSE[kind])
}
