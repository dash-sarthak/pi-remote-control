import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  PIVOTS,
  PIVOT_BASE_GAP,
  chatArtifacts,
  chatMedia,
  createPivotDrag,
  headerSteps,
  pivotAfter,
  pivotGap,
  swipeWays,
} from '../public/pivots.js'

/** @param {string} data */
const photo = (data) => ({ data, mimeType: 'image/png' })

/**
 * @param {string} id
 * @param {string} name
 * @param {Record<string, unknown>} args
 * @param {Partial<import('../public/conversation.js').ToolBlock>} [rest]
 * @returns {import('../public/conversation.js').ToolBlock}
 */
const tool = (id, name, args, rest = {}) => ({
  type: 'tool',
  id,
  name,
  args,
  status: 'done',
  output: '',
  durationMs: 10,
  ...rest,
})

/**
 * @param {import('../public/conversation.js').Block[]} blocks
 * @returns {import('../public/conversation.js').AssistantTurn}
 */
const reply = (blocks) => ({ role: 'assistant', blocks, error: null })

describe('the chat pivots', () => {
  it('runs chat, media, artifacts, usage — chat first', () => {
    assert.deepEqual(PIVOTS, ['chat', 'media', 'artifacts', 'usage'])
  })

  it('steps to the neighbouring pivot, and nowhere past either end', () => {
    assert.equal(pivotAfter('chat', 'next'), 'media')
    assert.equal(pivotAfter('artifacts', 'back'), 'media')
    assert.equal(pivotAfter('usage', 'next'), null)
    assert.equal(pivotAfter('chat', 'back'), null)
  })

  it('leaves the rightward swipe on chat to the drawer, which sits to its left', () => {
    assert.deepEqual(swipeWays('chat'), { back: false, next: true })
    assert.deepEqual(swipeWays('media'), { back: true, next: true })
    assert.deepEqual(swipeWays('usage'), { back: true, next: false })
  })
})

describe('the pivot headers', () => {
  it('slide forward to a later name, wrapping round past the end, as the row shows them', () => {
    assert.equal(headerSteps('chat', 'media', 'next'), 1)
    assert.equal(headerSteps('media', 'chat', 'next'), 3)
    assert.equal(headerSteps('usage', 'chat', 'next'), 1)
  })

  it('slide back to an earlier name', () => {
    assert.equal(headerSteps('media', 'chat', 'back'), -1)
    assert.equal(headerSteps('usage', 'chat', 'back'), -3)
  })

  it('stay put on the same pivot', () => {
    assert.equal(headerSteps('media', 'media', 'next'), 0)
    assert.equal(headerSteps('media', 'media', 'back'), 0)
  })
})

describe('the pivot row gap', () => {
  it('spreads the four names across the row exactly, so no fifth name peeks in at rest', () => {
    assert.equal(pivotGap(403, [57, 78, 108, 72]), (403 - 315) / 3)
  })

  it('never squeezes below the base gap; a row too narrow for the names clips as before', () => {
    assert.equal(pivotGap(360, [57, 78, 108, 72]), PIVOT_BASE_GAP)
  })
})

describe('the media pivot', () => {
  it('gathers sent photos, tool images and documents, newest first', () => {
    const doc = (/** @type {string} */ name) => ({ name, kind: 'pdf', size: '1 KB' })
    const media = chatMedia([
      { role: 'user', text: 'a', images: [photo('1'), photo('2')], documents: [doc('old.pdf')] },
      reply([tool('t1', 'screenshot', {}, { images: [photo('3')] })]),
      { role: 'user', text: 'b', images: [photo('4')], documents: [doc('new.pdf')] },
    ])
    assert.deepEqual(
      media.photos.map((each) => each.data),
      ['4', '3', '2', '1'],
    )
    assert.deepEqual(
      media.documents.map((each) => each.name),
      ['new.pdf', 'old.pdf'],
    )
  })

  it('is empty for a chat that shared nothing', () => {
    assert.deepEqual(chatMedia([{ role: 'user', text: 'hi' }]), { photos: [], documents: [] })
  })
})

