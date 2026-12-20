import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createPhotoGesture } from '../assets/photogesture.js'

/** A phone viewport: a fifth of its width is 80px, a sixth of its height ~133px. */
const VIEWPORT = { width: 400, height: 800 }
const PORTRAIT = { width: 400, height: 800 }
const LANDSCAPE = { width: 800, height: 400 }

/**
 * @param {number} x
 * @param {number} y
 */
const at = (x, y) => ({ x, y })

/**
 * A gesture over a photo of a set, starting unzoomed.
 *
 * @param {{ width: number, height: number }} photo natural size
 * @param {number} index
 * @param {number} count
 */
const viewer = (photo = PORTRAIT, index = 1, count = 3) => {
  const gesture = createPhotoGesture()
  gesture.layout(VIEWPORT, photo, index, count)
  return gesture
}

/**
 * Two fingers spreading from `from` px apart to `to` px apart around a midpoint.
 *
 * @param {ReturnType<typeof createPhotoGesture>} gesture
 * @param {{ x: number, y: number }} mid
 * @param {number} from
 * @param {number} to
 */
const pinch = (gesture, mid, from, to) => {
  gesture.down([at(mid.x - from / 2, mid.y), at(mid.x + from / 2, mid.y)], 0)
  return gesture.move([at(mid.x - to / 2, mid.y), at(mid.x + to / 2, mid.y)], 100)
}

describe('swiping between photos', () => {
  it('follows the finger sideways and pages on past a fifth of the width', () => {
    const gesture = viewer()
    gesture.down([at(200, 400)], 0)
    assert.equal(gesture.move([at(196, 401)], 10).dragX, 0, 'a few pixels are still a tap')
    assert.equal(gesture.move([at(100, 400)], 400).dragX, -100)
    assert.equal(gesture.up([], 500).outcome, 'next')
    const back = viewer()
    back.down([at(100, 400)], 0)
    back.move([at(200, 400)], 400)
    assert.equal(back.up([], 500).outcome, 'previous')
  })

  it('springs back from a short, slow swipe', () => {
    const gesture = viewer()
    gesture.down([at(200, 400)], 0)
    gesture.move([at(150, 400)], 500)
    const { frame, outcome } = gesture.up([], 600)
    assert.equal(outcome, 'none')
    assert.equal(frame.dragX, 0)
  })

  it('pages on a quick flick, however short', () => {
    const gesture = viewer()
    gesture.down([at(200, 400)], 0)
    gesture.move([at(185, 400)], 10)
    gesture.move([at(170, 400)], 30)
    assert.equal(gesture.up([], 35).outcome, 'next')
  })

  it('resists past the first and the last photo, and stays on them', () => {
    const first = viewer(PORTRAIT, 0, 3)
    first.down([at(100, 400)], 0)
    assert.equal(first.move([at(220, 400)], 400).dragX, 40)
    assert.equal(first.up([], 500).outcome, 'none')
    const last = viewer(PORTRAIT, 2, 3)
    last.down([at(300, 400)], 0)
    last.move([at(180, 400)], 400)
    assert.equal(last.up([], 500).outcome, 'none')
  })
})

describe('swiping down to close the preview', () => {
  it('follows the finger down and closes past a sixth of the height', () => {
    const gesture = viewer()
    gesture.down([at(200, 300)], 0)
    assert.equal(gesture.move([at(205, 450)], 400).dragY, 150)
    assert.equal(gesture.up([], 500).outcome, 'dismiss')
  })

  it('springs back from a short, slow drag', () => {
    const gesture = viewer()
    gesture.down([at(200, 300)], 0)
    gesture.move([at(200, 360)], 500)
    const { frame, outcome } = gesture.up([], 600)
    assert.equal(outcome, 'none')
    assert.equal(frame.dragY, 0)
  })

  it('closes on a quick downward flick', () => {
    const gesture = viewer()
    gesture.down([at(200, 300)], 0)
    gesture.move([at(200, 320)], 10)
    gesture.move([at(200, 345)], 30)
    assert.equal(gesture.up([], 35).outcome, 'dismiss')
  })

  it('leaves upward drags alone', () => {
    const gesture = viewer()
    gesture.down([at(200, 400)], 0)
    const frame = gesture.move([at(200, 250)], 200)
    assert.deepEqual([frame.dragX, frame.dragY], [0, 0])
    assert.equal(gesture.up([], 300).outcome, 'none')
  })
})

