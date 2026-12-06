import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ARTBOARDS, SCREENS, cycle } from '../public/lab.js'
import { RENDERERS } from '../public/lab-boards.js'

describe('the design lab artboards', () => {
  it('offers the three metro-lineage candidates: pivot, panorama and ten-foot', () => {
    assert.deepEqual(
      ARTBOARDS.map((board) => board.id),
      ['pivot', 'panorama', 'tenfoot'],
    )
  })

  it('gives every artboard a name, a tagline and an accent color', () => {
    for (const board of ARTBOARDS) {
      assert.ok(board.name.length > 0, `${board.id} needs a name`)
      assert.ok(board.tagline.length > 0, `${board.id} needs a tagline`)
      assert.match(board.accent, /^#[0-9a-f]{6}$/i, `${board.id} needs a hex accent`)
    }
  })

  it('walks every screen in order: home first, then the chats list, then the conversation', () => {
    assert.deepEqual(SCREENS, ['home', 'chats', 'chat'])
  })

  it('renders every screen of every artboard to an element', () => {
    for (const board of ARTBOARDS) {
      const screens = RENDERERS[board.id]
      assert.ok(screens, `${board.id} needs renderers`)
      for (const screen of SCREENS) {
        assert.equal(typeof screens[screen], 'function', `${board.id}/${screen} needs a renderer`)
      }
    }
  })
})

describe('cycling through artboards', () => {
  it('wraps forward past the last artboard to the first', () => {
    assert.equal(cycle(ARTBOARDS.length - 1, 1, ARTBOARDS.length), 0)
  })

  it('wraps backward before the first artboard to the last', () => {
    assert.equal(cycle(0, -1, ARTBOARDS.length), ARTBOARDS.length - 1)
  })

  it('moves one step for any other delta', () => {
    assert.equal(cycle(0, 1, ARTBOARDS.length), 1)
    assert.equal(cycle(2, -1, ARTBOARDS.length), 1)
  })
})
