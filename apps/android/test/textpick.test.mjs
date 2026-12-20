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
} from '../assets/textpick.js'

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
    const word = { from: at('typecheck'), to: at('typecheck') + 9 }
    assert.deepEqual(pick, { ...word, moving: 'end', anchor: word })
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
  const start = /** @type {import('../assets/textpick.js').Pick} */ (wordAt(text, at('res')))

  it('moves the end a word per step and reports a word boundary', () => {
    const { pick, crossed } = moveBy(text, start, 2)
    assert.equal(pickedText(text, pick), 'res parameter lost')
    assert.equal(crossed, 'word')
  })

  it('reports a sentence when the end passes a full stop into the next sentence', () => {
    const fails = /** @type {import('../assets/textpick.js').Pick} */ (wordAt(text, at('fails')))
    const { pick, crossed } = moveBy(text, fails, 1)
    assert.equal(pickedText(text, pick), 'fails. The')
    assert.equal(crossed, 'sentence')
  })

  it('reports a paragraph when the end crosses a line break, the strongest boundary passed', () => {
    const { pick, crossed } = moveBy(text, start, 4)
    assert.equal(pickedText(text, pick), 'res parameter lost it.\nAdd')
    assert.equal(crossed, 'paragraph')
  })

  it('grows upward past the first word: the first word stays picked as the anchor', () => {
    const { pick, crossed } = moveBy(text, start, -3)
    assert.equal(pickedText(text, pick), 'typecheck fails. The res')
    assert.equal(pick.moving, 'start')
    assert.deepEqual(pick.anchor, start.anchor)
    assert.equal(crossed, 'sentence')
  })

  it('turns back down over the anchor: the end grows again below it', () => {
    const up = moveBy(text, start, -1).pick
    assert.equal(pickedText(text, up), 'The res')
    assert.equal(pickedText(text, moveBy(text, up, 1).pick), 'res')
    assert.equal(pickedText(text, moveBy(text, up, 3).pick), 'res parameter lost')
  })

  it('shrinks a grown pick back to the anchor before passing it', () => {
    const grown = moveBy(text, start, 2).pick
    assert.equal(pickedText(text, moveBy(text, grown, -2).pick), 'res')
    assert.equal(pickedText(text, moveBy(text, grown, -3).pick), 'The res')
  })

  it('stops at the last word', () => {
    const { pick } = moveBy(text, start, 99)
    assert.equal(pick.to, text.length - 1)
  })

  it('moves the start instead once the ends are swapped', () => {
    const { pick, crossed } = moveBy(text, swapEnds(text, start), -2)
    assert.equal(pickedText(text, pick), 'fails. The res')
    assert.equal(crossed, 'sentence')
    assert.equal(pick.moving, 'start')
  })
})

describe('picking text: tapping a word', () => {
  const res = /** @type {import('../assets/textpick.js').Pick} */ (wordAt(text, at('res')))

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

  it('keeps the anchor when the tapped word is above it', () => {
    const grown = moveBy(text, res, 2).pick
    const pick = jumpTo(text, grown, at('fails'))
    assert.equal(pickedText(text, pick), 'fails. The res')
  })

  it('moves the start when the start is moving', () => {
    const pick = jumpTo(text, swapEnds(text, moveBy(text, res, 2).pick), at('lost'))
    assert.equal(pickedText(text, pick), 'lost')
  })
})

describe('picking text: swapping ends', () => {
  const res = /** @type {import('../assets/textpick.js').Pick} */ (wordAt(text, at('res')))

  it('anchors the word at the far end, so the first word moves', () => {
    const grown = moveBy(text, res, 2).pick
    const swapped = swapEnds(text, grown)
    assert.deepEqual(swapped.anchor, { from: at('lost'), to: at('lost') + 4 })
    assert.equal(pickedText(text, moveBy(text, swapped, 1).pick), 'parameter lost')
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
  const res = /** @type {import('../assets/textpick.js').Pick} */ (wordAt(text, at('res')))

  it('moves the end a character at a time, for precision', () => {
    const { pick, crossed } = moveBy(text, res, 3, 'char')
    assert.equal(pickedText(text, pick), 'res pa')
    assert.equal(crossed, 'word', 'the step past the space passes a word boundary')
    assert.equal(moveBy(text, pick, 1, 'char').crossed, 'char')
  })

  it('moves the start a character at a time too', () => {
    const { pick } = moveBy(text, swapEnds(text, res), -2, 'char')
    assert.equal(pickedText(text, pick), 'e res')
  })

  it('narrows into the anchor by character, then grows upward past it', () => {
    assert.equal(pickedText(text, moveBy(text, res, -2, 'char').pick), 'r')
    assert.equal(pickedText(text, moveBy(text, res, -3, 'char').pick), ' res')
  })

  it('moves the end a sentence at a time, to where each sentence ends', () => {
    const fails = /** @type {import('../assets/textpick.js').Pick} */ (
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
