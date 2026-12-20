/**
 * The mark the app waits with (owner decision 2026-12-19: waits show on
 * screen, as the app's own shapes, never words or chat-app placeholders).
 *
 * It is the π logo itself, drawn cell by cell on the logo's 4×4 grid, so a
 * light can sweep its pixels diagonally, top left to bottom right: a cell's
 * turn is `x + y`. shell.css runs the sweep and holds the mark still under
 * reduced motion.
 */

/** The logo's lit cells as `[x, y]`, in reading order. */
export const PI_CELLS = /** @type {ReadonlyArray<readonly [number, number]>} */ ([
  [0, 0],
  [1, 0],
  [2, 0],
  [0, 1],
  [2, 1],
  [0, 2],
  [1, 2],
  [3, 2],
  [0, 3],
  [3, 3],
])

/** @returns {string} the mark's SVG: one square per cell, each carrying its turn in the sweep */
export const waitMarkSvg = () =>
  `<svg viewBox="0 0 4 4" shape-rendering="crispEdges" aria-hidden="true">${PI_CELLS.map(
    ([x, y]) => `<rect x="${x}" y="${y}" width="1" height="1" style="--turn: ${x + y}"/>`,
  ).join('')}</svg>`
