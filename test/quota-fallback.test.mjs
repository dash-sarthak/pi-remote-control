import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createQuotaBook, kimiResetAt, quotaFallbackExtension } from '../src/quota-fallback.mjs'

const NOW = Date.UTC(2026, 11, 6, 16, 0, 0)
const CONVERSATIONS = '/home/conversations'

const KIMI_QUOTA =
  '429: {"message":"You\'ve reached your 5-hour usage limit.","type":"exceeded_current_quota_error"}'
const GLM_QUOTA =
  '429: {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-07 01:15:30 重置。"}'

/**
 * A fake pi with one session: records model and effort changes and lets a
 * spec fire events at the extension's handlers.
 *
 * @param {{ usage?: unknown, keyless?: boolean }} [options]
 */
const harness = ({ usage = null, keyless = false } = {}) => {
  /** @type {Record<string, Function>} */
  const handlers = {}
  /** @type {string[]} */
  const calls = []
  /** @type {string[]} */
  const fetched = []
  const book = createQuotaBook(() => NOW)
  const pi = {
    on: (/** @type {string} */ name, /** @type {Function} */ handler) => {
      handlers[name] = handler
    },
    setModel: async (/** @type {{ provider: string, id: string }} */ model) => {
      calls.push(`model ${model.provider}/${model.id}`)
      return true
    },
    setThinkingLevel: (/** @type {string} */ level) => {
      calls.push(`thinking ${level}`)
    },
  }
  quotaFallbackExtension({
    conversationsDir: CONVERSATIONS,
    book,
    now: () => NOW,
    fetchJson: async (url) => {
      fetched.push(url)
      return usage
    },
  })(pi)
  /** @param {string} cwd */
  const ctx = (cwd) => ({
    cwd,
    model: { provider: 'kimi-coding', id: 'k3', baseUrl: 'https://kimi.test/coding/v1' },
    modelRegistry: {
      find: (/** @type {string} */ provider, /** @type {string} */ id) => ({ provider, id }),
      getApiKeyForProvider: async () => (keyless ? undefined : 'key'),
    },
  })
  /**
   * @param {string} name
   * @param {unknown} event
   * @param {string} [cwd]
   */
  const fire = (name, event, cwd = '/home/projects/app') => handlers[name]?.(event, ctx(cwd))
  /**
   * @param {string} provider
   * @param {string} errorMessage
   */
  const failed = (provider, errorMessage) => ({
    message: { role: 'assistant', provider, stopReason: 'error', errorMessage },
  })
  return { book, calls, fetched, fire, failed }
}

describe('falling back when a plan runs out of quota', () => {
  it("switches project work from Kimi to GLM-5.4 at High when Kimi's limit hits", async () => {
    const h = harness()
    await h.fire('message_end', h.failed('kimi-coding', KIMI_QUOTA))
    assert.deepEqual(h.calls, ['model zai-coding-cn/glm-5.4', 'thinking high'])
  })

  it('switches a conversation from GLM to Kimi K3 when the GLM limit hits', async () => {
    const h = harness()
    await h.fire('message_end', h.failed('zai-coding-cn', GLM_QUOTA), CONVERSATIONS)
    assert.deepEqual(h.calls, ['model kimi-coding/k3', 'thinking high'])
  })

  it('remembers when the plan is back, from the error', async () => {
    const h = harness()
    await h.fire('message_end', h.failed('zai-coding-cn', GLM_QUOTA))
    assert.equal(h.book.out()['zai-coding-cn'], Date.UTC(2026, 11, 6, 17, 15, 30))
  })

  it("asks Kimi's usage page when its error does not say", async () => {
    const reset = '2026-12-06T19:31:09Z'
    const h = harness({
      usage: { usages: { limit_5h: { used_ratio: 1, reset_time: reset } } },
    })
    await h.fire('message_end', h.failed('kimi-coding', KIMI_QUOTA))
    assert.deepEqual(h.fetched, ['https://kimi.test/coding/v1/usages'])
    assert.equal(h.book.out()['kimi-coding'], Date.parse(reset))
  })

  it('counts the plan out for half an hour when nothing says how long', async () => {
    const h = harness({ keyless: true })
    await h.fire('message_end', h.failed('kimi-coding', KIMI_QUOTA))
    assert.equal(h.book.out()['kimi-coding'], NOW + 30 * 60_000)
  })

  it('carries on in the same reply once the new model is set', async () => {
    const h = harness()
    await h.fire('message_end', h.failed('zai-coding-cn', GLM_QUOTA))
    const settle = await h.fire('agent_before_settle', { entries: [] })
    assert.equal(settle.continue, true)
    assert.equal(settle.entries.length, 1)
    assert.equal(settle.entries[0].type, 'custom_message')
    assert.equal(settle.entries[0].display, false)
    assert.match(settle.entries[0].content, /carry on/i)
  })

  it("adds nothing when pi's own retry already answered on the new model", async () => {
    const h = harness()
    await h.fire('message_end', h.failed('kimi-coding', KIMI_QUOTA))
    await h.fire('message_end', { message: { role: 'assistant', stopReason: 'stop' } })
    assert.equal(await h.fire('agent_before_settle', { entries: [] }), undefined)
  })

  it('carries on only once per switch', async () => {
    const h = harness()
    await h.fire('message_end', h.failed('zai-coding-cn', GLM_QUOTA))
    await h.fire('agent_before_settle', { entries: [] })
    assert.equal(await h.fire('agent_before_settle', { entries: [] }), undefined)
  })

  it('leaves other errors to the user', async () => {
    const h = harness()
    await h.fire('message_end', h.failed('kimi-coding', 'Provider finish_reason: content_filter'))
    assert.deepEqual(h.calls, [])
    assert.equal(await h.fire('agent_before_settle', { entries: [] }), undefined)
  })

  it('stays put when both plans are out', async () => {
    const h = harness()
    h.book.mark('zai-coding-cn', NOW + 3_600_000)
    await h.fire('message_end', h.failed('kimi-coding', KIMI_QUOTA))
    assert.deepEqual(h.calls, [])
  })
})

describe("Kimi's usage page", () => {
  it('names when the limit that ran out lifts', () => {
    const usage = {
      usages: {
        limit_5h: { used_ratio: 1, reset_time: '2026-12-06T19:31:09Z' },
        limit_month_total: { used_ratio: 0.1, reset_time: '2027-01-07T00:00:00Z' },
      },
    }
    assert.equal(kimiResetAt(usage), Date.parse('2026-12-06T19:31:09Z'))
  })

  it('takes the later lift when several limits ran out', () => {
    const usage = {
      usages: {
        limit_5h: { used_ratio: 1, reset_time: '2026-12-06T19:31:09Z' },
        limit_month_total: { used_ratio: 1, reset_time: '2027-01-07T00:00:00Z' },
      },
    }
    assert.equal(kimiResetAt(usage), Date.parse('2027-01-07T00:00:00Z'))
  })

  it('knows nothing from a page it cannot read', () => {
    assert.equal(kimiResetAt(null), null)
    assert.equal(kimiResetAt({ usages: { limit_5h: { used_ratio: 0.4 } } }), null)
  })
})
