import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  asQuote,
  boundaryOf,
  jumpTo,
  moveBy,
  pickedText,
  swapEnds,
  wordAt,
} from '../public/textpick.js'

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

describe('picking text: what an end passed', () => {
  it('names the strongest boundary between two offsets, either way round', () => {
    assert.equal(boundaryOf(text, at('res'), at('lost')), 'word')
    assert.equal(boundaryOf(text, at('lost'), at('fails')), 'sentence')
    assert.equal(boundaryOf(text, at('Add'), at('lost')), 'paragraph')
  })
})

describe('picking text: asking pi about it', () => {
  it('quotes the pick for the composer, every line marked, the cursor after a blank line', () => {
    assert.equal(asQuote('lost its JSDoc\nadd it back'), '> lost its JSDoc\n> add it back\n\n')
  })
})

describe('picking text: steps of any size', () => {
  const res = /** @type {import('../public/textpick.js').Pick} */ (wordAt(text, at('res')))

  it('moves the end a character at a time, for precision', () => {
    const { pick, crossed } = moveBy(text, res, 3, 'char')
    assert.equal(pickedText(text, pick), 'res pa')
    assert.equal(crossed, 'word', 'the step past the space passes a word boundary')
    assert.equal(moveBy(text, pick, 1, 'char').crossed, 'char')
  })

  it('moves the start a character at a time too', () => {
    const { pick } = moveBy(text, swapEnds(res), -2, 'char')
    assert.equal(pickedText(text, pick), 'e res')
  })

  it('keeps one character picked at least', () => {
    assert.equal(pickedText(text, moveBy(text, res, -9, 'char').pick), 'r')
  })

  it('moves the end a sentence at a time, to where each sentence ends', () => {
    const fails = /** @type {import('../public/textpick.js').Pick} */ (
      wordAt(text, at('typecheck'))
    )
    const { pick, crossed } = moveBy(text, fails, 1, 'sentence')
    assert.equal(pickedText(text, pick), 'typecheck fails.')
    assert.equal(crossed, 'word')
    const next = moveBy(text, pick, 1, 'sentence')
    assert.equal(pickedText(text, next.pick), 'typecheck fails. The res parameter lost it.')
    assert.equal(next.crossed, 'sentence')
  })

  it('moves the end a paragraph at a time', () => {
    const { pick, crossed } = moveBy(text, res, 1, 'paragraph')
    assert.equal(pickedText(text, pick), 'res parameter lost it.')
    assert.equal(moveBy(text, pick, 1, 'paragraph').crossed, 'paragraph')
    assert.equal(crossed, 'word')
  })

  it('names a step inside a word as a character', () => {
    assert.equal(boundaryOf(text, at('res'), at('res') + 2), 'char')
  })
})
