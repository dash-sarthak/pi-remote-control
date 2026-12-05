import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyOps, displayDiff, toOp } from '../src/edit-ops.mjs'

/** @param {string} content @param {any[]} ops */
const apply = (content, ops) => applyOps(content, ops).content

describe('edit ops', () => {
  it('replaces the one occurrence of oldText with newText', () => {
    assert.equal(
      apply('const a = 1\n', [{ kind: 'replace', oldText: 'a = 1', newText: 'a = 2' }]),
      'const a = 2\n',
    )
  })

  it('replaces every occurrence when all is true', () => {
    assert.equal(
      apply('x x x', [{ kind: 'replace', oldText: 'x', newText: 'y', all: true }]),
      'y y y',
    )
  })

  it('deletes text when newText is omitted', () => {
    assert.equal(apply('keep drop keep', [{ kind: 'replace', oldText: ' drop' }]), 'keep keep')
  })

  it('inserts text as whole lines after the line holding the anchor', () => {
    assert.equal(
      apply('a\nb\nc\n', [{ kind: 'insert', text: 'x\ny', after: 'b' }]),
      'a\nb\nx\ny\nc\n',
    )
    assert.equal(apply('a\nb', [{ kind: 'insert', text: 'x', after: 'b' }]), 'a\nb\nx')
  })

  it('inserts text as whole lines before the line holding the anchor', () => {
    assert.equal(
      apply('a\n  b()\n', [{ kind: 'insert', text: '  x()', before: 'b()' }]),
      'a\n  x()\n  b()\n',
    )
  })

  it('anchors against the state the previous op left', () => {
    assert.equal(
      apply('a\nb\n', [
        { kind: 'replace', oldText: 'b', newText: 'c' },
        { kind: 'insert', text: 'x', before: 'c' },
      ]),
      'a\nx\nc\n',
    )
  })

  it('appends text as a new final line when no anchor is given', () => {
    assert.equal(apply('a\nb', [{ kind: 'insert', text: 'c' }]), 'a\nb\nc')
    assert.equal(apply('a\nb\n', [{ kind: 'insert', text: 'c' }]), 'a\nb\nc\n')
    assert.equal(apply('', [{ kind: 'insert', text: 'c' }]), 'c')
  })

  it('takes one trailing newline on inserted text as the end of its last line, not a blank line', () => {
    assert.equal(apply('a\nb\n', [{ kind: 'insert', text: 'x\n', after: 'a' }]), 'a\nx\nb\n')
    assert.equal(apply('a\n', [{ kind: 'insert', text: 'x\n' }]), 'a\nx\n')
  })

  it('matches through spacing and line-break differences a format pass leaves, and says so', () => {
    const file = 'const f = (a, b) =>\n  call(a,\n    b)\n'
    const result = applyOps(file, [
      { kind: 'replace', oldText: 'const f = (a, b) => call(a, b)', newText: 'const f = g' },
    ])
    assert.equal(result.content, 'const f = g\n')
    assert.match(result.notes.join('\n'), /op 1.*whitespace/)
  })

  it('ignores the spaces and trailing commas a formatter adds around punctuation', () => {
    const file = 'run({\n  a: 1,\n  b: [x, y],\n})\n'
    assert.equal(
      apply(file, [{ kind: 'replace', oldText: 'run({a: 1, b: [x,y]})', newText: 'run()' }]),
      'run()\n',
    )
  })

  it('still tells words apart: a space between two words must stay a space', () => {
    assert.throws(
      () =>
        applyOps('const ab = 1\n', [{ kind: 'replace', oldText: 'const a b = 1', newText: 'x' }]),
      /op 1.*not found/s,
    )
  })

  it("re-indents a loosely matched replacement to the file's indentation", () => {
    const file = 'def f():\n    if x:\n        go()\n'
    assert.equal(
      apply(file, [
        { kind: 'replace', oldText: 'if x:\n    go()', newText: 'if y:\n    stop()\n    go()' },
      ]),
      'def f():\n    if y:\n        stop()\n        go()\n',
    )
  })

  it('matches straight and typographic quotes and dashes as the same text', () => {
    assert.equal(
      apply('say(\u201chi\u201d) \u2014 ok\n', [
        { kind: 'replace', oldText: 'say("hi") - ok', newText: 'done' },
      ]),
      'done\n',
    )
  })

  it('treats an op whose change is already in the file as applied, so a retry is harmless', () => {
    const result = applyOps('const a = 2\n', [
      { kind: 'replace', oldText: 'const a = 1', newText: 'const a = 2' },
    ])
    assert.equal(result.content, 'const a = 2\n')
    assert.match(result.notes.join('\n'), /op 1.*already/)
  })

  it('returns the content unchanged with a note when the ops change nothing', () => {
    const result = applyOps('a\n', [{ kind: 'replace', oldText: 'a', newText: 'a' }])
    assert.equal(result.content, 'a\n')
    assert.match(result.notes.join('\n'), /no change/i)
  })

  it('fails naming the op and shows the current text nearest to oldText, numbered', () => {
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
        applyOps(file, [
          {
            kind: 'replace',
            oldText:
              'export const total = (items) =>\n  items.reduce((sum, i) => sum + i.price, 0)',
            newText: 'x',
          },
        ]),
      (error) => {
        const message = /** @type {Error} */ (error).message
        assert.match(message, /op 1.*not found/s)
        assert.match(message, /3\| export const total = \(items\) =>/)
        assert.match(message, /4\|   items\.reduce\(\(s, i\)/)
        return true
      },
    )
  })

  it('says nothing similar exists when oldText resembles no part of the file', () => {
    assert.throws(
      () => applyOps('alpha\nbeta\n', [{ kind: 'replace', oldText: 'zzz qqq', newText: 'c' }]),
      /op 1.*not found.*nothing similar/s,
    )
  })

  it('refuses an ambiguous oldText and lists the line of every occurrence', () => {
    assert.throws(
      () => applyOps('x\ny\nx\n', [{ kind: 'replace', oldText: 'x', newText: 'y' }]),
      /op 1.*2 occurrences.*lines 1, 3/s,
    )
  })

  it('refuses malformed ops: empty oldText, no field, mixed kinds, two anchors, line numbers', () => {
    /** @param {unknown} op */
    const bad = (op) => () => toOp(op, 1)
    assert.throws(bad({ oldText: '', newText: 'b' }), /op 1/)
    assert.throws(bad({}), /op 1/)
    assert.throws(bad({ oldText: 'a', newText: 'b', text: 'c' }), /op 1/)
    assert.throws(bad({ text: 'x', before: 'a', after: 'b' }), /op 1/)
    assert.throws(bad({ text: 'x', line: 2 }), /op 1.*before.*after/s)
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
