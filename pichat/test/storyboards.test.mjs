import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { covering, labelsOf, storyboardsOf, tilesOf } from '../src/storyboards.mjs'

/** The storyboard spec YouTube's player answer carries for the test video (340.17 s), shortened signatures. */
const SPEC =
  'https://i.ytimg.com/sb/kQf7sUyjQ_o/storyboard3_L$L/$N.jpg?sqp=abc|48#27#100#10#10#0#default#rs$A0|80#45#70#10#10#5000#M$M#rs$A1|160#90#70#5#5#5000#M$M#rs$A2'

describe('youtube storyboards', () => {
  it('reads the levels out of the player’s spec, finest last, each with the addresses of its sheets', () => {
    const levels = storyboardsOf(SPEC, 340.17)
    assert.equal(levels.length, 3)
    assert.deepEqual(
      levels.map((level) => [
        level.level,
        level.width,
        level.height,
        level.frameCount,
        level.columns,
        level.rows,
      ]),
      [
        [0, 48, 27, 100, 10, 10],
        [1, 80, 45, 70, 10, 10],
        [2, 160, 90, 70, 5, 5],
      ],
    )
    assert.deepEqual(levels[0]?.sheets, [
      'https://i.ytimg.com/sb/kQf7sUyjQ_o/storyboard3_L0/default.jpg?sqp=abc&sigh=rs$A0',
    ])
    assert.deepEqual(levels[1]?.sheets, [
      'https://i.ytimg.com/sb/kQf7sUyjQ_o/storyboard3_L1/M0.jpg?sqp=abc&sigh=rs$A1',
    ])
    assert.deepEqual(levels[2]?.sheets, [
      'https://i.ytimg.com/sb/kQf7sUyjQ_o/storyboard3_L2/M0.jpg?sqp=abc&sigh=rs$A2',
      'https://i.ytimg.com/sb/kQf7sUyjQ_o/storyboard3_L2/M1.jpg?sqp=abc&sigh=rs$A2',
      'https://i.ytimg.com/sb/kQf7sUyjQ_o/storyboard3_L2/M2.jpg?sqp=abc&sigh=rs$A2',
    ])
  })

  it('spaces the frames evenly over the video, and falls back to the nominal interval without a length', () => {
    assert.equal(storyboardsOf(SPEC, 340.17)[2]?.intervalMs, 4860)
    assert.equal(storyboardsOf(SPEC, null)[2]?.intervalMs, 5000)
    assert.equal(storyboardsOf(SPEC, null)[0]?.intervalMs, 0)
  })

  it('gives nothing for a video without storyboards, or a malformed level', () => {
    assert.deepEqual(storyboardsOf(undefined, 100), [])
    assert.deepEqual(storyboardsOf('', 100), [])
    const broken = `${SPEC.split('|')[0]}|160#90#70#5#5#5000|M$M|rs$A2`
    assert.deepEqual(storyboardsOf(broken, 340.17), [])
  })

  it('places every tile of a sheet in time and in the grid', () => {
    const finest = storyboardsOf(SPEC, 340.17)[2]
    assert.deepEqual(tilesOf(finest, 1).slice(0, 2), [
      { index: 25, tMs: 25 * 4860, col: 0, row: 0 },
      { index: 26, tMs: 26 * 4860, col: 1, row: 0 },
    ])
    assert.equal(tilesOf(finest, 2).length, 20)
    assert.deepEqual(tilesOf(finest, 2).at(-1), { index: 69, tMs: 69 * 4860, col: 4, row: 3 })
    assert.deepEqual(tilesOf(finest, 5), [])
  })

  it('names the sheets that show a stretch of the video', () => {
    const finest = storyboardsOf(SPEC, 340.17)[2]
    assert.deepEqual(covering(finest, 0, 340_173), [0, 1, 2])
    assert.deepEqual(covering(finest, 0, 60_000), [0])
    assert.deepEqual(covering(finest, 60_000, 130_000), [0, 1])
    assert.deepEqual(covering(finest, 200_000, 260_000), [1, 2])
    assert.deepEqual(covering(finest, 400_000, 500_000), [])
  })

  it('labels each tile of a sheet with its time, at the tile’s corner', () => {
    const finest = storyboardsOf(SPEC, 340.17)[2]
    const labels = labelsOf(finest, 0)
    assert.equal(labels.length, 25)
    assert.deepEqual(labels.slice(0, 3), [
      { x: 4, y: 4, text: '0:00' },
      { x: 164, y: 4, text: '0:04' },
      { x: 324, y: 4, text: '0:09' },
    ])
    assert.deepEqual(labels[5], { x: 4, y: 94, text: '0:24' })
    assert.deepEqual(labelsOf(finest, 2).at(-1), { x: 644, y: 274, text: '5:35' })
  })
})
