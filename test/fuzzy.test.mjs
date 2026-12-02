import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { highlightRanges, normalize, termScore, terms } from '../public/fuzzy.js'

describe('fuzzy matching', () => {
  it('normalizes case and accents', () => {
    assert.equal(normalize('Crème BRÛLÉE'), 'creme brulee')
  })

  it('splits a query into normalized word terms', () => {
    assert.deepEqual(terms('  Fix the LOGIN-bug! '), ['fix', 'the', 'login', 'bug'])
  })

  it('ranks exact over prefix over infix over typo', () => {
    const exact = termScore('build', 'build')
    const prefix = termScore('buil', 'building')
    const infix = termScore('script', 'typescript')
    const typo = termScore('biuld', 'build')
    assert.ok(exact > prefix && prefix > infix && infix >= typo && typo > 0)
  })

  it('treats a swap of two neighbouring letters as one typo', () => {
    assert.ok(termScore('pichta', 'pichat') > 0)
  })

  it('lets three-letter terms swap neighbouring letters, but nothing looser', () => {
    assert.ok(termScore('teh', 'the') > 0)
    assert.ok(termScore('wbe', 'web') > 0)
    assert.equal(termScore('she', 'the'), 0, 'a substitution is too loose for three letters')
    assert.equal(termScore('th', 'ht'), 0, 'two-letter terms stay exact or prefix')
  })

  it('tolerates one typo from four letters and two from eight', () => {
    assert.ok(termScore('logn', 'login') > 0)
    assert.ok(termScore('lgn', 'login') === 0)
    assert.ok(termScore('delimtaton', 'delimitation') > 0)
    assert.ok(termScore('dlimtaton', 'delimitation') === 0)
  })

  it('matches a typo in the typed part of a longer word', () => {
    assert.ok(termScore('delimt', 'delimitation') > 0)
  })

  it('does not match unrelated words', () => {
    assert.equal(termScore('build', 'toilet'), 0)
    assert.equal(termScore('ab', 'cab'), 0, 'infix needs three letters')
  })

  it('finds the ranges of every word a query matches, in the original text', () => {
    const text = 'Why is the Build red? Rebuilding…'
    assert.deepEqual(
      highlightRanges(text, 'buil red').map(([from, to]) => text.slice(from, to)),
      ['Build', 'red', 'Rebuilding'],
    )
  })

  it('highlights nothing for an empty query', () => {
    assert.deepEqual(highlightRanges('anything', '   '), [])
  })
})
