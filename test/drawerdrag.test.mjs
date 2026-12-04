import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createDrawerDrag } from '../public/drawerdrag.js'

/**
 * Runs one touch through the drag and reports what each move returned.
 *
 * @param {ReturnType<typeof createDrawerDrag>} drag
 * @param {'closed' | 'open' | null} from
 * @param {[number, number, number][]} points x, y, t of the touch, its start first
 * @returns {(number | null)[]}
 */
const touch = (drag, from, points) => {
  const [first, ...rest] = points
  if (first === undefined) return []
  const [x, y, t] = first
  drag.begin(x, y, t, from)
  return rest.map(([px, py, pt]) => drag.move(px, py, pt))
}

const WIDTH = 300

describe('the drawer drag', () => {
  it('follows a rightward drag from anywhere on the screen while the drawer is closed', () => {
    const drag = createDrawerDrag()
    const travel = touch(drag, 'closed', [
      [200, 500, 0],
      [212, 503, 16],
      [260, 506, 32],
    ])
    assert.deepEqual(travel, [12, 60])
  })

  it('leaves the touch alone until it moves past the slop', () => {
    const drag = createDrawerDrag()
    assert.deepEqual(
      touch(drag, 'closed', [
        [200, 500, 0],
        [204, 501, 16],
        [207, 502, 32],
      ]),
      [null, null],
    )
  })

  it('leaves a touch that starts vertically to scrolling for the rest of the touch', () => {
    const drag = createDrawerDrag()
    const travel = touch(drag, 'closed', [
      [200, 500, 0],
      [203, 520, 16],
      [260, 525, 32],
    ])
    assert.deepEqual(travel, [null, null])
    assert.equal(drag.end(WIDTH), 'none')
  })

  it('claims a sideways drag that starts with some vertical drift', () => {
    const drag = createDrawerDrag()
    assert.deepEqual(
      touch(drag, 'closed', [
        [200, 500, 0],
        [214, 509, 16],
      ]),
      [14],
    )
  })

  it('never drags a closed drawer leftward', () => {
    const drag = createDrawerDrag()
    const travel = touch(drag, 'closed', [
      [200, 500, 0],
      [180, 500, 16],
      [260, 500, 32],
    ])
    assert.deepEqual(travel, [null, null])
  })

  it('drags an open drawer shut with a leftward drag, and ignores a rightward one', () => {
    const shut = createDrawerDrag()
    assert.deepEqual(
      touch(shut, 'open', [
        [250, 500, 0],
        [230, 502, 16],
        [150, 504, 32],
      ]),
      [20, 100],
    )
    const right = createDrawerDrag()
    assert.deepEqual(
      touch(right, 'open', [
        [250, 500, 0],
        [270, 500, 16],
      ]),
      [null],
    )
  })

  it('stops at zero when the finger comes back past where it started', () => {
    const drag = createDrawerDrag()
    const travel = touch(drag, 'closed', [
      [200, 500, 0],
      [230, 500, 16],
      [170, 500, 300],
    ])
    assert.deepEqual(travel, [30, 0])
  })

  it('never drags a touch it was told may not drag', () => {
    const drag = createDrawerDrag()
    assert.deepEqual(
      touch(drag, null, [
        [200, 500, 0],
        [280, 500, 16],
      ]),
      [null],
    )
    assert.equal(drag.end(WIDTH), 'none')
  })

  it('opens a drawer released past half its width, and closes one released short of it', () => {
    const far = createDrawerDrag()
    touch(far, 'closed', [
      [100, 500, 0],
      [180, 500, 200],
      [260, 500, 400],
    ])
    assert.equal(far.end(WIDTH), 'open')

    const short = createDrawerDrag()
    touch(short, 'closed', [
      [100, 500, 0],
      [140, 500, 200],
      [200, 500, 400],
    ])
    assert.equal(short.end(WIDTH), 'close')
  })

  it('opens on a quick rightward flick however short, and closes on a flick back however far', () => {
    const flick = createDrawerDrag()
    touch(flick, 'closed', [
      [100, 500, 0],
      [115, 500, 16],
      [140, 500, 32],
    ])
    assert.equal(flick.end(WIDTH), 'open')

    const back = createDrawerDrag()
    touch(back, 'closed', [
      [100, 500, 0],
      [300, 500, 300],
      [270, 500, 316],
    ])
    assert.equal(back.end(WIDTH), 'close')
  })

  it('reads a flick from the whole last moment of travel, not one jittery event', () => {
    const drag = createDrawerDrag()
    touch(drag, 'closed', [
      [100, 500, 0],
      [140, 500, 40],
      [175, 500, 80],
      [180, 500, 95],
    ])
    assert.equal(drag.end(WIDTH, 95), 'open')
  })

  it('settles by distance, not by an old flick, when the finger stops before lifting', () => {
    const drag = createDrawerDrag()
    touch(drag, 'closed', [
      [100, 500, 0],
      [160, 500, 16],
      [210, 500, 32],
    ])
    assert.equal(drag.end(WIDTH, 600), 'close')
  })

  it('closes an open drawer dragged past half or flicked shut, and keeps it open otherwise', () => {
    const far = createDrawerDrag()
    touch(far, 'open', [
      [250, 500, 0],
      [150, 500, 200],
      [80, 500, 400],
    ])
    assert.equal(far.end(WIDTH), 'close')

    const flick = createDrawerDrag()
    touch(flick, 'open', [
      [250, 500, 0],
      [235, 500, 16],
      [210, 500, 32],
    ])
    assert.equal(flick.end(WIDTH), 'close')

    const short = createDrawerDrag()
    touch(short, 'open', [
      [250, 500, 0],
      [220, 500, 200],
      [200, 500, 400],
    ])
    assert.equal(short.end(WIDTH), 'open')
  })

  it('forgets the touch once it ends', () => {
    const drag = createDrawerDrag()
    touch(drag, 'closed', [
      [100, 500, 0],
      [260, 500, 300],
    ])
    drag.end(WIDTH)
    assert.equal(drag.move(300, 500, 400), null)
    assert.equal(drag.end(WIDTH), 'none')
  })
})
