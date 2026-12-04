/** Pixels a finger may wander before a touch commits to a direction. */
const SLOP = 10

/** Rightward travel, in px, a flick must pass to open the drawer. */
const DISTANCE = 56

/** Longest a touch may take, in ms, from its start to cross the distance. */
const BUDGET_MS = 350

/**
 * The swipe-from-anywhere gesture that opens the drawer, as a small state
 * machine; the caller feeds it pointer positions and timestamps and applies
 * the open. A touch commits only to clearly rightward travel: vertical drift
 * past the slop belongs to scrolling and kills the touch. Crossing
 * `DISTANCE` within `BUDGET_MS` of the start fires `onOpen` exactly once.
 * `down` takes whether the touch may open the drawer at all — false over
 * text fields, while overlays sit above the drawer, or when it is open.
 *
 * @param {{ onOpen: () => void }} options
 * @returns {{
 *   down(x: number, y: number, t: number, allowed: boolean): void,
 *   move(x: number, y: number, t: number): void,
 *   up(): void,
 *   cancel(): void,
 * }}
 */
export const createDrawerGesture = ({ onOpen }) => {
  /** @type {{ x: number, y: number, t: number } | null} */
  let start = null
  const reset = () => {
    start = null
  }
  return {
    down(x, y, t, allowed) {
      reset()
      if (allowed) start = { x, y, t }
    },
    move(x, y, t) {
      if (start === null) return
      const dx = x - start.x
      const dy = y - start.y
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > SLOP) {
        reset()
        return
      }
      if (dx > SLOP && dx >= DISTANCE && t - start.t <= BUDGET_MS) {
        reset()
        onOpen()
      }
    },
    up: reset,
    cancel: reset,
  }
}
