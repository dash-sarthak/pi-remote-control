/**
 * The selection trackpad's gesture: one finger's travel turned into whole
 * steps for the moving end, sideways into words and up or down into
 * lines. Travel short of a step is kept, so a slow slide still steps.
 *
 * @param {{ wordPx: number, linePx: number }} options how far a finger
 *   travels per word and per line
 * @returns {{
 *   begin(x: number, y: number): void,
 *   move(x: number, y: number): { words: number, lines: number },
 *   end(): void,
 * }} `move` answers the steps since the last move: right and down
 *   positive; none between touches
 */
export const createTrackpad = ({ wordPx, linePx }) => {
  /** @type {{ x: number, y: number } | null} */
  let origin = null
  let wordsTaken = 0
  let linesTaken = 0
  return {
    begin(x, y) {
      origin = { x, y }
      wordsTaken = 0
      linesTaken = 0
    },
    move(x, y) {
      if (origin === null) return { words: 0, lines: 0 }
      const words = Math.trunc((x - origin.x) / wordPx)
      const lines = Math.trunc((y - origin.y) / linePx)
      const step = { words: words - wordsTaken, lines: lines - linesTaken }
      wordsTaken = words
      linesTaken = lines
      return step
    },
    end() {
      origin = null
    },
  }
}
