import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evicting, videoEvictionExtension } from '../src/eviction.mjs'

const image = (/** @type {string} */ data) => ({ type: 'image', data, mimeType: 'image/jpeg' })
const text = (/** @type {string} */ text_) => ({ type: 'text', text: text_ })
const result = (/** @type {string} */ toolName, /** @type {number} */ pictures) => ({
  role: 'toolResult',
  toolCallId: `call-${toolName}`,
  toolName,
  content: [
    text('some text'),
    ...Array.from({ length: pictures }, (_, i) => image(`${toolName}-${i}`)),
  ],
  isError: false,
})

/** A chat that watched a video, looked at three moments, and searched the web. */
const CHAT = [
  { role: 'user', content: [text('a link'), image('photo-0'), image('photo-1')] },
  result('watch_video', 3),
  { role: 'assistant', content: [text('here you go')] },
  result('video_frame', 2),
  result('web_search', 1),
  result('video_frame', 1),
  { role: 'user', content: 'thanks' },
]

describe('evicting old video pictures from the context', () => {
  it('replaces the pictures of all but the last two video tool results with a line saying how to see them again', () => {
    const { messages, evicted } = evicting(CHAT)
    assert.equal(evicted, 3)
    assert.deepEqual(messages[1]?.content, [
      text('some text'),
      text(
        "[watch_video's picture was shown earlier; call video_frame for a moment of the video, or watch_video again]",
      ),
      text(
        "[watch_video's picture was shown earlier; call video_frame for a moment of the video, or watch_video again]",
      ),
      text(
        "[watch_video's picture was shown earlier; call video_frame for a moment of the video, or watch_video again]",
      ),
    ])
    assert.equal(messages[1]?.toolName, 'watch_video')
    assert.deepEqual(messages[3], CHAT[3])
    assert.deepEqual(messages[5], CHAT[5])
  })

  it("leaves the user's photos and other tools' pictures alone", () => {
    const { messages } = evicting(CHAT, { keep: 0 })
    assert.deepEqual(messages[0], CHAT[0])
    assert.deepEqual(messages[4], CHAT[4])
    assert.equal(
      messages.filter(
        (message) => message.role === 'toolResult' && message.toolName === 'video_frame',
      ).length,
      2,
    )
  })

  it('changes nothing when there is nothing old', () => {
    assert.deepEqual(evicting(CHAT.slice(0, 2)), { messages: CHAT.slice(0, 2), evicted: 0 })
    assert.deepEqual(evicting([]), { messages: [], evicted: 0 })
  })
})

describe('the eviction extension', () => {
  /**
   * A pi that remembers the handler, with a context usage the test sets.
   *
   * @param {{ tokens: number | null, window: number, percent: number | null } | undefined} usage
   */
  const fakePi = (usage) => {
    /** @type {Record<string, Function>} */
    const handlers = {}
    const pi = {
      on: (/** @type {string} */ event, /** @type {Function} */ handler) => {
        handlers[event] = handler
      },
    }
    const ctx = { getContextUsage: () => usage }
    return {
      handlers,
      ctx,
      pi,
      get context() {
        return /** @type {(event: any, ctx: any) => any} */ (/** @type {any} */ (handlers.context))
      },
    }
  }

  it('starts once the context is half full, and keeps the pictures out from then on', () => {
    const small = fakePi({ tokens: 40_000, window: 200_000, percent: 20 })
    const extension = videoEvictionExtension()
    extension(small.pi)
    assert.equal(typeof small.handlers.context, 'function')
    assert.equal(small.context({ messages: CHAT }, small.ctx), undefined)
    const big = fakePi({ tokens: 120_000, window: 200_000, percent: 60 })
    extension(big.pi)
    const first = big.context({ messages: CHAT }, big.ctx)
    assert.equal(first.messages[1].content[1].type, 'text')
    assert.equal(
      first.messages.filter((/** @type {any} */ message) => message.role === 'toolResult').length,
      4,
    )
    const later = big.context({ messages: CHAT }, { getContextUsage: () => undefined })
    assert.equal(later.messages[1].content[1].type, 'text')
  })

  it('is due at a hundred thousand tokens when the window is unknown, and never without a usage', () => {
    const unknown = fakePi({ tokens: 150_000, window: 0, percent: null })
    const extension = videoEvictionExtension()
    extension(unknown.pi)
    assert.notEqual(unknown.context({ messages: CHAT }, unknown.ctx), undefined)
    const none = fakePi(undefined)
    extension(none.pi)
    assert.equal(none.context({ messages: CHAT }, none.ctx), undefined)
  })
})
