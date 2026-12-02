import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { keyboardDismissed } from '../public/keyboard.js'

describe('noticing the keyboard go away', () => {
  it('reads a page that grows by a keyboard height as the keyboard closing', () => {
    assert.equal(keyboardDismissed(480, 820), true)
  })

  it('ignores small changes such as a suggestion strip', () => {
    assert.equal(keyboardDismissed(780, 820), false)
  })

  it('ignores the page shrinking, which is the keyboard opening', () => {
    assert.equal(keyboardDismissed(820, 480), false)
  })
})
