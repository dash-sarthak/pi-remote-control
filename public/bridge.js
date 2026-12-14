/**
 * The app's handle on the shell bridge. Android injects `window.PiChatShell`
 * into every frame, artifact frames included, so the shell answers only
 * calls that carry the capability token it hands to the app page once per
 * load (java/src/pichat/ShellCapability.java). This claims it at boot and
 * puts it ahead of every call's own arguments, so callers keep the plain
 * method shapes.
 *
 * @typedef {{
 *   copy?: (text: string) => void,
 *   haptic?: (kind: string) => void,
 *   immersive?: (on: boolean) => void,
 *   capture?: (id: string) => void,
 *   micStart?: () => string | null,
 *   micStop?: () => void,
 *   micLevel?: () => number,
 *   touch?: (kind: string, x: number, y: number) => void,
 *   frame?: (label: string) => void,
 *   benchDone?: (id: string) => void,
 *   held: () => boolean,
 * }} Shell
 *   `held` says whether the app holds the token, claiming it if it can; a
 *   frame that runs code not the app's (an artifact, a fixture) opens only
 *   once it does, so that frame can never claim the token first
 */

/** @type {ReadonlyArray<keyof Shell>} */
const METHODS = [
  'copy',
  'haptic',
  'immersive',
  'capture',
  'micStart',
  'micStop',
  'micLevel',
  'touch',
  'frame',
  'benchDone',
]

/**
 * The bridge with the token filled in; claims at once, and again on a call
 * if the boot claim came back empty (the shell renews the token as the page
 * starts, and that news can land a moment after the page's first script).
 *
 * @param {unknown} raw `window.PiChatShell`
 * @returns {Shell | undefined} undefined in a browser tab, or in an app that predates the capability
 */
export const bridgeOf = (raw) => {
  const shell = /** @type {Record<string, unknown> | null | undefined} */ (raw)
  const claim = shell?.claim
  if (shell === null || shell === undefined || typeof claim !== 'function') return undefined
  /** @type {string | null} */
  let token = claim.call(shell)
  const current = () => (token ??= claim.call(shell))
  /** @type {Record<string, unknown>} */
  const bridge = { held: () => current() !== null }
  for (const name of METHODS) {
    const method = shell[name]
    if (typeof method !== 'function') continue
    bridge[name] = (/** @type {unknown[]} */ ...args) => method.call(shell, current(), ...args)
  }
  return /** @type {Shell} */ (bridge)
}
