import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fieldToRelease, keyboardDismissed } from '../assets/keyboard.js'

describe('letting go of a field when its keyboard closes', () => {
  const composer = { name: 'composer' }
  const search = { name: 'search' }
  const fields = [composer, search]

  it('releases the search field as well as the chat box, so the tabs come back', () => {
    assert.equal(fieldToRelease(480, 820, search, fields), search)
    assert.equal(fieldToRelease(480, 820, composer, fields), composer)
  })

  it('keeps a field that is not one of the typing fields', () => {
    assert.equal(fieldToRelease(480, 820, { name: 'other' }, fields), null)
  })

  it('keeps the field while the keyboard stays', () => {
    assert.equal(fieldToRelease(780, 820, search, fields), null)
  })
})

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