describe('zooming a photo', () => {
  it('pinches around the midpoint of the two fingers', () => {
    const centered = pinch(viewer(), at(200, 400), 100, 200)
    assert.deepEqual([centered.scale, centered.x, centered.y], [2, 0, 0])
    const aside = pinch(viewer(), at(100, 400), 100, 200)
    assert.deepEqual([aside.scale, aside.x, aside.y], [2, 100, 0])
  })

  it('stays between the fitted size and four times it', () => {
    assert.equal(pinch(viewer(), at(200, 400), 100, 1000).scale, 4)
    const shrunk = pinch(viewer(), at(150, 300), 200, 50)
    assert.deepEqual([shrunk.scale, shrunk.x, shrunk.y], [1, 0, 0])
  })

  it('pans a zoomed photo with one finger, up to its edges, and never pages', () => {
    const gesture = viewer()
    pinch(gesture, at(200, 400), 100, 200)
    gesture.up([], 150)
    gesture.down([at(200, 400)], 200)
    const panned = gesture.move([at(500, 300)], 300)
    assert.deepEqual([panned.x, panned.y, panned.dragX], [200, -100, 0])
    assert.equal(gesture.up([], 400).outcome, 'none')
  })

  it('keeps a zoomed photo that still fits the height from sliding up or down', () => {
    const gesture = viewer(LANDSCAPE)
    pinch(gesture, at(200, 400), 100, 200)
    gesture.up([], 150)
    gesture.down([at(200, 400)], 200)
    assert.equal(gesture.move([at(200, 600)], 300).y, 0)
  })

  it('carries on as a pan, without a jump, when one finger of a pinch lifts', () => {
    const gesture = viewer()
    const zoomed = pinch(gesture, at(200, 400), 100, 200)
    assert.deepEqual(gesture.up([at(300, 400)], 150).frame, zoomed)
    assert.equal(gesture.move([at(310, 400)], 200).x, zoomed.x + 10)
  })

  it('zooms in at a double tap, and back out on the next one', () => {
    const gesture = viewer()
    const tap = (/** @type {number} */ t) => {
      gesture.down([at(100, 400)], t)
      return gesture.up([], t + 50)
    }
    assert.equal(tap(0).frame.scale, 1, 'a single tap leaves the photo as it is')
    const zoomed = tap(200).frame
    assert.deepEqual([zoomed.scale, zoomed.x, zoomed.y], [2.5, 150, 0])
    assert.equal(tap(1000).frame.scale, 2.5, 'taps far apart in time are single taps')
    const out = tap(1200).frame
    assert.deepEqual([out.scale, out.x, out.y], [1, 0, 0])
  })

  it('starts every newly shown photo unzoomed', () => {
    const gesture = viewer()
    pinch(gesture, at(200, 400), 100, 200)
    gesture.up([], 150)
    gesture.layout(VIEWPORT, PORTRAIT, 2, 3)
    assert.deepEqual(gesture.frame(), { scale: 1, x: 0, y: 0, dragX: 0, dragY: 0 })
  })
})

describe('tapping a photo', () => {
  it('names a single tap, a double tap, and no tap for a drag', () => {
    const gesture = viewer()
    gesture.down([at(200, 400)], 0)
    assert.equal(gesture.up([], 50).tap, 'single')
    gesture.down([at(210, 410)], 200)
    assert.equal(gesture.up([], 250).tap, 'double')
    assert.equal(gesture.frame().scale, 2.5, 'the double tap still zooms')
  })

  it('names no tap when the touch moved', () => {
    const gesture = viewer()
    gesture.down([at(200, 400)], 0)
    gesture.move([at(300, 400)], 100)
    assert.equal(gesture.up([], 300).tap, false)
  })
})
