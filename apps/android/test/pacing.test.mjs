import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createPacer, releaseChars } from '../assets/pacing.js'

/**
 * A manual scheduler: timers collect in a queue and run only when told,
 * so specs decide when a tick fires.
 */
const clock = () => {
  /** @type {Array<{ task: () => void } | null>} */
  const tasks = []
  return {
    schedule: (/** @type {() => void} */ task) => {
      tasks.push({ task })
      return tasks.length
    },
    cancel: (/** @type {number} */ id) => {
      tasks[id - 1] = null
    },
    /** Run every scheduled task once, in order. */
    run: () => {
      const due = tasks.filter((task) => task !== null)
      tasks.length = 0
      for (const each of due) each.task()
    },
    /** How many timers are waiting. */
    get waiting() {
      return tasks.filter((task) => task !== null).length
    },
  }
}

/**
 * @param {number} index
 * @param {string} delta
 */
const delta = (index, delta) => ({ type: 'block_delta', index, delta })

const pacerOf = (overrides = {}) => {
  /** @type {any[]} */
  const out = []
  const time = clock()
  const pacer = createPacer({
    deliver: (/** @type {any} */ event) => out.push(event),
    schedule: time.schedule,
    cancel: time.cancel,
    ...overrides,
  })
  return { pacer, out, time }
}

describe('releaseChars', () => {
  it('holds a minimum flow so a thin stream never stalls', () => {
    assert.equal(releaseChars(3, 4, 6), 4)
  })
  it('grows with the backlog so a burst catches up', () => {
    assert.equal(releaseChars(600, 4, 6), 100)
  })
  it('releases everything small enough to fit the minimum', () => {
    assert.equal(releaseChars(4, 4, 6), 4)
  })
})

describe('the pacer', () => {
  it('spreads a burst across ticks instead of delivering it at once', () => {
    const { pacer, out, time } = pacerOf()
    pacer.push(delta(0, 'a'.repeat(100)))
    pacer.push(delta(0, 'b'.repeat(100)))
    assert.equal(out.length, 0)
    time.run()
    const first = out.reduce((sum, event) => sum + event.delta.length, 0)
    assert.ok(first < 200, `first tick delivered ${first} of 200`)
    while (pacer.pending() > 0) time.run()
    assert.equal(
      out.reduce((sum, event) => sum + event.delta.length, 0),
      200,
    )
  })

  it('keeps deltas in order and never splits across blocks', () => {
    const { pacer, out, time } = pacerOf({ perTick: 1 })
    pacer.push(delta(0, 'abc'))
    pacer.push(delta(1, 'xy'))
    while (pacer.pending() > 0) time.run()
    assert.deepEqual(
      out.map((event) => [event.index, event.delta]),
      [
        [0, 'a'],
        [0, 'b'],
        [0, 'c'],
        [1, 'x'],
        [1, 'y'],
      ],
    )
  })

  it('splits one delta across ticks and joins back to the original', () => {
    const { pacer, out, time } = pacerOf({ perTick: 2 })
    pacer.push(delta(0, 'abcdef'))
    time.run()
    assert.equal(out[0].delta, 'ab')
    while (pacer.pending() > 0) time.run()
    assert.equal(out.map((event) => event.delta).join(''), 'abcdef')
  })

  it('flushes the queue before a structural event, in order', () => {
    const { pacer, out, time } = pacerOf()
    pacer.push(delta(0, 'hello '))
    pacer.push({ type: 'message_end', message: { role: 'assistant', content: [] } })
    assert.deepEqual(
      out.map((event) => event.type),
      ['block_delta', 'message_end'],
    )
    assert.equal(out[0].delta, 'hello ')
    assert.equal(pacer.pending(), 0)
    assert.equal(time.waiting, 0)
  })

  it('flush delivers everything pending and stops the timer', () => {
    const { pacer, out, time } = pacerOf({ perTick: 1 })
    pacer.push(delta(0, 'abc'))
    pacer.flush()
    assert.deepEqual(
      out.map((event) => event.delta),
      ['abc'],
    )
    assert.equal(pacer.pending(), 0)
    assert.equal(time.waiting, 0)
    time.run()
    assert.equal(out.length, 1)
  })

  it('stops ticking once the queue drains, and restarts on the next burst', () => {
    const { pacer, time } = pacerOf({ perTick: 10 })
    pacer.push(delta(0, 'short'))
    time.run()
    assert.equal(pacer.pending(), 0)
    assert.equal(time.waiting, 0)
    pacer.push(delta(0, 'more'))
    assert.equal(time.waiting, 1)
  })

  it('delivers empty deltas through untouched, without queueing them', () => {
    const { pacer, out, time } = pacerOf()
    pacer.push(delta(0, ''))
    assert.deepEqual(out, [delta(0, '')])
    assert.equal(pacer.pending(), 0)
    assert.equal(time.waiting, 0)
  })
})
