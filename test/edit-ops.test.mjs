import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyOps, displayDiff } from '../src/edit-ops.mjs'

describe('edit ops', () => {
  it('replaces the one occurrence of oldText with newText', () => {
    assert.equal(
      applyOps('const a = 1\n', [{ kind: 'replace', oldText: 'a = 1', newText: 'a = 2' }]),
      'const a = 2\n',
    )
  })

  it('replaces every occurrence when all is true', () => {
    assert.equal(
      applyOps('x x x', [{ kind: 'replace', oldText: 'x', newText: 'y', all: true }]),
      'y y y',
    )
  })

  it('deletes text when newText is omitted', () => {
    assert.equal(applyOps('keep drop keep', [{ kind: 'replace', oldText: ' drop' }]), 'keep keep')
  })

  it('inserts before a line number, counting the state left by earlier ops', () => {
    assert.equal(
      applyOps('a\nb\n', [
        { kind: 'replace', oldText: 'b', newText: 'c' },
        { kind: 'insert', text: 'x', line: 2 },
      ]),
      'a\nx\nc\n',
    )
  })

  it('appends text as a new final line when no line is given', () => {
    assert.equal(applyOps('a\nb', [{ kind: 'insert', text: 'c' }]), 'a\nb\nc')
    assert.equal(applyOps('a\nb\n', [{ kind: 'insert', text: 'c' }]), 'a\nb\nc\n')
    assert.equal(applyOps('', [{ kind: 'insert', text: 'c' }]), 'c')
  })

  it('inserting past the last line appends', () => {
    assert.equal(applyOps('a\nb\n', [{ kind: 'insert', text: 'c', line: 99 }]), 'a\nb\nc\n')
  })

  it('fails and names the op when oldText is not found', () => {
    assert.throws(
      () => applyOps('a\n', [{ kind: 'replace', oldText: 'b', newText: 'c' }]),
      /op 1.*not found/s,
    )
  })

  it('refuses a replacement whose oldText matches more than once', () => {
    assert.throws(
      () => applyOps('x x', [{ kind: 'replace', oldText: 'x', newText: 'y' }]),
      /op 1.*2 occurrences/s,
    )
  })

  it('refuses an empty oldText, an op with neither field, and mixed fields', () => {
    /** @param {unknown} op @returns {any[]} */
    const bad = (op) => [op]
    assert.throws(() => applyOps('a', bad({ kind: 'replace', oldText: '', newText: 'b' })), /op 1/)
    assert.throws(() => applyOps('a', bad({ kind: 'replace' })), /op 1/)
    assert.throws(
      () => applyOps('a', bad({ kind: 'replace', oldText: 'a', newText: 'b', text: 'c' })),
      /op 1/,
    )
    assert.throws(() => applyOps('a', bad({ kind: 'insert', text: 'x', line: 0 })), /op 1/)
    assert.throws(() => applyOps('a', bad({ kind: 'insert', text: 'x', line: 1.5 })), /op 1/)
  })

  it('reports the whole set of ops as unchanged when nothing differs', () => {
    assert.throws(
      () => applyOps('a\n', [{ kind: 'replace', oldText: 'a', newText: 'a' }]),
      /no changes/i,
    )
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