describe('the artifacts pivot', () => {
  const diff = (/** @type {string} */ body) => body

  it('lists each file pi wrote or edited once, most recently touched first', () => {
    const artifacts = chatArtifacts([
      reply([
        tool('t1', 'edit', { path: 'src/a.mjs' }, { diff: diff('+ 1 one\n+ 2 two') }),
        tool('t2', 'write', { path: 'notes.md', content: 'x' }),
        tool('t3', 'read', { path: 'src/b.mjs' }),
      ]),
      reply([tool('t4', 'edit', { path: 'src/a.mjs' }, { diff: diff('- 3 old\n+ 3 new') })]),
    ])
    assert.deepEqual(
      artifacts.map(({ path, edits, added, removed }) => ({ path, edits, added, removed })),
      [
        { path: 'src/a.mjs', edits: 2, added: 3, removed: 1 },
        { path: 'notes.md', edits: 1, added: 0, removed: 0 },
      ],
    )
  })

  it("keeps each edit's diff lines, oldest first, for the file's detail", () => {
    const [artifact] = chatArtifacts([
      reply([
        tool('t1', 'edit', { path: 'a' }, { diff: '+ 1 one' }),
        tool('t2', 'edit', { path: 'a' }, { diff: '- 1 one' }),
      ]),
    ])
    assert.deepEqual(
      artifact?.diffs.map((lines) => lines.map((line) => line.kind)),
      [['add'], ['remove']],
    )
  })

  it('leaves out failed and unfinished edits', () => {
    assert.deepEqual(
      chatArtifacts([
        reply([
          tool('t1', 'edit', { path: 'a' }, { status: 'error' }),
          tool('t2', 'edit', { path: 'b' }, { status: 'running' }),
        ]),
      ]),
      [],
    )
  })
})

describe('the pivot swipe', () => {
  /**
   * @param {{ back: boolean, next: boolean }} ways
   * @param {[number, number, number][]} points x, y, t, the start first
   * @returns {{ moves: (number | null)[], drag: ReturnType<typeof createPivotDrag> }}
   */
  const touch = (ways, points) => {
    const drag = createPivotDrag()
    const [first, ...rest] = points
    if (first !== undefined) drag.begin(first[0], first[1], first[2], ways)
    return { moves: rest.map(([x, y, t]) => drag.move(x, y, t)), drag }
  }
  const both = { back: true, next: true }

  it('claims a sideways touch past the slop and follows the finger either way', () => {
    const { moves } = touch(both, [
      [200, 300, 0],
      [196, 300, 10],
      [150, 302, 50],
    ])
    assert.deepEqual(moves, [null, -50])
    assert.deepEqual(
      touch(both, [
        [200, 300, 0],
        [260, 300, 50],
      ]).moves,
      [60],
    )
  })

  it('lets a mostly vertical touch scroll', () => {
    const { moves, drag } = touch(both, [
      [200, 300, 0],
      [190, 340, 30],
      [100, 340, 60],
    ])
    assert.deepEqual(moves, [null, null])
    assert.equal(drag.end(400), 'none')
  })

  it('never claims a way the pivot does not go', () => {
    assert.deepEqual(
      touch({ back: false, next: true }, [
        [200, 300, 0],
        [260, 300, 50],
      ]).moves,
      [null],
    )
  })

  it('holds at the edge when the finger turns back past where it started', () => {
    const { moves } = touch({ back: false, next: true }, [
      [200, 300, 0],
      [150, 300, 50],
      [240, 300, 100],
    ])
    assert.deepEqual(moves, [-50, 0])
  })

  it('turns the page past half the width, or on a quick flick', () => {
    assert.equal(
      touch(both, [
        [300, 300, 0],
        [90, 300, 400],
        [90, 300, 600],
      ]).drag.end(400),
      'next',
    )
    assert.equal(
      touch(both, [
        [100, 300, 0],
        [160, 300, 60],
      ]).drag.end(400),
      'back',
    )
    assert.equal(
      touch(both, [
        [300, 300, 0],
        [250, 300, 400],
        [250, 300, 600],
      ]).drag.end(400),
      'none',
    )
  })
})
