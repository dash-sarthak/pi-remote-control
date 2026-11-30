import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isPinnedToBottom, keepPinned } from '../public/scroll.js'

describe('transcript scroll pinning', () => {
  it('counts as pinned when at the bottom', () => {
    assert.equal(isPinnedToBottom({ scrollTop: 1000, scrollHeight: 1000, clientHeight: 500 }), true)
  })

  it('counts as pinned within a small slack of the bottom', () => {
    assert.equal(isPinnedToBottom({ scrollTop: 980, scrollHeight: 1500, clientHeight: 500 }), true)
  })

  it('is not pinned when scrolled up to read', () => {
    assert.equal(isPinnedToBottom({ scrollTop: 300, scrollHeight: 1500, clientHeight: 500 }), false)
  })

  it('is pinned when the content is shorter than the viewport', () => {
    assert.equal(isPinnedToBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 500 }), true)
  })

  it('keepPinned snaps a pinned transcript to the bottom', () => {
    assert.equal(keepPinned({ scrollTop: 980, scrollHeight: 1500, clientHeight: 500 }, true), 1000)
  })

  it('keepPinned leaves an unpinned transcript where the reader put it', () => {
    assert.equal(keepPinned({ scrollTop: 300, scrollHeight: 1500, clientHeight: 500 }, false), 300)
  })
})
