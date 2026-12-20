import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { displayDiff, replaceText } from '../src/edit-ops.mjs'

/**
 * @param {string} content
 * @param {string} oldText
 * @param {string} newText
 */
const apply = (content, oldText, newText) => replaceText(content, oldText, newText).content

describe('replacing text', () => {
  it('replaces the one occurrence of oldText with newText', () => {
    assert.equal(apply('const a = 1\n', 'a = 1', 'a = 2'), 'const a = 2\n')
  })

  it('deletes text when newText is empty', () => {
    assert.equal(apply('keep drop keep', ' drop', ''), 'keep keep')
  })

  it('inserts lines by replacing an anchor line with itself plus the new lines', () => {
    assert.equal(apply('a\nb\n', 'a\n', 'a\nx\n'), 'a\nx\nb\n')
  })

  it('matches through spacing and line-break differences a format pass leaves, and says so', () => {
    const file = 'const f = (a, b) =>\n  call(a,\n    b)\n'
    const result = replaceText(file, 'const f = (a, b) => call(a, b)', 'const f = g')
    assert.equal(result.content, 'const f = g\n')
    assert.match(result.notes.join('\n'), /whitespace/)
  })

  it('ignores the spaces and trailing commas a formatter adds around punctuation', () => {
    const file = 'run({\n  a: 1,\n  b: [x, y],\n})\n'
    assert.equal(apply(file, 'run({a: 1, b: [x,y]})', 'run()'), 'run()\n')
  })

  it('still tells words apart: a space between two words must stay a space', () => {
    assert.throws(() => replaceText('const ab = 1\n', 'const a b = 1', 'x'), /not found/)
  })

  it("re-indents a loosely matched replacement to the file's indentation", () => {
    const file = 'def f():\n    if x:\n        go()\n'
    assert.equal(
      apply(file, 'if x:\n    go()', 'if y:\n    stop()\n    go()'),
      'def f():\n    if y:\n        stop()\n        go()\n',
    )
  })

  it('matches straight and typographic quotes and dashes as the same text', () => {
    assert.equal(apply('say(\u201chi\u201d) \u2014 ok\n', 'say("hi") - ok', 'done'), 'done\n')
  })

  it('treats a change that is already in the file as applied, so a retry is harmless', () => {
    const result = replaceText('const a = 2\n', 'const a = 1', 'const a = 2')
    assert.equal(result.content, 'const a = 2\n')
    assert.match(result.notes.join('\n'), /already/)
  })

  it('treats a re-sent edit whose oldText only matches inside the applied replacement as applied too', () => {
    const result = replaceText('one — edited by the tool\n', 'one', 'one — edited by the tool')
    assert.equal(result.content, 'one — edited by the tool\n')
    assert.match(result.notes.join('\n'), /already/)
  })

  it('still applies a replacement whose newText merely appears elsewhere in the file', () => {
    assert.equal(replaceText('one two\n', 'one', 'two').content, 'two two\n')
  })

  it('returns the content unchanged with a note when the change changes nothing', () => {
    const result = replaceText('a\n', 'a', 'a')
    assert.equal(result.content, 'a\n')
    assert.match(result.notes.join('\n'), /no change/i)
  })

  it('fails showing the current text nearest to oldText, numbered', () => {
    const file = [
      'import x',
      '',
      'export const total = (items) =>',
      '  items.reduce((s, i) => s + i.price, 0)',
      '',
      'export const other = 1',
      '',
    ].join('\n')
    assert.throws(
      () =>
        replaceText(
          file,
          'export const total = (items) =>\n  items.reduce((sum, i) => sum + i.price, 0)',
          'x',
        ),
      (error) => {
        const message = /** @type {Error} */ (error).message
        assert.match(message, /not found/)
        assert.match(message, /3\| export const total = \(items\) =>/)
        assert.match(message, /4\| {3}items\.reduce\(\(s, i\)/)
        return true
      },
    )
  })

  it('says nothing similar exists when oldText resembles no part of the file', () => {
    assert.throws(() => replaceText('alpha\nbeta\n', 'zzz qqq', 'c'), /not found.*nothing similar/s)
  })

  it('refuses an ambiguous oldText and lists the line of every occurrence', () => {
    assert.throws(() => replaceText('x\ny\nx\n', 'x', 'y'), /2 places.*lines 1, 3/s)
  })

  it('refuses an empty oldText', () => {
    assert.throws(() => replaceText('a', '', 'b'), /oldText is empty/)
  })
})

describe('display diff', () => {
  it("renders pi's display diff: numbered context, +/- changes, trailing skip marker", () => {
    const before = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10'].join('\n') + '\n'
    const after = before.replace('l5', 'L5')
    assert.equal(
      displayDiff(before, after),
      [
        '  1 l1',
        '  2 l2',
        '  3 l3',
        '  4 l4',
        '- 5 l5',
        '+ 5 L5',
        '  6 l6',
        '  7 l7',
        '  8 l8',
        '  9 l9',
        '    ...',
      ].join('\n'),
    )
  })

  it('shows a leading skip marker when the change sits below unchanged lines', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`)
    const before = lines.join('\n') + '\n'
    const after = before.replace('line 30', 'LINE 30')
    assert.match(displayDiff(before, after), /^\s+\.\.\.\n/)
  })

  it('pads line numbers to the wider of the two line counts', () => {
    const before = Array.from({ length: 100 }, (_, i) => `old ${i + 1}`).join('\n') + '\n'
    const after = before.replace('old 100', 'NEW')
    const lines = displayDiff(before, after).split('\n')
    const changed = lines.find((line) => line.startsWith('+'))
    assert.equal(changed, '+100 NEW')
  })

  it('diffs a new file as all additions', () => {
    assert.equal(displayDiff('', 'a\nb\n'), '+1 a\n+2 b')
  })
})
