import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import {
  PASSAGE_CHARS,
  openingPages,
  pickPassages,
  pickedText,
  passagesOf,
  queryTerms,
  writePassageIndex,
} from '../src/passages.mjs'

const dir = mkdtempSync(join(tmpdir(), 'pichat-passages-spec-'))
after(() => rmSync(dir, { recursive: true, force: true }))

/** A paragraph of filler about nothing the specs ask for. */
const filler = (/** @type {number} */ n) =>
  `Section ${n} describes the general layout of the device and its parts in plain words.`

describe('cutting pages into passages', () => {
  it('keeps short paragraphs together on their page, up to the passage size', () => {
    const passages = passagesOf(['First para.\n\nSecond para.', 'Page two.'])
    assert.deepEqual(passages, [
      { page: 1, text: 'First para.\n\nSecond para.' },
      { page: 2, text: 'Page two.' },
    ])
  })

  it('starts a new passage at a paragraph once the size is reached, never mid-paragraph', () => {
    const page = Array.from({ length: 30 }, (_, i) => filler(i)).join('\n\n')
    const passages = passagesOf([page])
    assert.ok(passages.length > 1)
    for (const passage of passages) {
      assert.ok(passage.text.length <= PASSAGE_CHARS, `${passage.text.length}`)
      assert.match(passage.text, /^Section \d+/)
      assert.match(passage.text, /plain words\.$/)
    }
  })

  it('cuts a paragraph longer than a passage at its lines', () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i} of one long table row`).join('\n')
    const passages = passagesOf([long])
    assert.ok(passages.length > 1)
    assert.ok(passages.every((passage) => passage.text.length <= PASSAGE_CHARS))
    assert.equal(passages.map((passage) => passage.text).join('\n'), long)
  })

  it('leaves blank pages out', () => {
    assert.deepEqual(passagesOf(['', 'Text.']), [{ page: 2, text: 'Text.' }])
  })
})

describe('the words a question is searched by', () => {
  it('keeps the words that carry meaning, once each, lower-cased', () => {
    assert.deepEqual(queryTerms("How do I reset the Router's password? Reset it now"), [
      'reset',
      'router',
      'password',
    ])
  })

  it('drops words about the document itself, which match any passage', () => {
    assert.deepEqual(queryTerms('Can you summarise this PDF document for me?'), [])
    assert.deepEqual(queryTerms('give me an overview of the manual'), [])
  })

  it('keeps numbers and words in other scripts', () => {
    assert.deepEqual(queryTerms('error E42 ବିଲ୍'), ['error', 'e42', 'ବିଲ୍'])
  })
})

describe('picking passages for a question', () => {
  const pages = [
    'Contents\n\n1 Safety\n2 Charging\n3 Pairing',
    `${filler(1)}\n\nKeep the device away from water.`,
    `${filler(2)}\n\nCharging: connect the cable. A full charge takes two hours.`,
    filler(3),
    `${filler(4)}\n\nPairing: hold the button for five seconds until the light blinks blue.`,
    `${filler(5)}\n\nIf charging stops, error E42 shows; replace the cable.`,
  ]
  const index = join(dir, 'manual.sqlite')
  writePassageIndex(index, passagesOf(pages))

  it('finds the passages that answer the question, in page order', () => {
    const picked = pickPassages(index, 'charging cable error')
    assert.deepEqual(
      picked.map((passage) => passage.page),
      [3, 6],
    )
  })

  it('leaves out passages that share only one word of a longer question', () => {
    const picked = pickPassages(index, 'how long does it take to charge?')
    assert.deepEqual(
      picked.map((passage) => passage.text),
      [`${filler(2)}\n\nCharging: connect the cable. A full charge takes two hours.`],
    )
    assert.deepEqual(pickPassages(index, 'what does the green lamp on the router mean?'), [])
  })

  it('keeps to the passages holding both words of a two-word question when there are some', () => {
    assert.deepEqual(
      pickPassages(index, 'charging error').map((passage) => passage.page),
      [6],
    )
  })

  it('needs only the one word of a one-word question', () => {
    assert.deepEqual(
      pickPassages(index, 'pairing?').map((passage) => passage.page),
      [1, 5],
    )
  })

  it('ranks the best passages first when the budget runs out', () => {
    const picked = pickPassages(index, 'charging error E42 cable', 200)
    assert.deepEqual(
      picked.map((passage) => passage.page),
      [6],
    )
  })

  it('picks nothing when no word of the question is in the document', () => {
    assert.deepEqual(pickPassages(index, 'what is the warranty period?'), [])
    assert.deepEqual(pickPassages(index, 'summarise this document'), [])
  })

  it('writes picked passages under their page markers, one marker per page', () => {
    assert.equal(
      pickedText(
        [
          { page: 3, text: 'a' },
          { page: 3, text: 'b' },
          { page: 6, text: 'c' },
        ],
        6,
      ),
      '--- page 3 of 6 ---\na\n[…]\nb\n\n--- page 6 of 6 ---\nc\n',
    )
  })

  it('falls back to the opening pages, as many as fit', () => {
    assert.deepEqual(openingPages(['one', 'two', 'three'], 8), [
      { page: 1, text: 'one' },
      { page: 2, text: 'two' },
    ])
    assert.deepEqual(openingPages(['a long first page'], 6), [{ page: 1, text: 'a long' }])
  })
})
