/**
 * The selection trackpad's gesture: horizontal travel of one finger turned
 * into whole word steps for the moving end. Travel short of a step is kept,
 * so a slow slide still steps.
 *
 * @param {{ stepPx: number }} options how far a finger travels per word
 * @returns {{
 *   begin(x: number): void,
 *   move(x: number): number,
 *   end(): void,
 * }} `move` answers the steps since the last move: positive right, negative
 *   left, 0 between touches
 */
export const createTrackpad = ({ stepPx }) => {
  /** @type {number | null} */
  let origin = null
  let taken = 0
  return {
    begin(x) {
      origin = x
      taken = 0
    },
    move(x) {
      if (origin === null) return 0
      const total = Math.trunc((x - origin) / stepPx)
      const steps = total - taken
      taken = total
      return steps
    },
    end() {
      origin = null
    },
  }
}
