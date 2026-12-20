import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createTrackpad } from '../assets/trackpad.js'

/** @type {import('../assets/trackpad.js').Tier[]} */
const tiers = [
  { size: 'char', px: 8, below: 0.15 },
  { size: 'word', px: 16, below: 0.6 },
  { size: 'sentence', px: 24, below: 1.4 },
  { size: 'paragraph', px: 32, below: Infinity },
]

/** @returns {ReturnType<typeof createTrackpad>} */
const pad = () => createTrackpad({ tiers, linePx: 24 })

/**
 * Move the finger in a straight line, one move every 10 ms, and total
 * what the trackpad answers.
 *
 * @param {ReturnType<typeof createTrackpad>} trackpad
 * @param {{ x: number, y: number, t: number }} at where the finger is, updated
 * @param {number} dx px per move
 * @param {number} moves
 * @param {number} [dy] px per move
 */
const slide = (trackpad, at, dx, moves, dy = 0) => {
  /** @type {string[]} */
  const sizes = []
  let steps = 0
  let back = 0
  let lines = 0
  for (let i = 0; i < moves; i++) {
    at.x += dx
    at.y += dy
    at.t += 10
    const move = trackpad.move(at.x, at.y, at.t)
    steps += move.steps
    back += move.back
    lines += move.lines
    if (move.steps !== 0) sizes.push(move.size)
  }
  return { steps, back, lines, sizes }
}

/**
 * @param {ReturnType<typeof createTrackpad>} trackpad
 * @param {number} [x]
 */
const touch = (trackpad, x = 0) => {
  const at = { x, y: 0, t: 0 }
  trackpad.begin(at.x, at.y, at.t)
  return at
}

describe('the visual mode trackpad', () => {
  it('steps by character when the finger moves slowly', () => {
    const trackpad = pad()
    const { steps, sizes } = slide(trackpad, touch(trackpad), 1, 40)
    assert.equal(steps, 4, '40 px, less the 8 px a touch may wobble, at 8 px a character')
    assert.deepEqual([...new Set(sizes)], ['char'])
  })

  it('moves nothing while a finger lands, rests or wobbles in place', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    for (const [x, y] of /** @type {[number, number][]} */ ([
      [3, 2],
      [-4, 5],
      [6, -3],
      [0, 7],
    ])) {
      at.t += 200
      assert.deepEqual(trackpad.move(x, y, at.t), { back: 0, steps: 0, size: 'char', lines: 0 })
    }
  })

  it('steps by word at an ordinary pace', () => {
    const trackpad = pad()
    const { sizes } = slide(trackpad, touch(trackpad), 4, 20)
    assert.equal(sizes.at(-1), 'word')
  })

  it('never jumps by sentence or paragraph on a quick twitch', () => {
    const trackpad = pad()
    const { sizes } = slide(trackpad, touch(trackpad), 20, 8)
    assert.ok(sizes.length > 0)
    assert.ok(
      sizes.every((size) => size === 'char' || size === 'word'),
      `a 80 ms flick stepped ${sizes.join(', ')}`,
    )
  })

  it('unlocks sentence, then paragraph steps once the finger holds a fast pace', () => {
    for (const [dx, size] of /** @type {const} */ ([
      [10, 'sentence'],
      [20, 'paragraph'],
    ])) {
      const trackpad = pad()
      const { sizes } = slide(trackpad, touch(trackpad), dx, 30)
      assert.equal(sizes.at(-1), size, `${dx} px per 10 ms`)
      assert.ok(sizes.indexOf(size) > 0, 'finer steps come first')
    }
  })

  it('regains character precision as soon as the finger slows down', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    slide(trackpad, at, 20, 30)
    const { sizes } = slide(trackpad, at, 1, 40)
    assert.equal(sizes.at(-1), 'char')
  })

  it('retraces every step when the finger goes back to where the touch began', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    const out = slide(trackpad, at, 20, 30)
    assert.ok(out.steps > 10)
    const home = slide(trackpad, at, -1, 600)
    assert.equal(home.back, out.steps, 'every step out is retraced on the way back')
    assert.equal(home.steps, 0, 'no new step until the start is passed')
  })

  it('retraces a step once the finger is back past its middle, not before', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    assert.equal(slide(trackpad, at, 1, 24).steps, 2, 'two characters: 8 px wobble, then 16 px')
    assert.equal(slide(trackpad, at, -1, 3).back, 0, 'a small wobble back keeps them')
    assert.equal(slide(trackpad, at, -1, 2).back, 1, 'past the middle of the last step')
  })

  it('steps the other way once the finger passes the start', () => {
    const trackpad = pad()
    const at = touch(trackpad, 100)
    slide(trackpad, at, 1, 30)
    const left = slide(trackpad, at, -1, 80)
    assert.ok(left.back > 0)
    assert.ok(left.steps < 0, 'past the start, the end moves left')
  })

  it('ignores up and down drift while the finger slides sideways', () => {
    const trackpad = pad()
    const { lines, steps } = slide(trackpad, touch(trackpad), 3, 40, 1)
    assert.equal(lines, 0)
    assert.ok(steps > 0)
  })

  it('steps by line when the finger sets off up or down', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    at.t += 100
    const move = trackpad.move(0, 50, at.t)
    assert.equal(move.lines, 1, '50 px, less the 8 px wobble, at 24 px a line')
    assert.equal(move.steps, 0)
    at.t += 100
    assert.equal(trackpad.move(4, 100, at.t).lines, 2)
  })

  it('turns to lines when the finger clearly turns up or down mid-slide', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    slide(trackpad, at, 2, 20)
    const turned = slide(trackpad, at, 0, 20, 4)
    assert.ok(turned.lines >= 2, `${turned.lines} lines`)
    assert.equal(turned.steps, 0)
  })

  it('retraces the character steps of the last moments before the finger lifts', () => {
    const trackpad = pad()
    const at = touch(trackpad)
    slide(trackpad, at, 1, 40)
    assert.equal(trackpad.end(at.t + 20), 1, 'the step made 10 ms before the lift')
  })

  it('keeps steps made well before the lift, and coarser ones', () => {
    const slow = pad()
    const at = touch(slow)
    slide(slow, at, 1, 40)
    assert.equal(slow.end(at.t + 200), 0)
    const fast = pad()
    const there = touch(fast)
    slide(fast, there, 20, 30)
    assert.equal(fast.end(there.t + 5), 0)
  })

  it('tells a clean tap from a slide or a resting finger', () => {
    const trackpad = pad()
    let at = touch(trackpad)
    trackpad.move(2, 1, 60)
    trackpad.end(120)
    assert.equal(trackpad.tapped(), true)
    at = touch(trackpad)
    slide(trackpad, at, 4, 10)
    trackpad.end(at.t)
    assert.equal(trackpad.tapped(), false, 'a slide')
    touch(trackpad)
    trackpad.end(900)
    assert.equal(trackpad.tapped(), false, 'a finger left resting')
  })

  it('does nothing between touches', () => {
    const trackpad = pad()
    assert.deepEqual(trackpad.move(200, 200, 10), { back: 0, steps: 0, size: 'char', lines: 0 })
    assert.equal(trackpad.end(20), 0)
    trackpad.begin(0, 0, 0)
    trackpad.end(10)
    assert.deepEqual(trackpad.move(200, 200, 30), { back: 0, steps: 0, size: 'char', lines: 0 })
  })
})
