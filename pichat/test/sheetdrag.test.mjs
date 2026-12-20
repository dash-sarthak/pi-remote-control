import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createSheetDrag } from '../public/sheetdrag.js'

/** A panel 600px tall: 30% of it is 180px. */
const HEIGHT = 600

describe('dragging a sheet down to dismiss it', () => {
  it('follows the finger once a downward drag starts', () => {
    const drag = createSheetDrag()
    drag.begin(100, 100, 0, true)
    assert.equal(drag.move(101, 104, 10), null, 'a few pixels are still a tap')
    assert.equal(drag.move(102, 150, 50), 50)
    assert.equal(drag.move(102, 220, 100), 120)
  })

  it('never lifts the sheet above where it rests', () => {
    const drag = createSheetDrag()
    drag.begin(0, 100, 0, true)
    drag.move(0, 140, 40)
    assert.equal(drag.move(0, 60, 80), 0)
  })

  it('leaves upward and sideways moves to scrolling', () => {
    const up = createSheetDrag()
    up.begin(0, 100, 0, true)
    assert.equal(up.move(0, 80, 20), null)
    assert.equal(up.move(0, 200, 60), null, 'a gesture that began as a scroll stays one')
    const sideways = createSheetDrag()
    sideways.begin(0, 100, 0, true)
    assert.equal(sideways.move(40, 112, 20), null)
  })

  it('never drags when the content under the finger is scrolled down', () => {
    const drag = createSheetDrag()
    drag.begin(0, 100, 0, false)
    assert.equal(drag.move(0, 300, 100), null)
    assert.equal(drag.end(HEIGHT), 'none')
  })

  it('dismisses when dragged past 30% of the sheet', () => {
    const drag = createSheetDrag()
    drag.begin(0, 100, 0, true)
    drag.move(0, 200, 300)
    drag.move(0, 300, 600)
    assert.equal(drag.end(HEIGHT), 'dismiss')
  })

  it('dismisses on a quick flick even when the drag was short', () => {
    const drag = createSheetDrag()
    drag.begin(0, 100, 0, true)
    drag.move(0, 120, 100)
    drag.move(0, 140, 110)
    assert.equal(drag.end(HEIGHT), 'dismiss')
  })

  it('springs back after a short, slow drag', () => {
    const drag = createSheetDrag()
    drag.begin(0, 100, 0, true)
    drag.move(0, 130, 200)
    drag.move(0, 150, 400)
    assert.equal(drag.end(HEIGHT), 'restore')
  })

  it('reports nothing for a tap, and starts clean on the next touch', () => {
    const drag = createSheetDrag()
    drag.begin(0, 100, 0, true)
    assert.equal(drag.end(HEIGHT), 'none')
    drag.begin(0, 100, 0, true)
    assert.equal(drag.move(0, 160, 60), 60)
  })
})
