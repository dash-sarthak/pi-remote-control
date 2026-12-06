/**
 * The visual mode trackpad's gesture: one finger's travel turned into
 * steps for the moving end, forgiving of a careless hand.
 *
 * - A touch moves nothing until it leaves a small circle (`slop`), so a
 *   finger landing, resting or wobbling does not step.
 * - It then holds to the axis it set off along: sideways steps through
 *   the text, up and down by line. Drift off that axis counts only once
 *   it clearly takes over (`switchPx`, and twice the travel along the
 *   axis since its last step).
 * - Sideways, the step follows the finger's speed: slow travel steps by
 *   character, quicker by word. Coarser steps (sentence, paragraph)
 *   unlock one at a time, each once the finger has held their speed for
 *   `sustainMs`, so a twitch never jumps paragraphs; slowing down brings
 *   the precision back at once.
 * - Every step is a mark on the finger's path. Moving back past the
 *   middle of the last mark retraces it, so bringing the finger back to
 *   where the touch began restores what the touch began with, however
 *   fast the way out was. Past the start, steps go the other way.
 * - Character steps of the last `liftMs` before the finger lifts are
 *   retraced too: a fingertip rolling off the glass nudges the end.
 *
 * @typedef {import('./textpick.js').Step} Step
 * @typedef {{ size: Step, px: number, below: number }} Tier a step size, the
 *   travel per step, and the speed (px/ms) it holds below
 * @typedef {{ back: number, steps: number, size: Step, lines: number }} Motion
 *   `back` earlier steps to retrace first (latest first), then `steps`
 *   sideways (right positive) of `size`, or `lines` (down positive)
 * @param {{
 *   tiers: Tier[],
 *   linePx: number,
 *   slop?: number,
 *   switchPx?: number,
 *   sustainMs?: number,
 *   liftMs?: number,
 *   tapMs?: number,
 * }} options tiers from slowest; the first two need no sustained speed
 * @returns {{
 *   begin(x: number, y: number, t: number): void,
 *   move(x: number, y: number, t: number): Motion,
 *   end(t: number): number,
 *   tapped(): boolean,
 * }} `end` answers how many steps to retrace at the lift; `tapped`
 *   whether the last touch was a clean tap: short, never past the slop
 */
