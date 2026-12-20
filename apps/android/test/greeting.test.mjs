import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { greeting, greetingHolder } from '../assets/greeting.js'

const at = (/** @type {number} */ h, /** @type {number} */ m = 0) => new Date(2026, 0, 1, h, m)

describe('the time greeting', () => {
  it('greets the morning before noon', () => {
    assert.equal(greeting(at(5)).length > 0, true)
    assert.equal(greeting(at(9, 41)).length > 0, true)
  })

  it('never greets the same way twice in a row', () => {
    let previous = greeting(at(9))
    for (let i = 0; i < 20; i++) {
      const current = greeting(at(9))
      assert.notEqual(current, previous)
      previous = current
    }
  })

  it('fits the part of the day', () => {
    assert.match(greeting(at(3)), /night/i)
    assert.match(greeting(at(23, 30)), /night/i)
    assert.match(greeting(at(8)), /morning/i)
    assert.match(greeting(at(14)), /afternoon/i)
    assert.match(greeting(at(19)), /evening/i)
  })
})

describe('the held greeting', () => {
  it('picks a line on the first home render', () => {
    const held = greetingHolder()
    assert.notEqual(held(true, at(19)), '')
  })

  it('holds the same line across renders while the home screen stays up', () => {
    const held = greetingHolder()
    const first = held(true, at(19))
    for (let i = 0; i < 50; i++) {
      assert.equal(held(true, at(19)), first)
    }
  })

  it('re-rolls when the home screen reappears after being away', () => {
    const held = greetingHolder()
    const seen = new Set([held(true, at(19))])
    held(false, at(19))
    let reRolled = false
    for (let i = 0; i < 20 && !reRolled; i++) {
      reRolled = !seen.has(held(true, at(19)))
    }
    assert.equal(reRolled, true)
  })

  it('shows nothing while the home screen is away', () => {
    const held = greetingHolder()
    assert.equal(held(false, at(19)), '')
  })
})
