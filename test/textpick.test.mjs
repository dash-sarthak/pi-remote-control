import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { grow, jumpTo, moveBy, pickedText, swapEnds, wordAt } from '../public/textpick.js'

const text = 'The typecheck fails. The res parameter lost it.\nAdd the param back.'
/** @param {string} word @param {number} [nth] */
const at = (word, nth = 0) => {
  let index = -1
  for (let i = 0; i <= nth; i++) index = text.indexOf(word, index + 1)
  return index
}

describe('picking text: the word under the finger', () => {
  it('picks the whole word around an offset, moving its end', () => {
    const pick = wordAt(text, at('typecheck') + 3)
    assert.deepEqual(pick, { from: at('typecheck'), to: at('typecheck') + 9, moving: 'end' })
  })

  it('takes the next word when the offset falls between words', () => {
    assert.equal(pickedText(text, /** @type {any} */ (wordAt(text, at(' fails')))), 'fails')
  })

  it('takes the last word when nothing follows', () => {
    assert.equal(pickedText(text, /** @type {any} */ (wordAt(text, text.length))), 'back')
  })

  it('has nothing to pick in text without words', () => {
    assert.equal(wordAt('  .. \n', 2), null)
  })
})

describe('picking text: sliding an end', () => {
  const start = /** @type {import('../public/textpick.js').Pick} */ (wordAt(text, at('res')))

  it('moves the end a word per step and reports a word boundary', () => {
    const { pick, crossed } = moveBy(text, start, 2)
    assert.equal(pickedText(text, pick), 'res parameter lost')
    assert.equal(crossed, 'word')
  })

  it('reports a sentence when the end passes a full stop into the next sentence', () => {
    const fails = /** @type {import('../public/textpick.js').Pick} */ (wordAt(text, at('fails')))
    const { pick, crossed } = moveBy(text, fails, 1)
    assert.equal(pickedText(text, pick), 'fails. The')
    assert.equal(crossed, 'sentence')
  })

  it('reports a paragraph when the end crosses a line break, the strongest boundary passed', () => {
    const { pick, crossed } = moveBy(text, start, 4)
    assert.equal(pickedText(text, pick), 'res parameter lost it.\nAdd')
    assert.equal(crossed, 'paragraph')
  })

  it('moves the end back but never past the start: one word stays picked', () => {
    const { pick, crossed } = moveBy(text, start, -3)
    assert.equal(pickedText(text, pick), 'res')
    assert.equal(crossed, null)
  })

  it('stops at the last word', () => {
    const { pick } = moveBy(text, start, 99)
    assert.equal(pick.to, text.length - 1)
  })

  it('moves the start instead once the ends are swapped', () => {
    const { pick, crossed } = moveBy(text, swapEnds(start), -2)
    assert.equal(pickedText(text, pick), 'fails. The res')
    assert.equal(crossed, 'sentence')
    assert.equal(pick.moving, 'start')
  })
})

describe('picking text: growing to a unit', () => {
  const lost = /** @type {import('../public/textpick.js').Pick} */ (wordAt(text, at('lost')))

  it('grows to the sentence, without its trailing space', () => {
    assert.equal(pickedText(text, grow(text, lost, 'sentence')), 'The res parameter lost it.')
  })

  it('grows to a sentence without crossing a line break: a heading is its own sentence', () => {
    const notes = 'What changed\nNew pure shortPath in state.js.'
    const pick = /** @type {import('../public/textpick.js').Pick} */ (
      wordAt(notes, notes.indexOf('pure'))
    )
    assert.equal(
      pickedText(notes, grow(notes, pick, 'sentence')),
      'New pure shortPath in state.js.',
    )
    const head = /** @type {import('../public/textpick.js').Pick} */ (wordAt(notes, 0))
    assert.equal(pickedText(notes, grow(notes, head, 'sentence')), 'What changed')
  })

  it('grows to the paragraph (the line)', () => {
    assert.equal(
      pickedText(text, grow(text, lost, 'paragraph')),
      'The typecheck fails. The res parameter lost it.',
    )
  })

  it('grows to everything', () => {
    assert.equal(pickedText(text, grow(text, lost, 'all')), text)
  })

  it('snaps a pick back to whole words', () => {
    const ragged = { from: at('res') + 1, to: at('lost') + 2, moving: /** @type {const} */ ('end') }
    assert.equal(pickedText(text, grow(text, ragged, 'word')), 'res parameter lost')
  })
})

describe('picking text: tapping a word', () => {
  const res = /** @type {import('../public/textpick.js').Pick} */ (wordAt(text, at('res')))

  it('moves the end to the tapped word', () => {
    assert.equal(
      pickedText(text, jumpTo(text, res, at('param', 1))),
      'res parameter lost it.\nAdd the param',
    )
  })

  it('reaches back past the start: the start becomes the moving end', () => {
    const pick = jumpTo(text, res, at('typecheck'))
    assert.equal(pickedText(text, pick), 'typecheck fails. The res')
    assert.equal(pick.moving, 'start')
  })

  it('moves the start when the start is moving', () => {
    const pick = jumpTo(text, swapEnds(moveBy(text, res, 2).pick), at('lost'))
    assert.equal(pickedText(text, pick), 'lost')
  })
})
