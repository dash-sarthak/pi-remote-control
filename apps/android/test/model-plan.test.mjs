import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CHOICES,
  PLAN,
  choiceOf,
  defaultChoice,
  quotaHit,
  sameChoice,
} from '../assets/model-plan.js'

const MODES = /** @type {const} */ (['conversation', 'project'])

const GLM_QUOTA =
  '429: {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-07 01:15:30 重置。"}'

describe('model choices', () => {
  // Pi RC ranks GLM-5.3 Flash · Max first (owner decision 2026-12-19, assets/model-plan.js);
  // PiChat ranks GLM-5.4 · High first.
  it('offers GLM-5.3 Flash at Max first and GLM-5.4 at High second, in both modes', () => {
    for (const mode of MODES) {
      assert.deepEqual(
        CHOICES[mode].map((choice) => choice.label),
        ['GLM-5.3 Flash · Max', 'GLM-5.4 · High', 'GLM-5.4 · Medium', 'GLM-5.3 Flash · High'],
      )
    }
  })

  it('keeps a ranking of its own for conversations and for project work', () => {
    assert.deepEqual(Object.keys(CHOICES).sort(), ['conversation', 'project'])
    assert.notEqual(CHOICES.conversation, CHOICES.project)
  })

  it('never offers GLM-5.3, the dearest model on the plan', () => {
    for (const mode of MODES) {
      for (const choice of CHOICES[mode]) assert.notEqual(choice.model, 'glm-5.3')
    }
  })

  it('pairs every model with its effort, so there is no separate effort to pick', () => {
    for (const mode of MODES) {
      for (const choice of CHOICES[mode]) {
        assert.ok(['low', 'medium', 'high', 'max'].includes(choice.thinking), choice.label)
        assert.match(choice.label, / · (Low|Medium|High|Max)$/)
      }
    }
  })

  it('draws every choice on the one plan, so a spent quota leaves nowhere to go', () => {
    assert.equal(PLAN.provider, 'zai-coding-cn')
    for (const mode of MODES) {
      for (const choice of CHOICES[mode]) assert.equal(choice.provider, PLAN.provider)
    }
  })

  it('says what the lighter choice costs against the default, so the quota can be stretched on purpose', () => {
    const flash = CHOICES.project.find((choice) => choice.label === 'GLM-5.3 Flash · Max')
    assert.match(flash?.note ?? '', /¼ the quota of 5\.4 until 24 Dec, then ½/)
  })

  it('finds the choice a session is on, by mode, model and effort', () => {
    const on = choiceOf('project', { provider: 'zai-coding-cn', id: 'glm-5.4' }, 'medium')
    assert.equal(on?.label, 'GLM-5.4 · Medium')
    assert.equal(choiceOf('project', { provider: 'zai-coding-cn', id: 'glm-5.4' }, 'max'), null)
  })

  it('starts a new chat on the first choice of its mode', () => {
    assert.equal(defaultChoice('conversation').label, 'GLM-5.3 Flash · Max')
    assert.equal(defaultChoice('project').label, 'GLM-5.3 Flash · Max')
  })

  it('tells two choices apart only by provider, model and effort', () => {
    const [first, second] = CHOICES.project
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
