import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createTrackpad } from '../public/trackpad.js'

/** @type {import('../public/trackpad.js').Tier[]} */
const tiers = [
  { size: 'char', px: 8, below: 0.15 },
  { size: 'word', px: 16, below: 0.6 },
  { size: 'sentence', px: 24, below: 1.4 },
  { size: 'paragraph', px: 32, below: Infinity },
]

/**
 * Slide sideways at a steady speed and collect the steps.
 *
 * @param {ReturnType<typeof createTrackpad>} pad
 * @param {{ x: number, t: number }} at where the finger is, updated
 * @param {number} pxPerMove
 * @param {number} moves
 */
const slide = (pad, at, pxPerMove, moves) => {
  /** @type {string[]} */
  const sizes = []
  let steps = 0
  for (let i = 0; i < moves; i++) {
    at.x += pxPerMove
    at.t += 10
    const move = pad.move(at.x, 0, at.t)
    steps += move.steps
    if (move.steps !== 0) sizes.push(move.size)
  }
  return { steps, sizes }
}

describe('the visual mode trackpad', () => {
  it('steps by character when the finger moves slowly', () => {
    const pad = createTrackpad({ tiers, linePx: 24 })
    const at = { x: 0, t: 0 }
    pad.begin(at.x, 0, at.t)
    const { steps, sizes } = slide(pad, at, 1, 40)
    assert.equal(steps, 5)
    assert.deepEqual([...new Set(sizes)], ['char'])
  })

  it('steps by word at an ordinary pace, by sentence fast, by paragraph faster still', () => {
    for (const [pxPerMove, size] of /** @type {const} */ ([
      [4, 'word'],
      [10, 'sentence'],
      [20, 'paragraph'],
    ])) {
      const pad = createTrackpad({ tiers, linePx: 24 })
      const at = { x: 0, t: 0 }
      pad.begin(at.x, 0, at.t)
      const { sizes } = slide(pad, at, pxPerMove, 20)
      assert.equal(sizes.at(-1), size, `${pxPerMove} px per 10 ms`)
    }
  })

  it('regains character precision as the finger slows down again', () => {
    const pad = createTrackpad({ tiers, linePx: 24 })
    const at = { x: 0, t: 0 }
    pad.begin(at.x, 0, at.t)
    slide(pad, at, 10, 20)
    const { sizes } = slide(pad, at, 1, 40)
    assert.equal(sizes.at(-1), 'char')
  })

  it('steps back the same way when the finger moves left', () => {
    const pad = createTrackpad({ tiers, linePx: 24 })
    const at = { x: 100, t: 0 }
    pad.begin(at.x, 0, at.t)
    assert.equal(slide(pad, at, -1, 40).steps, -5)
  })

  it('turns up and down travel into line steps', () => {
    const pad = createTrackpad({ tiers, linePx: 24 })
    pad.begin(0, 0, 0)
    assert.equal(pad.move(0, 50, 100).lines, 2)
    assert.equal(pad.move(0, -30, 200).lines, -3)
  })

  it('does nothing between touches', () => {
    const pad = createTrackpad({ tiers, linePx: 24 })
    assert.deepEqual(pad.move(200, 200, 10), { steps: 0, size: 'char', lines: 0 })
    pad.begin(0, 0, 0)
    pad.end()
    assert.deepEqual(pad.move(200, 200, 10), { steps: 0, size: 'char', lines: 0 })
  })
})