export const createTrackpad = ({
  tiers,
  linePx,
  slop = 8,
  switchPx = 24,
  sustainMs = 100,
  liftMs = 50,
  tapMs = 300,
}) => {
  /** How much each move's speed counts against the speed so far. */
  const SMOOTHING = 0.4
  /** The coarsest tier any speed reaches at once. */
  const FREE = Math.min(1, tiers.length - 1)
  const slowest = /** @type {Tier} */ (tiers[0])
  /** @param {Step} size @returns {Motion} */
  const still = (size) => ({ back: 0, steps: 0, size, lines: 0 })

  /** @typedef {'x' | 'y'} Axis */
  /** @typedef {{ axis: Axis, from: number, at: number, t: number, size: Step | 'line' }} Mark */
  /** @type {{ x: number, y: number, t: number } | null} */
  let last = null
  let down = { x: 0, y: 0, t: 0 }
  /** @type {{ x: number, y: number } | null} where travel counts from, once the slop is left */
  let origin = null
  /** @type {Axis} */
  let axis = 'x'
  let anchor = { x: 0, y: 0 }
  let since = { x: 0, y: 0 }
  /** Where along the axis its run of marks begins: the origin, or where the finger turned onto it. */
  let base = 0
  /** @type {Mark[]} */
  let marks = []
  let speed = 0
  let ramp = FREE
  /** @type {number | null} */
  let rampFrom = null
  let tap = false
  /** @type {Tier} */
  let tier = slowest

  /**
   * The tier the finger has earned at time `t`.
   *
   * @param {number} t
   * @returns {Tier}
   */
  const tierAt = (t) => {
    const found = tiers.findIndex((each) => speed < each.below)
    const fast = found === -1 ? tiers.length - 1 : found
    if (fast <= FREE) {
      ramp = FREE
      rampFrom = null
    } else if (fast > ramp) {
      rampFrom ??= t
      if (t - rampFrom >= sustainMs) {
        ramp += 1
        rampFrom = fast > ramp ? t : null
      }
    } else {
      ramp = fast
      rampFrom = null
    }
    return /** @type {Tier} */ (tiers[Math.min(fast, ramp)])
  }

  return {
    begin(x, y, t) {
      last = { x, y, t }
      down = { x, y, t }
      origin = null
      axis = 'x'
      anchor = { x: 0, y: 0 }
      since = { x: 0, y: 0 }
      base = 0
      marks = []
      speed = 0
      ramp = FREE
      rampFrom = null
      tap = false
    },
    move(x, y, t) {
      if (last === null) return still(slowest.size)
      const prev = last
      last = { x, y, t }
      if (origin === null) {
        const dx = x - down.x
        const dy = y - down.y
        const distance = Math.hypot(dx, dy)
        if (distance <= slop) return still(slowest.size)
        origin = { x: down.x + (dx / distance) * slop, y: down.y + (dy / distance) * slop }
        axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
      }
      if (t > prev.t) speed += SMOOTHING * (Math.abs(x - prev.x) / (t - prev.t) - speed)
      const travel = { x: x - origin.x, y: y - origin.y }
      const earned = tierAt(t)
      if (earned !== tier && axis === 'x') anchor.x = travel.x
      tier = earned
      const off = axis === 'x' ? 'y' : 'x'
      const offGone = Math.abs(travel[off] - since[off])
      if (offGone >= switchPx && offGone >= 2 * Math.abs(travel[axis] - since[axis])) {
        axis = off
        anchor[axis] = since[axis]
        base = since[axis]
        since = travel
      }
      /** @returns {Mark | undefined} the latest mark, when it is on this axis */
      const topHere = () => {
        const top = marks.at(-1)
        return top?.axis === axis ? top : undefined
      }
      let back = 0
      for (let top = topHere(); top !== undefined; top = topHere()) {
        const out = Math.sign(top.at - top.from)
        if ((travel[axis] - (top.from + top.at) / 2) * out >= 0) break
        marks.pop()
        back++
        anchor[axis] = topHere() === undefined ? top.from - out * slop : travel[axis]
        since = travel
      }
      if (back > 0) return { ...still(tier.size), back }
      const px = axis === 'x' ? tier.px : linePx
      const gone = travel[axis] - anchor[axis]
      const way = Math.sign(gone)
      const count = Math.trunc(Math.abs(gone) / px)
      const top = topHere()
      const out = top === undefined ? way : Math.sign(top.at - top.from)
      const moving = Math.sign(axis === 'x' ? x - prev.x : y - prev.y)
      if (count === 0 || way !== out || moving === -way) return still(tier.size)
      for (let i = 1; i <= count; i++) {
        const from = marks.at(-1)?.axis === axis ? /** @type {Mark} */ (marks.at(-1)).at : base
        const at = anchor[axis] + way * px * i
        marks.push({ axis, from, at, t, size: axis === 'x' ? tier.size : 'line' })
      }
      anchor[axis] += way * px * count
      since = travel
      return axis === 'x'
        ? { ...still(tier.size), steps: way * count }
        : { ...still(tier.size), lines: way * count }
    },
    end(t) {
      if (last === null) return 0
      let back = 0
      for (let top = marks.at(-1); top !== undefined; top = marks.at(-1)) {
        if (top.size !== 'char' || t - top.t > liftMs) break
        marks.pop()
        back++
      }
      tap = origin === null && t - down.t < tapMs
      last = null
      origin = null
      return back
    },
    tapped() {
      return tap
    },
  }
}
