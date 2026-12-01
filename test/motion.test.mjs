import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createEntrances } from '../public/motion.js'

describe('entrance tracking', () => {
  it('starts a key that first appears at the beginning of its entrance', () => {
    const entrances = createEntrances({ duration: 300, burst: 2 })
    assert.deepEqual([...entrances.frame(['a'], 1000)], [['a', 0]])
  })

  it('resumes a rebuilt key mid-entrance with a negative delay', () => {
    const entrances = createEntrances({ duration: 300, burst: 2 })
    entrances.frame(['a'], 1000)
    assert.deepEqual([...entrances.frame(['a'], 1120)], [['a', -120]])
  })

  it('stops reporting a key once its entrance is over', () => {
    const entrances = createEntrances({ duration: 300, burst: 2 })
    entrances.frame(['a'], 1000)
    assert.deepEqual([...entrances.frame(['a'], 1300)], [])
  })

  it('animates only the keys that are new, not the ones already shown', () => {
    const entrances = createEntrances({ duration: 300, burst: 2 })
    entrances.frame(['a', 'b'], 1000)
    assert.deepEqual([...entrances.frame(['a', 'b', 'c'], 2000)], [['c', 0]])
  })

  it('settles a burst of new keys silently, like a history load or replay', () => {
    const entrances = createEntrances({ duration: 300, burst: 2 })
    assert.deepEqual([...entrances.frame(['a', 'b', 'c'], 1000)], [])
    assert.deepEqual([...entrances.frame(['a', 'b', 'c', 'd'], 1010)], [['d', 0]])
  })

  it('animates a key again after it left and came back', () => {
    const entrances = createEntrances({ duration: 300, burst: 2 })
    entrances.frame(['row'], 1000)
    entrances.frame([], 2000)
    assert.deepEqual([...entrances.frame(['row'], 3000)], [['row', 0]])
  })
})
