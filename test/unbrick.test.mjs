import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { refused, unbricking, videoEvictionExtension } from '../src/eviction.mjs'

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
const STUB =
  "[picture removed: the provider's safety filter refused the request that carried it (code 1301); ask video_frame for a smaller piece — a crop, or fewer frames]"

/** A chat whose last turn died with GLM's 1301 after a sheet was read. */
const DEAD = [
  { role: 'user', content: [text('a link'), image('photo-0')] },
  result('watch_video', 2),
  {
    role: 'assistant',
    content: [
      text('look closer'),
      { type: 'toolCall', id: 'c9', name: 'video_frame', args: { video: 'x' } },
    ],
    stopReason: 'toolUse',
  },
  result('video_frame', 1),
  {
    role: 'assistant',
    content: [],
    stopReason: 'error',
    errorMessage: '400: {"code":"1301","message":"…"}',
  },
]

describe('the guard against the provider’s safety filter', () => {
  it('knows a turn that died of the filter, and one that died of something else', () => {
    assert.equal(refused(DEAD), true)
    assert.equal(
      refused([
        ...DEAD.slice(0, 4),
        {
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: '429: too many requests',
        },
      ]),
      false,
    )
    assert.equal(
      refused([
        ...DEAD.slice(0, 4),
        { role: 'assistant', content: [text('ok')], stopReason: 'stop' },
      ]),
      false,
    )
    assert.equal(refused([]), false)
  })

  it('drops the pictures the failed turn added first, and tells the model why', () => {
    const { messages, evicted, note } = unbricking(DEAD, 1)
    assert.equal(evicted, 1)
    assert.deepEqual(messages[3]?.content, [text('some text'), text(STUB)])
    assert.deepEqual(messages[1], DEAD[1])
    assert.deepEqual(messages[0], DEAD[0])
    assert.match(note ?? '', /1 picture from the turn before was removed/)
    assert.deepEqual(unbricking(messages, 1), { messages, evicted: 0, note: null })
  })

  it('widens to every video picture, then to every picture, when the request keeps failing', () => {
    const wider = unbricking(DEAD, 2)
    assert.equal(wider.evicted, 3)
    assert.deepEqual(wider.messages[0], DEAD[0])
    assert.equal(/** @type {any} */ (wider.messages[1])?.content[1]?.type, 'text')
    const widest = unbricking(DEAD, 3)
    assert.equal(widest.evicted, 4)
    assert.equal(/** @type {any} */ (widest.messages[0])?.content[1]?.type, 'text')
    assert.deepEqual(widest.messages[2], DEAD[2])
    assert.match(widest.note ?? '', /4 pictures/)
  })

  it('turns a dead chat alive again: the next request goes out without the pictures, and the level resets once a turn succeeds', () => {
    /** @type {Record<string, Function>} */
    const handlers = {}
    videoEvictionExtension()({
      on: (/** @type {string} */ event, /** @type {Function} */ handler) =>
        (handlers[event] = handler),
    })
    const ctx = { getContextUsage: () => undefined }
    const context = /** @type {(event: { messages: unknown[] }, ctx: unknown) => any} */ (
      handlers.context
    )
    const first = context({ messages: DEAD }, ctx)
    assert.equal(first.messages[3].content[1].type, 'text')
    assert.equal(first.messages[3].content[0].type, 'text')
    assert.equal(first.messages[0].content[1].type, 'image')
    assert.match(
      first.messages[0].content.at(-1).text,
      /1 picture from the turn before was removed/,
    )
    const second = context({ messages: DEAD }, ctx)
    assert.equal(second.messages[1].content[1].type, 'text')
    const alive = [
      ...DEAD.slice(0, 4),
      { role: 'assistant', content: [text('the sheet was refused')], stopReason: 'stop' },
    ]
    assert.equal(context({ messages: alive }, ctx), undefined)
    const again = context({ messages: [...alive, ...DEAD.slice(2)] }, ctx)
    assert.equal(again.messages[6].content[1].type, 'text')
    assert.equal(again.messages[1].content[1].type, 'image')
  })
})
