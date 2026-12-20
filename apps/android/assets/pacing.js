/**
 * Smooths a burst of streamed deltas into a steady flow: deltas queue and
 * release on a fixed cadence, a budget of characters per tick, so lumpy
 * upstream arrivals paint as even progress instead of one jump. Anything
 * that is not a delta — a tool event, the message's end — releases the
 * queue first, so the order state sees is never rearranged.
 *
 * @template E the stream's event shape
 * @param {{
 *   deliver: (event: E) => void,
 *   interval?: number,
 *   perTick?: number,
 *   catchUp?: number,
 *   schedule?: (task: () => void) => number,
 *   cancel?: (timer: number) => void,
 * }} options
 *   `interval` ms between releases, `perTick` the minimum characters a
 *   release moves, `catchUp` the divisor that lets a big backlog release
 *   faster; `schedule`/`cancel` inject the timer so tests run the clock.
 * @returns {{ push(event: E): void, flush(): void, drop(): void,
 *   pending(): number }}
 */
export const createPacer = ({
  deliver,
  interval = 16,
  perTick = 4,
  catchUp = 6,
  schedule = (task) => /** @type {number} */ (/** @type {unknown} */ (setTimeout(task, interval))),
  cancel = (timer) => clearTimeout(timer),
}) => {
  /** @type {Array<{ index: number | undefined, delta: string }>} */
  const queue = []
  /** @type {number | null} */
  let timer = null

  /** Characters still waiting to release. */
  const pending = () => queue.reduce((sum, each) => sum + each.delta.length, 0)

  const tick = () => {
    const remaining = pending()
    if (remaining === 0) {
      timer = null
      return
    }
    let budget = releaseChars(remaining, perTick, catchUp)
    while (budget > 0) {
      const head = queue[0]
      if (head === undefined) break
      if (head.delta.length <= budget) {
        budget -= head.delta.length
        queue.shift()
        deliver(/** @type {E} */ (deltaEvent(head)))
      } else {
        deliver(
          /** @type {E} */ (deltaEvent({ index: head.index, delta: head.delta.slice(0, budget) })),
        )
        queue[0] = { index: head.index, delta: head.delta.slice(budget) }
        budget = 0
      }
    }
    timer = queue.length > 0 ? schedule(tick) : null
  }

  const release = () => {
    if (timer !== null) {
      cancel(timer)
      timer = null
    }
    while (queue.length > 0) {
      const head = queue.shift()
      if (head !== undefined) deliver(/** @type {E} */ (deltaEvent(head)))
    }
  }

  return {
    /**
     * Queue one streamed event. Deltas wait for the next tick; any other
     * event releases what is pending first, then goes through itself.
     *
     * @param {E} event
     */
    push: (event) => {
      const wire = /** @type {{ type?: unknown, index?: unknown, delta?: unknown }} */ (event)
      if (wire.type === 'block_delta' && typeof wire.delta === 'string' && wire.delta !== '') {
        queue.push({
          index: typeof wire.index === 'number' ? wire.index : undefined,
          delta: wire.delta,
        })
        if (timer === null) timer = schedule(tick)
        return
      }
      release()
      deliver(event)
    },
    /** Release everything pending now, in order. */
    flush: release,
    /** Discard everything pending: the stream they belong to is leaving. */
    drop: () => {
      if (timer !== null) {
        cancel(timer)
        timer = null
      }
      queue.length = 0
    },
    /** Characters still waiting to release. */
    pending,
  }
}

/**
 * @param {{ index: number | undefined, delta: string }} queued
 * @returns {{ type: string, index: number | undefined, delta: string }}
 */
const deltaEvent = (queued) => ({ type: 'block_delta', index: queued.index, delta: queued.delta })

/**
 * How many characters one release moves: never below the minimum flow,
 * otherwise proportional to the backlog so a burst catches up.
 *
 * @param {number} remaining characters waiting
 * @param {number} perTick minimum characters per release
 * @param {number} catchUp release everything in about this many ticks
 * @returns {number}
 */
export const releaseChars = (remaining, perTick, catchUp) =>
  Math.max(perTick, Math.ceil(remaining / catchUp))
