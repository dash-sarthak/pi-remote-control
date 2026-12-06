import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createLongPress } from '../public/longpress.js'

/** A controllable clock: timers run only when the spec says so. */
const fakeTimers = () => {
  /** @type {Map<number, () => void>} */
  const pending = new Map()
  let next = 1
  return {
    pending,
    /** @param {() => void} task */
    schedule: (task) => {
      pending.set(next, task)
      return next++
    },
    /** @param {number} id */
    cancel: (id) => {
      pending.delete(id)
    },
    elapse: () => {
      const tasks = [...pending.values()]
      pending.clear()
      for (const task of tasks) task()
    },
  }
}

/** @param {ReturnType<typeof fakeTimers>} timers */
const pressWith = (timers) => {
  /** @type {string[]} */
  const fired = []
  const press = createLongPress({
    slop: 10,
    schedule: timers.schedule,
    cancel: timers.cancel,
    onPress: (target) => fired.push(target),
  })
  return { press, fired }
}

describe('the long-press gesture', () => {
  it('fires for the pressed target when the hold outlasts the delay', () => {
    const timers = fakeTimers()
    const { press, fired } = pressWith(timers)
    press.down('message-3', 100, 100)
    timers.elapse()
    assert.deepEqual(fired, ['message-3'])
  })

  it('does not fire when the finger lifts first', () => {
    const timers = fakeTimers()
    const { press, fired } = pressWith(timers)
    press.down('message-3', 100, 100)
    press.up()
    timers.elapse()
    assert.deepEqual(fired, [])
  })

  it('tolerates jitter within the slop', () => {
    const timers = fakeTimers()
    const { press, fired } = pressWith(timers)
    press.down('message-3', 100, 100)
    press.move(106, 107)
    timers.elapse()
    assert.deepEqual(fired, ['message-3'])
  })

  it('gives way to a scroll or drag beyond the slop', () => {
    const timers = fakeTimers()
    const { press, fired } = pressWith(timers)
    press.down('message-3', 100, 100)
    press.move(100, 115)
    timers.elapse()
    assert.deepEqual(fired, [])
  })

  it('swallows exactly the click that ends a long press', () => {
    const timers = fakeTimers()
    const { press } = pressWith(timers)
    press.down('recent-1', 0, 0)
    timers.elapse()
    press.up()
    assert.equal(press.takeClick(), false, 'the click after a long press must not act')
    assert.equal(press.takeClick(), true, 'later clicks act normally')
  })

  it('lets the click of an ordinary tap through', () => {
    const timers = fakeTimers()
    const { press } = pressWith(timers)
    press.down('recent-1', 0, 0)
    press.up()
    assert.equal(press.takeClick(), true)
  })

  it('forgets a swallowed click that never came once the next touch begins anywhere', () => {
    const timers = fakeTimers()
    const { press, fired } = pressWith(timers)
    press.down('recent-1', 0, 0)
    timers.elapse()
    press.up()
    press.down(null, 50, 50)
    timers.elapse()
    press.up()
    assert.equal(press.takeClick(), true, 'a touch outside any target still clears the swallow')
    assert.deepEqual(fired, ['recent-1'], 'a touch with no target never fires')
  })

  it('restarts cleanly when a new press begins before the old one ended', () => {
    const timers = fakeTimers()
    const { press, fired } = pressWith(timers)
    press.down('a', 0, 0)
    press.down('b', 0, 0)
    assert.equal(timers.pending.size, 1)
    timers.elapse()
    assert.deepEqual(fired, ['b'])
  })

  it('holds each target for its own delay', () => {
    /** @type {number[]} */
    const delays = []
    const press = createLongPress({
      slop: 10,
      delayOf: (/** @type {string} */ target) => (target === 'text' ? 550 : 450),
      schedule: (_task, ms) => delays.push(ms),
      cancel: () => {},
      onPress: () => {},
    })
    press.down('text', 0, 0)
    press.down('chat', 0, 0)
    assert.deepEqual(delays, [550, 450])
  })
})
