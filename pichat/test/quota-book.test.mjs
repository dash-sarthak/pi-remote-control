import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createQuotaBook, quotaWatchExtension } from '../src/quota-book.mjs'

const NOW = Date.UTC(2026, 11, 6, 16, 0, 0)

const GLM_QUOTA =
  '429: {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-07 01:15:30 重置。"}'
const GLM_QUOTA_NO_TIME = '429: {"code":"1308","message":"已达到使用上限"}'

/**
 * A fake pi with one session: lets a spec fire events at the extension's
 * handlers.
 */
const harness = () => {
  /** @type {Record<string, Function>} */
  const handlers = {}
  const book = createQuotaBook(() => NOW)
  quotaWatchExtension({ book })({
    on: (/** @type {string} */ name, /** @type {Function} */ handler) => {
      handlers[name] = handler
    },
  })
  /**
   * @param {string} role
   * @param {{ stopReason?: string, provider?: string, errorMessage?: string }} [message]
   */
  const ended = (role, message = {}) => handlers['message_end']?.({ message: { role, ...message } })
  return { book, ended, handlers }
}

describe('a plan running out of quota', () => {
  it("remembers until when the plan is out, from the reply's error", async () => {
    const h = harness()
    await h.ended('assistant', {
      provider: 'zai-coding-cn',
      stopReason: 'error',
      errorMessage: GLM_QUOTA,
    })
    assert.equal(h.book.out()['zai-coding-cn'], Date.UTC(2026, 11, 6, 17, 15, 30))
  })

  it('counts the plan out for half an hour when the error does not say', async () => {
    const h = harness()
    await h.ended('assistant', {
      provider: 'zai-coding-cn',
      stopReason: 'error',
      errorMessage: GLM_QUOTA_NO_TIME,
    })
    assert.equal(h.book.out()['zai-coding-cn'], NOW + 30 * 60_000)
  })

  it('leaves other errors, good replies and other roles alone', async () => {
    const h = harness()
    await h.ended('assistant', {
      provider: 'zai-coding-cn',
      stopReason: 'error',
      errorMessage: 'Provider finish_reason: content_filter',
    })
    await h.ended('assistant', { stopReason: 'stop' })
    await h.ended('user', { stopReason: 'error', errorMessage: GLM_QUOTA })
    assert.deepEqual(h.book.out(), {})
  })

  it('hooks nothing but the end of a reply: with one plan there is no model to carry on to', () => {
    const h = harness()
    assert.deepEqual(Object.keys(h.handlers), ['message_end'])
  })
})
