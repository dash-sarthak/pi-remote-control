import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { flatten } from '../public/textmap.js'

describe('flattening the chat for picking', () => {
  const p1 = {}
  const p2 = {}
  const row = {}

  it('joins text in one block as it is, and blocks with a line break', () => {
    const flat = flatten([
      { text: 'The ', block: p1, cell: null },
      { text: 'res', block: p1, cell: null },
      { text: ' lost it.', block: p1, cell: null },
      { text: 'Add it back.', block: p2, cell: null },
    ])
    assert.equal(flat.text, 'The res lost it.\nAdd it back.')
    assert.deepEqual(flat.starts, [0, 4, 7, 17])
  })

  it('joins table cells of one row with a tab', () => {
    const a = {}
    const b = {}
    const flat = flatten([
      { text: 'format', block: row, cell: a },
      { text: 'ok', block: row, cell: b },
    ])
    assert.equal(flat.text, 'format\tok')
  })

  it('skips empty text without adding breaks', () => {
    const flat = flatten([
      { text: 'one', block: p1, cell: null },
      { text: '', block: p2, cell: null },
      { text: 'two', block: p1, cell: null },
    ])
    assert.equal(flat.text, 'onetwo')
  })
})
