import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CHOICES, PLAN, choiceOf, quotaHit, sameChoice } from '../public/model-plan.js'

const GLM_QUOTA =
  '429: {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-07 01:15:30 重置。"}'

describe('model choices', () => {
  it('offers GLM-5.4 at High first, then GLM-5.3 at High, then GLM-5.3 Flash at Max', () => {
    assert.deepEqual(
      CHOICES.map((choice) => choice.label),
      ['GLM-5.4 · High', 'GLM-5.3 · High', 'GLM-5.3 Flash · Max'],
    )
  })

  it('pairs every model with its effort, so there is no separate effort to pick', () => {
    for (const choice of CHOICES) {
      assert.ok(['low', 'high', 'max'].includes(choice.thinking), choice.label)
      assert.match(choice.label, / · (Low|High|Max)$/)
    }
  })

  it('draws every choice on the one plan, so a spent quota leaves nowhere to go', () => {
    assert.equal(PLAN.provider, 'zai-coding-cn')
    for (const choice of CHOICES) assert.equal(choice.provider, PLAN.provider)
  })

  it('says what each choice costs against the default, so the quota can be stretched on purpose', () => {
    const [, second, third] = CHOICES
    assert.match(second?.note ?? '', /1\.5× the quota of 5\.4/)
    assert.match(third?.note ?? '', /¼ the quota of 5\.4/)
  })

  it('warns that a text-only choice cannot see photos', () => {
    const [, second] = CHOICES
    assert.equal(second?.model, 'glm-5.3')
    assert.match(second.note, /text only/)
  })

  it('finds the choice a session is on, by model and effort', () => {
    const on = choiceOf({ provider: 'zai-coding-cn', id: 'glm-5.4' }, 'high')
    assert.equal(on?.label, 'GLM-5.4 · High')
    assert.equal(choiceOf({ provider: 'zai-coding-cn', id: 'glm-5.4' }, 'max'), null)
  })

  it('tells two choices apart only by provider, model and effort', () => {
    const [first, second] = CHOICES
    assert.ok(first !== undefined && second !== undefined)
    assert.equal(sameChoice(first, { ...first }), true)
    assert.equal(sameChoice(first, second), false)
  })
})

describe('quota hits', () => {
  it("reads GLM's usage limit and when it lifts, in Beijing time", () => {
    assert.deepEqual(quotaHit('zai-coding-cn', GLM_QUOTA), {
      provider: 'zai-coding-cn',
      until: Date.UTC(2026, 11, 6, 17, 15, 30),
    })
  })

  it('ignores a passing rate limit, a content filter and other errors', () => {
    assert.equal(quotaHit('zai-coding-cn', '429: Too many requests, slow down'), null)
    assert.equal(quotaHit('zai-coding-cn', 'Provider finish_reason: content_filter'), null)
    assert.equal(quotaHit('zai-coding-cn', 'Connection error.'), null)
  })
})
