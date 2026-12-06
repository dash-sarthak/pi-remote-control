import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CHOICES,
  choiceOf,
  defaultChoice,
  fallbackChoice,
  quotaHit,
  sameChoice,
} from '../public/model-plan.js'

const NOW = Date.UTC(2026, 11, 6, 16, 0, 0)

const KIMI_QUOTA =
  '429: {"message":"You\'ve reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.","type":"exceeded_current_quota_error"}'
const GLM_QUOTA =
  '429: {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-07 01:15:30 重置。"}'

describe('model choices', () => {
  it('pairs every model with its effort, so there is no separate effort to pick', () => {
    for (const mode of /** @type {const} */ (['conversation', 'project'])) {
      for (const choice of CHOICES[mode]) {
        assert.ok(['low', 'high', 'max'].includes(choice.thinking), choice.label)
        assert.match(choice.label, / · (Low|High|Max)$/)
      }
    }
  })

  it('ranks Kimi K3 first for project work and GLM-5.3 Flash at Max first for conversations', () => {
    assert.deepEqual(defaultChoice('project', {}, NOW), CHOICES.project[0])
    assert.equal(CHOICES.project[0]?.model, 'k3')
    assert.equal(CHOICES.conversation[0]?.label, 'GLM-5.3 Flash · Max')
  })

  it('offers GLM-5.3 Flash only at Max, the effort measured in real use', () => {
    for (const mode of /** @type {const} */ (['conversation', 'project'])) {
      const flash = CHOICES[mode].filter((choice) => choice.model === 'glm-5.3-flash')
      assert.deepEqual(
        flash.map((choice) => choice.thinking),
        ['max'],
      )
    }
  })

  it('moves a Kimi conversation to GLM-5.3 Flash at Max when Kimi runs out', () => {
    const to = fallbackChoice('conversation', { 'kimi-coding': NOW + 3_600_000 }, NOW)
    assert.equal(to?.label, 'GLM-5.3 Flash · Max')
  })

  it('offers both plans in both modes, so either can carry on when the other runs out', () => {
    for (const mode of /** @type {const} */ (['conversation', 'project'])) {
      const providers = new Set(CHOICES[mode].map((choice) => choice.provider))
      assert.deepEqual([...providers].sort(), ['kimi-coding', 'zai-coding-cn'])
    }
  })

  it('finds the choice a session is on, by model and effort', () => {
    const on = choiceOf('project', { provider: 'kimi-coding', id: 'k3' }, 'high')
    assert.equal(on?.label, 'Kimi K3 · High')
    assert.equal(choiceOf('project', { provider: 'kimi-coding', id: 'k3' }, 'low'), null)
  })

  it('tells two choices apart only by provider, model and effort', () => {
    const [first, second] = CHOICES.project
    assert.ok(first !== undefined && second !== undefined)
    assert.equal(sameChoice(first, { ...first }), true)
    assert.equal(sameChoice(first, second), false)
  })
})

describe('quota hits', () => {
  it("reads Kimi's 5-hour limit", () => {
    assert.deepEqual(quotaHit('kimi-coding', KIMI_QUOTA), { provider: 'kimi-coding', until: null })
  })

  it("reads GLM's usage limit and when it lifts, in Beijing time", () => {
    assert.deepEqual(quotaHit('zai-coding-cn', GLM_QUOTA), {
      provider: 'zai-coding-cn',
      until: Date.UTC(2026, 11, 6, 17, 15, 30),
    })
  })

  it('ignores a passing rate limit, a content filter and other errors', () => {
    assert.equal(quotaHit('kimi-coding', '429: Too many requests, slow down'), null)
    assert.equal(quotaHit('kimi-coding', 'Provider finish_reason: content_filter'), null)
    assert.equal(quotaHit('zai-coding-cn', 'Connection error.'), null)
  })
})

describe('falling back when a plan runs out', () => {
  it("moves project work from Kimi to GLM's best", () => {
    const to = fallbackChoice('project', { 'kimi-coding': NOW + 3_600_000 }, NOW)
    assert.equal(to?.provider, 'zai-coding-cn')
    assert.equal(to?.model, 'glm-5.4')
  })

  it('moves a conversation from GLM to Kimi', () => {
    const to = fallbackChoice('conversation', { 'zai-coding-cn': NOW + 3_600_000 }, NOW)
    assert.equal(to?.provider, 'kimi-coding')
  })

  it('has nowhere to go when both plans are out', () => {
    const from = CHOICES.project[0]
    assert.ok(from !== undefined)
    const out = { 'kimi-coding': NOW + 1, 'zai-coding-cn': NOW + 1 }
    assert.equal(fallbackChoice('project', out, NOW), null)
  })

  it('counts a plan whose limit has lifted as back', () => {
    assert.equal(defaultChoice('project', { 'kimi-coding': NOW - 1 }, NOW).provider, 'kimi-coding')
  })

  it('starts new chats on the best choice whose plan is not out', () => {
    assert.equal(defaultChoice('project', { 'kimi-coding': NOW + 1 }, NOW).model, 'glm-5.4')
  })

  it('still starts on the top choice when every plan is out', () => {
    const out = { 'kimi-coding': NOW + 1, 'zai-coding-cn': NOW + 1 }
    assert.deepEqual(defaultChoice('project', out, NOW), CHOICES.project[0])
  })
})
