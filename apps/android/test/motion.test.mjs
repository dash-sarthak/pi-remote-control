import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  composerMorphsHeight,
  createDisclosures,
  createEntrances,
  titleLands,
} from '../assets/motion.js'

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

describe('disclosure tracking', () => {
  it('reports a key that just opened as opening from the start', () => {
    const disclosures = createDisclosures({ duration: 300 })
    disclosures.frame([], 0)
    assert.deepEqual([...disclosures.frame(['a'], 1000)], [['a', { phase: 'opening', delay: 0 }]])
  })

  it('resumes an opening key on a rebuild with a negative delay', () => {
    const disclosures = createDisclosures({ duration: 300 })
    disclosures.frame([], 0)
    disclosures.frame(['a'], 1000)
    assert.deepEqual(
      [...disclosures.frame(['a'], 1100)],
      [['a', { phase: 'opening', delay: -100 }]],
    )
  })

  it('keeps reporting a key that just closed, so its content can animate out', () => {
    const disclosures = createDisclosures({ duration: 300 })
    disclosures.frame([], 0)
    disclosures.frame(['a'], 1000)
    assert.deepEqual([...disclosures.frame([], 2000)], [['a', { phase: 'closing', delay: 0 }]])
    assert.deepEqual([...disclosures.frame([], 2150)], [['a', { phase: 'closing', delay: -150 }]])
  })

  it('forgets a key once it has finished opening or closing', () => {
    const disclosures = createDisclosures({ duration: 300 })
    disclosures.frame([], 0)
    disclosures.frame(['a'], 1000)
    assert.deepEqual([...disclosures.frame(['a'], 1300)], [])
    disclosures.frame([], 2000)
    assert.deepEqual([...disclosures.frame([], 2300)], [])
  })

  it('opens a key again from the start when it reopens mid-close', () => {
    const disclosures = createDisclosures({ duration: 300 })
    disclosures.frame([], 0)
    disclosures.frame(['a'], 1000)
    disclosures.frame([], 2000)
    assert.deepEqual([...disclosures.frame(['a'], 2100)], [['a', { phase: 'opening', delay: 0 }]])
  })

  it('shows keys already open on the first frame without animating them', () => {
    const disclosures = createDisclosures({ duration: 300 })
    assert.deepEqual([...disclosures.frame(['a', 'b'], 1000)], [])
  })
})

describe('a chat name landing', () => {
  const raw = { session: 's1', title: 'reply with exactly one word: pong', named: false }

  it('lands when the open chat receives its name', () => {
    assert.equal(titleLands(raw, { session: 's1', title: 'Pong', named: true }), true)
  })

  it('lands again when a named chat is renamed', () => {
    const named = { session: 's1', title: 'Pong', named: true }
    assert.equal(titleLands(named, { session: 's1', title: 'Ping Pong', named: true }), true)
  })

  it('does not land when a different chat opens already named', () => {
    assert.equal(titleLands(raw, { session: 's2', title: 'Spain Visa', named: true }), false)
  })

  it('does not land for placeholder titles or unchanged names', () => {
    const home = { session: null, title: 'New chat', named: false }
    assert.equal(titleLands(home, { session: 's1', title: 'New chat', named: false }), false)
    assert.equal(titleLands(raw, { ...raw, title: 'something else' }), false)
    const named = { session: 's1', title: 'Pong', named: true }
    assert.equal(titleLands(named, named), false)
    assert.equal(titleLands(null, named), false)
  })
})

describe('the composer morph', () => {
  it('does not animate its height while the keyboard is opening or closing', () => {
    assert.equal(composerMorphsHeight(true), false)
  })

  it('animates its height for keyboard-free layout changes', () => {
    assert.equal(composerMorphsHeight(false), true)
  })
})
