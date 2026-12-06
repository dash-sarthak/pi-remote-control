import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  headerAfterScroll,
  headerShown,
  isPinnedToBottom,
  isScrolledUnder,
  keepPinned,
  pinnedAfterRender,
  seesStreaming,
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

describe('following a reply after the reader stops scrolling', () => {
  const view = { top: 80, bottom: 700 }

  it('follows when the text still streaming in is on screen', () => {
    assert.equal(seesStreaming({ top: 640, bottom: 760 }, view), true, 'its first lines show')
    assert.equal(seesStreaming({ top: 300, bottom: 420 }, view), true, 'all of it shows')
  })

  it('stays put when it is all below the screen, or above it', () => {
    assert.equal(seesStreaming({ top: 720, bottom: 900 }, view), false)
    assert.equal(seesStreaming({ top: -400, bottom: 60 }, view), false)
  })

  it('stays put when it only shows under the header or the chat box', () => {
    assert.equal(seesStreaming({ top: 700, bottom: 800 }, view), false, 'under the chat box')
    assert.equal(seesStreaming({ top: 0, bottom: 80 }, view), false, 'under the header')
  })
})

describe('the header size while the reader scrolls', () => {
  /** @type {import('../public/scroll.js').HeaderSize} */
  const large = { size: 'large', run: 0 }
  /**
   * @param {import('../public/scroll.js').HeaderSize} header
   * @param {number[]} moves scroll deltas, down (toward newer) positive
   * @param {number} [top] scrollTop after them
   */
  const scrolled = (header, moves, top = 500) =>
    moves.reduce((each, by) => headerAfterScroll(each, by, top), header)

  it('turns compact once the reader scrolls down a little way', () => {
    assert.equal(scrolled(large, [3, 3, 3]).size, 'large', 'a few px is no intent')
    assert.equal(scrolled(large, [6, 6, 6, 6, 6]).size, 'compact')
  })

  it('turns large again once the reader scrolls up a little way', () => {
    const compact = scrolled(large, [30])
    assert.equal(scrolled(compact, [-6, -6]).size, 'compact')
    assert.equal(scrolled(compact, [-6, -6, -6, -6, -6]).size, 'large')
  })

  it('counts a way only in one direction: a jitter back starts the count afresh', () => {
    assert.equal(scrolled(large, [10, -2, 10, -2, 10]).size, 'large')
  })

  it('is large at the very top of the chat', () => {
    assert.equal(scrolled(scrolled(large, [40]), [5], 0).size, 'large')
  })
})

describe('when the header shows its new size', () => {
  /** @type {import('../public/scroll.js').HeaderShown} */
  const resting = { shown: 'large', target: 'large', since: 0 }

  it('waits while the reader is still scrolling', () => {
    const turned = headerShown(resting, 'compact', 1000, false)
    assert.equal(turned.shown, 'large')
    assert.equal(headerShown(turned, 'compact', 1500, false).shown, 'large')
  })

  it('shows it once the reader has held one way for a second', () => {
    const turned = headerShown(resting, 'compact', 1000, false)
    assert.equal(headerShown(turned, 'compact', 2000, false).shown, 'compact')
  })

  it('shows it as soon as the scroll comes to rest', () => {
    const turned = headerShown(resting, 'compact', 1000, false)
    assert.equal(headerShown(turned, 'compact', 1100, true).shown, 'compact')
  })

  it('never moves for quick turns back and forth', () => {
    let header = resting
    for (const [at, size] of /** @type {[number, 'large' | 'compact'][]} */ ([
      [100, 'compact'],
      [600, 'large'],
      [1200, 'compact'],
      [1700, 'large'],
    ])) {
      header = headerShown(header, size, at, false)
      assert.equal(header.shown, 'large', `at ${at} ms`)
    }
  })
})
