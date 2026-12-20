/** Pixels a finger may wander before a touch counts as a drag. */
const SLOP = 8

/** Share of the sheet's height a drag must pass to dismiss it. */
const DISMISS_FRACTION = 0.3

/** Downward speed, in px/ms, at which releasing dismisses however short the drag. */
const FLICK_SPEED = 0.5

/**
 * The swipe-down-to-dismiss gesture of a bottom sheet as a small state
 * machine; the caller feeds it touch positions and a clock and applies the
 * offsets. A gesture becomes a drag only when it first moves clearly
 * downward; upward or sideways starts belong to scrolling for the rest of
 * the touch. Releasing dismisses past 30% of the sheet's height or on a
 * quick downward flick, and otherwise restores the sheet.
 *
 * @returns {{
 *   begin(x: number, y: number, t: number, allowed: boolean): void,
 *   move(x: number, y: number, t: number): number | null,
 *   end(height: number): 'dismiss' | 'restore' | 'none',
 * }} `begin` takes whether the touch may drag at all (false when the
 *   content under it is scrolled down); `move` returns the sheet's offset
 *   in px while dragging, null when the touch is not dragging the sheet
 */
export const createSheetDrag = () => {
  /** @type {{ x: number, y: number } | null} */
  let start = null
  let dragging = false
  let last = { y: 0, t: 0 }
  let velocity = 0
  const reset = () => {
    start = null
    dragging = false
    velocity = 0
  }
  return {
    begin(x, y, t, allowed) {
      reset()
      if (allowed) start = { x, y }
      last = { y, t }
    },
    move(x, y, t) {
      if (start === null) return null
      const dy = y - start.y
      if (!dragging) {
        if (dy > SLOP && dy > Math.abs(x - start.x)) {
          dragging = true
        } else {
          if (Math.abs(x - start.x) > SLOP || dy < -SLOP) start = null
          return null
        }
      }
      velocity = (y - last.y) / Math.max(1, t - last.t)
      last = { y, t }
      return Math.max(0, dy)
    },
    end(height) {
      const offset = start === null ? 0 : Math.max(0, last.y - start.y)
      const outcome = !dragging
        ? 'none'
        : offset > height * DISMISS_FRACTION || velocity > FLICK_SPEED
          ? 'dismiss'
          : 'restore'
      reset()
      return outcome
    },
  }
}
