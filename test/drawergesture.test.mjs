import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createDrawerGesture } from '../public/drawergesture.js'

/** Runs one touch through the gesture from (x, y) at t0.
 *
 * @param {ReturnType<typeof createDrawerGesture>} gesture
 * @param {[number, number, number][]} points
 */
const flick = (gesture, points) => {
  const [first, ...rest] = points
  if (first === undefined) return
  const [x, y, t] = first
  gesture.down(x, y, t, true)
  for (const [px, py, pt] of rest) gesture.move(px, py, pt)
  gesture.up()
}

/** A gesture wired to a fired log. */
const gestureWith = () => {
  /** @type {number[]} */
  const fired = []
  const gesture = createDrawerGesture({ onOpen: () => fired.push(1) })
  return { gesture, fired }
}

describe('the drawer swipe gesture', () => {
  it('opens the drawer when a rightward flick anywhere crosses the distance in time', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [210, 602, 40],
      [230, 605, 120],
      [240, 606, 200],
      [258, 608, 260],
    ])
    assert.deepEqual(fired, [1])
  })

  it('fires exactly once for a touch that keeps moving past the distance', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [220, 600, 60],
      [280, 600, 140],
      [340, 600, 220],
    ])
    assert.deepEqual(fired, [1])
  })

  it('does not open a slow rightward drag that crosses past the time budget', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [220, 600, 300],
      [260, 600, 700],
    ])
    assert.deepEqual(fired, [])
  })

  it('opens a leisurely swipe that crosses inside the budget', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [220, 604, 150],
      [240, 606, 300],
      [262, 608, 450],
    ])
    assert.deepEqual(fired, [1])
  })

  it('survives the small vertical drift a real flick starts with', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [202, 612, 60],
      [210, 616, 120],
      [240, 612, 180],
      [268, 610, 240],
    ])
    assert.deepEqual(fired, [1])
  })

  it('belongs to vertical scrolling when the start drifts downward', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [206, 640, 60],
      [240, 700, 140],
      [300, 760, 220],
    ])
    assert.deepEqual(fired, [])
  })

  it('belongs to vertical scrolling when the start drifts upward', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [206, 560, 60],
      [240, 500, 140],
      [300, 440, 220],
    ])
    assert.deepEqual(fired, [])
  })

  it('does not open a short sideways nudge within the slop', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [207, 602, 60],
    ])
    assert.deepEqual(fired, [])
  })

  it('defers to the caller: an unallowed touch never opens', () => {
    const { gesture, fired } = gestureWith()
    gesture.down(200, 600, 0, false)
    gesture.move(280, 600, 140)
    gesture.up()
    assert.deepEqual(fired, [])
  })

  it('a cancelled touch never opens, not even on later moves', () => {
    const { gesture, fired } = gestureWith()
    gesture.down(200, 600, 0, true)
    gesture.move(210, 600, 40)
    gesture.cancel()
    gesture.move(280, 600, 140)
    gesture.up()
    assert.deepEqual(fired, [])
  })

  it('a fresh touch after a fired one can fire again', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [280, 600, 140],
    ])
    flick(gesture, [
      [200, 600, 0],
      [280, 600, 140],
    ])
    assert.deepEqual(fired, [1, 1])
  })

  it('a fresh touch after a dead one can fire again', () => {
    const { gesture, fired } = gestureWith()
    flick(gesture, [
      [200, 600, 0],
      [206, 640, 60],
      [300, 760, 220],
    ])
    flick(gesture, [
      [200, 600, 0],
      [280, 600, 140],
    ])
    assert.deepEqual(fired, [1])
  })
})
