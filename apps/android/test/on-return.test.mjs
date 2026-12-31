import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { onReturn } from '../assets/platform.js'

describe('coming back to the app', () => {
  it('is told each time the page becomes visible, and not when it is hidden', () => {
    const page = Object.assign(new EventTarget(), {
      visibilityState: /** @type {DocumentVisibilityState} */ ('visible'),
    })
    let returns = 0
    onReturn(/** @type {any} */ (page), () => returns++)
    const seen = []
    for (const state of /** @type {const} */ (['hidden', 'visible', 'hidden', 'visible'])) {
      page.visibilityState = state
      page.dispatchEvent(new Event('visibilitychange'))
      seen.push(returns)
    }
    assert.deepEqual(seen, [0, 1, 1, 2])
  })
})
