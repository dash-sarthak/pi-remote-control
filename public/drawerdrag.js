/** Pixels a finger may wander before a touch picks an axis. */
export const SLOP = 8

/** Speed, in px/ms, past which releasing goes the way the finger was moving, however far. */
export const FLICK_SPEED = 0.4

/** The last stretch of a touch, in ms, whose travel gives its speed at release. */
export const FLICK_WINDOW_MS = 100

/**
 * The drawer's drag as a small state machine; the caller feeds it touch
 * positions and a clock and moves the drawer. A touch anywhere on the
 * screen picks its axis once it passes the slop: travel toward the
 * drawer's other state (right while closed, left while open) that leads
 * the vertical drift claims the touch, anything else belongs to scrolling
 * for the rest of the touch. Releasing a claimed touch settles the drawer
 * the way a quick flick was going, or else by whether it travelled past
 * half the drawer's width. The flick's speed is its travel over the last
 * `FLICK_WINDOW_MS` before release, so one jittery event cannot decide it
 * and a finger that rested before lifting flicks nothing.
 *
 * @returns {{
 *   begin(x: number, y: number, t: number, from: 'closed' | 'open' | null): void,
 *   move(x: number, y: number, t: number): number | null,
 *   end(width: number, t?: number): 'open' | 'close' | 'none',
 * }} `begin` takes the drawer's state, or null when the touch may not
 *   drag it; `move` returns how far the touch has travelled toward the
 *   other state in px (never below 0) once it claims the touch, else null;
 *   `end` takes the release time, by default the last move's
 */
export const createDrawerDrag = () => {
  /** @type {{ x: number, y: number, from: 'closed' | 'open' } | null} */
  let start = null
  let dragging = false
  /** @type {{ x: number, t: number }[]} */
  let recent = []
  const reset = () => {
    start = null
    dragging = false
    recent = []
  }
  /** @param {number} dx */
  const toward = (dx) => (start?.from === 'open' ? -dx : dx)
  /**
   * @param {number} t
   * @returns {number} px/ms toward the other state over the window before `t`
   */
  const speedAt = (t) => {
    const inWindow = recent.filter((point) => point.t >= t - FLICK_WINDOW_MS)
    const first = inWindow[0]
    const last = inWindow[inWindow.length - 1]
    if (first === undefined || last === undefined || last.t === first.t) return 0
    return toward(last.x - first.x) / (last.t - first.t)
  }
  return {
    begin(x, y, t, from) {
      reset()
      if (from !== null) start = { x, y, from }
      recent = [{ x, t }]
    },
    move(x, y, t) {
      if (start === null) return null
      const travel = toward(x - start.x)
      if (!dragging) {
        const drift = Math.abs(y - start.y)
        if (Math.abs(x - start.x) <= SLOP && drift <= SLOP) return null
        if (travel <= drift) {
          start = null
          return null
        }
        dragging = true
      }
      recent = [...recent.filter((point) => point.t >= t - FLICK_WINDOW_MS), { x, t }]
      return Math.max(0, travel)
    },
    end(width, t = recent[recent.length - 1]?.t ?? 0) {
      const last = recent[recent.length - 1]
      if (start === null || !dragging || last === undefined) {
        reset()
        return 'none'
      }
      const velocity = speedAt(t)
      const travel = toward(last.x - start.x)
      const crossed = velocity > FLICK_SPEED || (travel > width / 2 && velocity >= -FLICK_SPEED)
      const from = start.from
      reset()
      return (from === 'closed') === crossed ? 'open' : 'close'
    },
  }
}
