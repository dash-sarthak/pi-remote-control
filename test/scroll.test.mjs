import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  isPinnedToBottom,
  isScrolledUnder,
  keepPinned,
  pinnedAfterRender,
  showsJumpButton,
} from '../public/scroll.js'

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

  it('keepPinned never moves the transcript while the reader holds it, even when pinned', () => {
    assert.equal(
      keepPinned({ scrollTop: 980, scrollHeight: 1500, clientHeight: 500 }, true, true),
      980,
    )
  })

  it('keepPinned picks the follow back up once the hand is off', () => {
    assert.equal(
      keepPinned({ scrollTop: 980, scrollHeight: 1500, clientHeight: 500 }, true, false),
      1000,
    )
  })

  it('stays pinned through renders while the reader holds it, though new text grew past the bottom', () => {
    assert.equal(
      pinnedAfterRender({ scrollTop: 980, scrollHeight: 1800, clientHeight: 500 }, true, true),
      true,
    )
  })

  it('stays unpinned through renders while the reader holds it, once they scrolled away', () => {
    assert.equal(
      pinnedAfterRender({ scrollTop: 1300, scrollHeight: 1800, clientHeight: 500 }, false, true),
      false,
    )
  })

  it('measures pinning from where the transcript sits after a render with the hand off', () => {
    assert.equal(
      pinnedAfterRender({ scrollTop: 980, scrollHeight: 1800, clientHeight: 500 }, true, false),
      false,
    )
    assert.equal(
      pinnedAfterRender({ scrollTop: 1300, scrollHeight: 1800, clientHeight: 500 }, false, false),
      true,
    )
  })
})

describe('the scroll-to-bottom button', () => {
  it('stays hidden at the bottom and within a short scroll of it', () => {
    assert.equal(showsJumpButton({ scrollTop: 1000, scrollHeight: 1500, clientHeight: 500 }), false)
    assert.equal(showsJumpButton({ scrollTop: 860, scrollHeight: 1500, clientHeight: 500 }), false)
  })

  it('shows once the reader is well above the newest message', () => {
    assert.equal(showsJumpButton({ scrollTop: 700, scrollHeight: 1500, clientHeight: 500 }), true)
  })

  it('stays hidden when the chat is too short to scroll', () => {
    assert.equal(showsJumpButton({ scrollTop: 0, scrollHeight: 300, clientHeight: 500 }), false)
  })
})

describe('the header edge', () => {
  it('stays plain while the transcript sits at its top', () => {
    assert.equal(isScrolledUnder({ scrollTop: 0, scrollHeight: 1500, clientHeight: 500 }), false)
  })

  it('separates the header once content has scrolled under it', () => {
    assert.equal(isScrolledUnder({ scrollTop: 40, scrollHeight: 1500, clientHeight: 500 }), true)
  })
})
