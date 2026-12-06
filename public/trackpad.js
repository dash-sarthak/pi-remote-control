/**
 * The visual mode trackpad's gesture: one finger's travel turned into
 * steps for the moving end. Up and down go by line. Sideways, the step
 * follows the finger's speed: slow travel steps by character for
 * precision, quicker travel by word, then sentence, then paragraph, and
 * slowing down brings the precision back. Travel short of a step is kept,
 * so a slow slide still steps; a change of step size starts afresh.
 *
 * @typedef {import('./textpick.js').Step} Step
 * @typedef {{ size: Step, px: number, below: number }} Tier a step size, the
 *   travel per step, and the speed (px/ms) it holds below
 * @param {{ tiers: Tier[], linePx: number }} options tiers from slowest
 * @returns {{
 *   begin(x: number, y: number, t: number): void,
 *   move(x: number, y: number, t: number): { steps: number, size: Step, lines: number },
 *   end(): void,
 * }} `move` answers the steps since the last move (right and down
 *   positive) and their size; none between touches
 */
export const createTrackpad = ({ tiers, linePx }) => {
  /** How much each move's speed counts against the speed so far. */
  const SMOOTHING = 0.4
  const slowest = /** @type {Tier} */ (tiers[0])
  /** @type {{ x: number, y: number, t: number } | null} */
  let last = null
  let speed = 0
  let tier = slowest
  let across = 0
  let down = 0
  return {
    begin(x, y, t) {
      last = { x, y, t }
      speed = 0
      tier = slowest
      across = 0
      down = 0
    },
    move(x, y, t) {
      if (last === null) return { steps: 0, size: slowest.size, lines: 0 }
      const dx = x - last.x
      const dt = t - last.t
      if (dt > 0) speed += SMOOTHING * (Math.abs(dx) / dt - speed)
      const now = tiers.find((each) => speed < each.below) ?? tier
      if (now !== tier) {
        tier = now
        across = 0
      }
      across += dx
      down += y - last.y
      last = { x, y, t }
      const steps = Math.trunc(across / tier.px)
      across -= steps * tier.px
      const lines = Math.trunc(down / linePx)
      down -= lines * linePx
      return { steps, size: tier.size, lines }
    },
    end() {
      last = null
    },
  }
}
