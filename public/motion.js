/**
 * Tracks when keyed elements first appeared, so an element the renderer
 * rebuilds on every frame resumes its entrance animation instead of
 * restarting it. Pure: the caller supplies keys and the clock.
 *
 * A render that introduces more than `burst` new keys at once (a history
 * load, a reconnect's replay) settles them without animation. Keys absent
 * from a frame are forgotten, so an element that leaves and returns
 * enters again.
 *
 * @param {{ duration: number, burst: number }} options entrance length in
 *   ms, and the most new keys one frame may animate
 * @returns {{ frame(keys: string[], now: number): Map<string, number> }}
 *   `frame` maps each key still entering to the animation delay (ms, zero
 *   or negative) that resumes its entrance at the right point
 */
export const createEntrances = ({ duration, burst }) => {
  /** @type {Map<string, number>} */
  const born = new Map()
  return {
    frame(keys, now) {
      const present = new Set(keys)
      for (const key of [...born.keys()]) if (!present.has(key)) born.delete(key)
      const fresh = keys.filter((key) => !born.has(key))
      const quiet = fresh.length > burst
      for (const key of fresh) born.set(key, quiet ? -Infinity : now)
      /** @type {Map<string, number>} */
      const entering = new Map()
      for (const key of keys) {
        const elapsed = now - (born.get(key) ?? -Infinity)
        if (elapsed < duration) entering.set(key, elapsed === 0 ? 0 : -elapsed)
      }
      return entering
    },
  }
}

/**
 * Tracks expandable blocks opening and closing, so a renderer that rebuilds
 * its DOM every frame can animate both directions: an opening key resumes
 * its entrance, and a key that just closed stays reported (`closing`) long
 * enough for its content to animate out before it is dropped. Keys already
 * open on the first frame are shown settled. Pure: keys and clock come
 * from the caller.
 *
 * @param {{ duration: number }} options animation length in ms
 * @returns {{
 *   frame(openKeys: string[], now: number):
 *     Map<string, { phase: 'opening' | 'closing', delay: number }>,
 * }} `frame` reports every key mid-animation with the animation delay (ms,
 *   zero or negative) that resumes it at the right point
 */
export const createDisclosures = ({ duration }) => {
  /** @type {Map<string, number>} */
  const opened = new Map()
  /** @type {Map<string, number>} */
  const closed = new Map()
  let first = true
  return {
    frame(openKeys, now) {
      const open = new Set(openKeys)
      for (const [key] of opened) {
        if (!open.has(key)) {
          opened.delete(key)
          closed.set(key, now)
        }
      }
      for (const key of open) {
        if (!opened.has(key)) {
          opened.set(key, first ? -Infinity : now)
          closed.delete(key)
        }
      }
      first = false
      /** @type {Map<string, { phase: 'opening' | 'closing', delay: number }>} */
      const moving = new Map()
      /** @param {number} elapsed */
      const delayOf = (elapsed) => (elapsed === 0 ? 0 : -elapsed)
      for (const [key, at] of opened) {
        if (now - at < duration) moving.set(key, { phase: 'opening', delay: delayOf(now - at) })
      }
      for (const [key, at] of closed) {
        if (now - at < duration) moving.set(key, { phase: 'closing', delay: delayOf(now - at) })
        else closed.delete(key)
      }
      return moving
    },
  }
}

/**
 * @typedef {{ session: string | null, title: string, named: boolean }} ShownTitle
 *   a header title as shown: the chat it belongs to, its text, and whether
 *   it is the chat's real name rather than a placeholder
 */

/**
 * Whether the header should play the name-landing animation: the same
 * chat now shows a real name it did not show before.
 *
 * @param {ShownTitle | null} previous the title shown before this render
 * @param {ShownTitle} next the title this render shows
 * @returns {boolean}
 */
export const titleLands = (previous, next) =>
  previous !== null &&
  next.named &&
  previous.session === next.session &&
  previous.title !== next.title

/**
 * Whether a composer layout change may animate its height. While the
 * keyboard is coming or going (the layout change coincides with the
 * composer gaining or losing focus), the shell's height switches at once:
 * the shell's keyboard follow already relayouts the page every frame, and
 * a height animation would race it with a second layout per frame. Slides
 * and fades still animate; keyboard-free changes keep the full morph.
 *
 * @param {boolean} focusChanged whether the change coincides with a composer
 *   focus change
 * @returns {boolean} true when the height may animate
 */
export const composerMorphsHeight = (focusChanged) => !focusChanged
