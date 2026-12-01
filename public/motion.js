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
