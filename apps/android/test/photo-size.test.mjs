import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_PHOTOS,
  PHOTO_JPEG_QUALITY,
  PHOTO_LONGEST_EDGE,
  fitPhoto,
} from '../assets/photo-size.js'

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

describe('encoding a shrunk photo for the wire', () => {
  it('matches standard base64 for every byte value and length', async () => {
    const { toBase64 } = await import('../assets/photo-shrink.js')
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    for (const length of [0, 1, 2, 3, 255, 256]) {
      const bytes = all.subarray(0, length)
      assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'))
    }
  })

  it('handles a photo-sized buffer in chunks without overflowing the stack', async () => {
    const { toBase64 } = await import('../assets/photo-shrink.js')
    const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 31) & 255)
    assert.equal(toBase64(big), Buffer.from(big).toString('base64'))
  })
})
