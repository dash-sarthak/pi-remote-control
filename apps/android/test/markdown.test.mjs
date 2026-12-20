import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseInline, parseMarkdown } from '../assets/markdown.js'

describe('markdown parsing', () => {
  it('splits paragraphs on blank lines', () => {
    assert.deepEqual(parseMarkdown('one two\nthree\n\nfour'), [
      { type: 'paragraph', text: 'one two\nthree' },
      { type: 'paragraph', text: 'four' },
    ])
  })

  it('parses headings with their level', () => {
    assert.deepEqual(parseMarkdown('# Title\n## Sub'), [
      { type: 'heading', level: 1, text: 'Title' },
      { type: 'heading', level: 2, text: 'Sub' },
    ])
  })

  it('groups consecutive bullet lines into one list', () => {
    assert.deepEqual(parseMarkdown('- a\n- b\ntext'), [
      { type: 'list', ordered: false, items: ['a', 'b'] },
      { type: 'paragraph', text: 'text' },
    ])
  })

  it('groups ordered lists separately from bullets', () => {
    assert.deepEqual(parseMarkdown('1. a\n2. b\n- c'), [
      { type: 'list', ordered: true, items: ['a', 'b'] },
      { type: 'list', ordered: false, items: ['c'] },
    ])
  })

  it('keeps fenced code as one verbatim block, with or without a language tag', () => {
    assert.deepEqual(parseMarkdown('before\n```js\nconst x = 1\n# not a heading\n```\nafter'), [
      { type: 'paragraph', text: 'before' },
      { type: 'code', lang: 'js', text: 'const x = 1\n# not a heading' },
      { type: 'paragraph', text: 'after' },
    ])
  })

  it('records an empty language for untagged fences', () => {
    assert.deepEqual(parseMarkdown('```\nls\n```'), [{ type: 'code', lang: '', text: 'ls' }])
  })

  it('parses a pipe table with header, body rows, and per-column alignment', () => {
    assert.deepEqual(
      parseMarkdown('| a | b | c |\n| --- | :---: | ---: |\n| 1 | 2 | 3 |\n| x | y | z |'),
      [
        {
          type: 'table',
          align: ['left', 'center', 'right'],
          rows: [
            ['a', 'b', 'c'],
            ['1', '2', '3'],
            ['x', 'y', 'z'],
          ],
        },
      ],
    )
  })

  it('parses tables without outer pipes', () => {
    assert.deepEqual(parseMarkdown('name | wins\n--- | ---\nada | 3'), [
      {
        type: 'table',
        align: ['left', 'left'],
        rows: [
          ['name', 'wins'],
          ['ada', '3'],
        ],
      },
    ])
  })

  it('ends a table at a blank line and keeps surrounding text as paragraphs', () => {
    assert.deepEqual(parseMarkdown('intro\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nafter'), [
      { type: 'paragraph', text: 'intro' },
      {
        type: 'table',
        align: ['left', 'left'],
        rows: [
          ['a', 'b'],
          ['1', '2'],
        ],
      },
      { type: 'paragraph', text: 'after' },
    ])
  })

  it('leaves pipe text as a paragraph when no delimiter row matches the header', () => {
    assert.deepEqual(parseMarkdown('a | b\nc | d'), [{ type: 'paragraph', text: 'a | b\nc | d' }])
  })

  it('parses bold, italic, and inline code', () => {
    assert.deepEqual(parseInline('a **bold** and *it* and `c`'), [
      { type: 'text', text: 'a ' },
      { type: 'bold', text: 'bold' },
      { type: 'text', text: ' and ' },
      { type: 'italic', text: 'it' },
      { type: 'text', text: ' and ' },
      { type: 'code', text: 'c' },
    ])
  })

  it('parses links', () => {
    assert.deepEqual(parseInline('see [pi](https://pi.dev) now'), [
      { type: 'text', text: 'see ' },
      { type: 'link', text: 'pi', url: 'https://pi.dev' },
      { type: 'text', text: ' now' },
    ])
  })

  it('leaves plain text alone', () => {
    assert.deepEqual(parseInline('no markup'), [{ type: 'text', text: 'no markup' }])
  })
})
