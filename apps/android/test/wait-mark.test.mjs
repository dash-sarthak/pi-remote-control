import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LOGO_PATH } from '../assets/icons.js'
import { PI_CELLS, waitMarkSvg } from '../assets/wait-mark.js'

/**
 * The cells of a 4×4 grid that an even-odd path of absolute and relative
 * `M h v H V z` moves fills, by testing each cell's centre against every
 * closed outline.
 *
 * @param {string} path
 * @returns {Set<string>} filled cells as `x,y`
 */
const filledCells = (path) => {
  /** @type {Array<Array<[number, number]>>} */
  const outlines = []
  /** @type {Array<[number, number]>} */
  let outline = []
  let x = 0
  let y = 0
  for (const [, command, argument] of path.matchAll(/([MhvHVz])\s*([\d.]*(?:\s+[\d.]+)?)/g)) {
    if (command === 'M') {
      ;[x, y] = (argument ?? '').trim().split(/\s+/).map(Number)
      outline = [[x, y]]
    } else if (command === 'h') x += Number(argument)
    else if (command === 'v') y += Number(argument)
    else if (command === 'H') x = Number(argument)
    else if (command === 'V') y = Number(argument)
    if (command === 'z') outlines.push(outline)
    else if (command !== 'M') outline.push([x, y])
  }
  const inside = (/** @type {number} */ px, /** @type {number} */ py) =>
    outlines.reduce((count, points) => {
      let crossings = 0
      points.forEach(([x1, y1], i) => {
        const [x2, y2] = points[(i + 1) % points.length] ?? [x1, y1]
        if (y1 > py !== y2 > py && px < x1 + ((py - y1) * (x2 - x1)) / (y2 - y1)) crossings += 1
      })
      return count + crossings
    }, 0) %
      2 ===
    1
  const cells = new Set()
  for (let cy = 0; cy < 4; cy += 1) {
    for (let cx = 0; cx < 4; cx += 1) if (inside(cx + 0.5, cy + 0.5)) cells.add(`${cx},${cy}`)
  }
  return cells
}

describe('Given the π mark the app waits with', () => {
  it('when drawn, then its cells are exactly the logo’s pixels, each once', () => {
    const cells = PI_CELLS.map(([x, y]) => `${x},${y}`)
    assert.equal(new Set(cells).size, cells.length)
    assert.deepEqual(new Set(cells), filledCells(LOGO_PATH))
  })

  it('when animated, then the light sweeps it diagonally: each cell’s turn is x + y', () => {
    const turns = [
      ...waitMarkSvg().matchAll(/x="(\d)" y="(\d)" width="1" height="1" style="--turn: (\d)"/g),
    ]
    assert.equal(turns.length, PI_CELLS.length)
    for (const [, x, y, turn] of turns) assert.equal(Number(turn), Number(x) + Number(y))
  })

  it('when rendered, then it is one square per cell on the logo’s 4×4 grid, hidden from screen readers', () => {
    const svg = waitMarkSvg()
    assert.match(svg, /^<svg viewBox="0 0 4 4" shape-rendering="crispEdges" aria-hidden="true">/)
    assert.equal(svg.match(/<rect /g)?.length, PI_CELLS.length)
  })
})
