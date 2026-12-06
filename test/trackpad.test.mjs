import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createTrackpad } from '../public/trackpad.js'

describe('the selection trackpad', () => {
  const pad = () => createTrackpad({ wordPx: 16, linePx: 24 })

  it('turns sideways travel into word steps, one per word width', () => {
    const trackpad = pad()
    trackpad.begin(100, 0)
    assert.deepEqual(trackpad.move(115, 0), { words: 0, lines: 0 })
    assert.deepEqual(trackpad.move(132, 0), { words: 2, lines: 0 })
    assert.deepEqual(trackpad.move(100, 0), { words: -2, lines: 0 })
  })

  it('turns up and down travel into line steps, so a pick can run down the chat', () => {
    const trackpad = pad()
    trackpad.begin(0, 0)
    assert.deepEqual(trackpad.move(0, 50), { words: 0, lines: 2 })
    assert.deepEqual(trackpad.move(0, -30), { words: 0, lines: -3 })
  })

  it('mixes both on a diagonal', () => {
    const trackpad = pad()
    trackpad.begin(0, 0)
    assert.deepEqual(trackpad.move(33, 25), { words: 2, lines: 1 })
  })

  it('keeps the remainder, so slow slides still step', () => {
    const trackpad = pad()
    trackpad.begin(0, 0)
    let words = 0
    for (let x = 1; x <= 48; x++) words += trackpad.move(x, 0).words
    assert.equal(words, 3)
  })

  it('does nothing between touches', () => {
    const trackpad = pad()
    assert.deepEqual(trackpad.move(200, 200), { words: 0, lines: 0 })
    trackpad.begin(0, 0)
    trackpad.end()
    assert.deepEqual(trackpad.move(200, 200), { words: 0, lines: 0 })
  })
})
