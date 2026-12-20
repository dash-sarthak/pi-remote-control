import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { launchPlan } from '../assets/launch.js'

describe('Given the app comes back after Android stopped it in the background', () => {
  it('when the person had a chat open with a draft, then that chat and the draft come back', () => {
    assert.deepEqual(launchPlan('resumed', { chat: 'c1', draft: 'half a thought' }), {
      chat: 'c1',
      draft: 'half a thought',
    })
  })

  it('when the person was on New Chat, then New Chat comes back, with its draft', () => {
    assert.deepEqual(launchPlan('resumed', { chat: null, draft: 'hello' }), {
      chat: null,
      draft: 'hello',
    })
  })
})

describe('Given the person opens the app after closing it', () => {
  it('when a chat was open before, then New Chat shows, empty, and nothing comes back', () => {
    assert.deepEqual(launchPlan('fresh', { chat: 'c1', draft: 'half a thought' }), {
      chat: null,
      draft: '',
    })
  })

  it('when the shell does not say how it launched, then it counts as opened fresh', () => {
    assert.deepEqual(launchPlan(undefined, { chat: 'c1', draft: 'x' }), { chat: null, draft: '' })
  })
})
