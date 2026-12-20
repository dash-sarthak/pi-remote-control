import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createFrameBatch } from '../assets/frame.js'

/** @typedef {{ n: number }} Frame */

describe('frame batching', () => {
  it('renders the newest state once for many pushes in a frame', () => {
    /** @type {Frame[]} */
    const rendered = []
    /** @type {Array<() => void>} */
    const tasks = []
    const batch = createFrameBatch(
      (state) => rendered.push(state),
      (task) => tasks.push(task),
    )
    batch.push({ n: 1 })
    batch.push({ n: 2 })
    batch.push({ n: 3 })
    assert.deepEqual(rendered, [])
    for (const task of tasks) task()
    assert.deepEqual(rendered, [{ n: 3 }])
    assert.equal(tasks.length, 1)
  })

  it('schedules a fresh frame for pushes after a flush', () => {
    /** @type {Array<() => void>} */
    const tasks = []
    const batch = createFrameBatch(
      () => {},
      (task) => tasks.push(task),
    )
    batch.push({ n: 1 })
    for (const task of tasks) task()
    batch.push({ n: 2 })
    assert.equal(tasks.length, 2)
  })

  it('folds an updater over the latest state and returns it', () => {
    /** @type {Frame[]} */
    const rendered = []
    /** @type {Array<() => void>} */
    const tasks = []
    const batch = createFrameBatch(
      (state) => rendered.push(state),
      (task) => tasks.push(task),
    )
    assert.deepEqual(batch.push({ n: 1 }), { n: 1 })
    assert.deepEqual(
      batch.push((/** @type {Frame} */ state) => ({ n: state.n + 1 })),
      { n: 2 },
    )
    for (const task of tasks) task()
    assert.deepEqual(rendered, [{ n: 2 }])
  })

  it('folds an updater over the state that survived the last flush', () => {
    /** @type {Frame[]} */
    const rendered = []
    /** @type {Array<() => void>} */
    const tasks = []
    const batch = createFrameBatch(
      (state) => rendered.push(state),
      (task) => tasks.push(task),
    )
    batch.push({ n: 1 })
    for (const task of tasks) task()
    assert.deepEqual(
      batch.push((/** @type {Frame} */ state) => ({ n: state.n + 1 })),
      { n: 2 },
    )
    for (const task of tasks) task()
    assert.deepEqual(rendered, [{ n: 1 }, { n: 2 }])
  })

  it('refuses an updater before any state was pushed', () => {
    const batch = createFrameBatch(
      () => {},
      () => {},
    )
    assert.throws(() => batch.push(() => ({ n: 1 })), TypeError)
  })
})
