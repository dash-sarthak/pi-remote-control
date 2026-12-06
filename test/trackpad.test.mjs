import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createTrackpad } from '../public/trackpad.js'

describe('the selection trackpad', () => {
  it('turns a slide into whole word steps, one per step width', () => {
    const pad = createTrackpad({ stepPx: 16 })
    pad.begin(100)
    assert.equal(pad.move(115), 0)
    assert.equal(pad.move(132), 2)
    assert.equal(pad.move(100), -2)
  })

  it('keeps the remainder, so slow slides still step', () => {
    const pad = createTrackpad({ stepPx: 16 })
    pad.begin(0)
    let steps = 0
    for (let x = 1; x <= 48; x++) steps += pad.move(x)
    assert.equal(steps, 3)
  })

  it('does nothing between touches', () => {
    const pad = createTrackpad({ stepPx: 16 })
    assert.equal(pad.move(200), 0)
    pad.begin(0)
    pad.end()
    assert.equal(pad.move(200), 0)
  })
})
