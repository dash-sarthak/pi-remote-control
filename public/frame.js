/**
 * Coalesces state pushes into at most one render per scheduled frame.
 * A push is the next state, or a function of the latest state — so a
 * response that arrives after a slower fetch folds into the state as it
 * is now, instead of rolling it back to what it was when the request
 * began. Pushes return the folded state. The DOM catches up once per
 * frame with the newest state; this is what turns a reconnect's burst of
 * replayed stream events into a single rebuild instead of hundreds.
 *
 * @template S
 * @param {(state: S) => void} render
 * @param {(task: () => void) => void} schedule frames the flush; pass
 *   `(task) => requestAnimationFrame(task)` in the browser
 * @returns {{ push(next: S | ((state: S) => S)): S }}
 */
export const createFrameBatch = (render, schedule) => {
  /** @type {S | null} */
  let latest = null
  let queued = false
  const flush = () => {
    if (!queued) return
    queued = false
    if (latest !== null) render(latest)
  }
  return {
    /**
     * @param {S | ((state: S) => S)} next
     * @returns {S} the folded state
     * @throws {TypeError} when an updater arrives before any state
     */
    push: (next) => {
      if (typeof next === 'function') {
        if (latest === null)
          throw new TypeError('an updater needs a previous state; push a state first')
        const update = /** @type {(state: S) => S} */ (next)
        latest = update(latest)
      } else {
        latest = next
      }
      if (!queued) {
        queued = true
        schedule(flush)
      }
      return /** @type {S} */ (latest)
    },
  }
}
