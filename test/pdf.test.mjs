import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isScanned, markPages, pagesOf } from '../src/pdf.mjs'

describe('PDF text', () => {
  it('splits pdftotext output into pages at form feeds, without the empty tail', () => {
    assert.deepEqual(pagesOf('Bill   \nTotal 420\n\fPage two\n\f'), ['Bill\nTotal 420', 'Page two'])
  })

  it('keeps blank pages, so page numbers stay true', () => {
    assert.deepEqual(pagesOf('one\f\fthree\f'), ['one', '', 'three'])
  })

  it('marks each page with its number and the page count', () => {
    assert.equal(
      markPages(['Bill', 'Page two']),
      '--- page 1 of 2 ---\nBill\n\n--- page 2 of 2 ---\nPage two\n',
    )
  })

  it('calls a PDF scanned when its pages carry almost no text', () => {
    assert.equal(isScanned(['', ' 1 ', '\n2\n']), true)
    assert.equal(isScanned(['Electricity bill for November', '']), false)
    assert.equal(isScanned([]), true)
  })
})
