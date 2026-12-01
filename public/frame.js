/**
 * Coalesces state pushes into at most one render per scheduled frame.
 * Folding stays synchronous in the caller — every push is the caller's new
 * state — while the DOM catches up once per frame with the newest state.
 * This is what turns a reconnect's burst of replayed stream events into a
 * single rebuild instead of hundreds.
 *
 * @template S
 * @param {(state: S) => void} render
 * @param {(task: () => void) => void} schedule frames the flush; pass
 *   `(task) => requestAnimationFrame(task)` in the browser
 * @returns {{ push(state: S): void }}
 */
export const createFrameBatch = (render, schedule) => {
  /** @type {S | null} */
  let latest = null
  let queued = false
  const flush = () => {
    queued = false
    if (latest === null) return
    const state = latest
    latest = null
    render(state)
  }
  return {
    push: (state) => {
      latest = state
      if (!queued) {
        queued = true
        schedule(flush)
      }
    },
  }
}
