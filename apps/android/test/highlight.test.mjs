import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { highlight, languageLabel } from '../assets/highlight.js'

/**
 * @param {string} code
 * @param {string} lang
 * @returns {string[]} "kind:text" for every non-plain token
 */
const marked = (code, lang) =>
  highlight(code, lang)
    .filter((token) => token.kind !== 'plain')
    .map((token) => `${token.kind}:${token.text}`)

describe('the syntax highlighter', () => {
  it('is lossless: tokens join back into the source', () => {
    const code = 'def f(x):\n    return x * 2  # double\n\nprint(f("a\\"b"), 0x1F)'
    assert.equal(
      highlight(code, 'python')
        .map((token) => token.text)
        .join(''),
      code,
    )
  })

  it('marks python keywords, calls, strings, numbers and comments', () => {
    assert.deepEqual(marked('def f(x):\n    return g("s", 42)  # c', 'python'), [
      'keyword:def',
      'function:f',
      'keyword:return',
      'function:g',
      'string:"s"',
      'number:42',
      'comment:# c',
    ])
  })

  it('handles javascript line and block comments and template strings', () => {
    assert.deepEqual(marked('const a = `t` // x\n/* y */', 'js'), [
      'keyword:const',
      'string:`t`',
      'comment:// x',
      'comment:/* y */',
    ])
  })

  it('treats shell hash comments and does not read # inside js as a comment', () => {
    assert.deepEqual(marked('ls -la # all', 'bash'), ['comment:# all'])
    assert.deepEqual(marked('a #b', 'js'), [])
  })

  it('leaves unknown languages unmarked', () => {
    assert.deepEqual(marked('if "x" 1', 'brainfuck'), [])
  })
})

describe('language labels', () => {
  it('names common aliases and falls back to the raw tag', () => {
    assert.equal(languageLabel('py'), 'Python')
    assert.equal(languageLabel('sh'), 'Shell')
    assert.equal(languageLabel('mjs'), 'JavaScript')
    assert.equal(languageLabel('zig'), 'zig')
    assert.equal(languageLabel(''), 'Code')
  })
})
