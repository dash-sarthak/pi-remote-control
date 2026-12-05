import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_PHOTOS,
  PHOTO_JPEG_QUALITY,
  PHOTO_LONGEST_EDGE,
  fitPhoto,
} from '../public/photo-size.js'

describe('the standard photo size', () => {
  it('is the smallest size GLM read every planted detail at, 1568 px on the longest edge', () => {
    assert.equal(PHOTO_LONGEST_EDGE, 1568)
  })

  it('keeps JPEG quality high enough that a 7 is not read as a Z', () => {
    assert.equal(PHOTO_JPEG_QUALITY, 0.9)
  })

  it('allows ten photos per message', () => {
    assert.equal(MAX_PHOTOS, 10)
  })

  it('shrinks a portrait camera photo to 1568 px tall, keeping its shape', () => {
    assert.deepEqual(fitPhoto(3000, 4000), { width: 1176, height: 1568 })
  })

  it('shrinks a landscape photo to 1568 px wide', () => {
    assert.deepEqual(fitPhoto(4000, 3000), { width: 1568, height: 1176 })
  })

  it('shrinks a phone screenshot by its height', () => {
    assert.deepEqual(fitPhoto(1080, 2400), { width: 706, height: 1568 })
  })

  it('never enlarges a photo that already fits', () => {
    assert.deepEqual(fitPhoto(800, 600), { width: 800, height: 600 })
    assert.deepEqual(fitPhoto(1568, 1568), { width: 1568, height: 1568 })
  })

  it('keeps a very thin panorama at least one pixel high', () => {
    assert.deepEqual(fitPhoto(20000, 4), { width: 1568, height: 1 })
  })
})
