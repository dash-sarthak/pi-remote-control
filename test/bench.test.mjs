import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { benchRequestOf, gesturePoints, runBench, touchEvents } from '../public/bench.js'

const ID = '3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f'

/**
 * Fake bench hands on a fake clock: every call is recorded with the time it happened.
 *
 * @param {(source: string) => Promise<unknown>} [evaluate]
 */
const fakeHands = (evaluate = async () => undefined) => {
  let now = 0
  /** @type {string[]} */
  const calls = []
  return {
    calls,
    deps: {
      touch: (/** @type {string} */ kind, /** @type {number} */ x, /** @type {number} */ y) =>
        void calls.push(`${now} touch ${kind} ${x},${y}`),
      frame: (/** @type {string} */ label) => void calls.push(`${now} frame ${label}`),
      sleep: async (/** @type {number} */ ms) => {
        now += ms
      },
      evaluate: async (/** @type {string} */ source) => {
        calls.push(`${now} run`)
        return evaluate(source)
      },
    },
  }
}

describe('a test bench request', () => {
  it('takes a plan for the real app or a named fixture', () => {
    const steps = [
      {
        touch: [
          [10, 20, 0],
          [60, 22, 16],
        ],
        film: true,
      },
      { wait: 300 },
      { frame: 'open' },
      { run: 'return 1' },
    ]
    assert.deepEqual(benchRequestOf({ id: ID, page: 'app', steps }), { id: ID, page: 'app', steps })
    assert.deepEqual(benchRequestOf({ id: ID, page: 'drawer', steps: [{ wait: 1 }] }), {
      id: ID,
      page: 'drawer',
      steps: [{ wait: 1 }],
    })
  })

  it('refuses ids and page names that could reach past their place in a url or script', () => {
    const steps = [{ wait: 1 }]
    assert.equal(benchRequestOf({ id: "x'); alert(1); ('", page: 'app', steps }), null)
    assert.equal(benchRequestOf({ id: ID, page: '../../index', steps }), null)
    assert.equal(benchRequestOf('nonsense'), null)
  })

  it('refuses steps it cannot play: unknown kinds, broken paths, out-of-range numbers, no steps', () => {
    const plan = (/** @type {unknown[]} */ steps) => benchRequestOf({ id: ID, page: 'app', steps })
    assert.equal(plan([]), null)
    assert.equal(plan([{ swipe: 1 }]), null)
    assert.equal(plan([{ touch: [[10, 20, 0]] }]), null)
    assert.equal(
      plan([
        {
          touch: [
            [10, 20, 0],
            [10, 'a', 5],
          ],
        },
      ]),
      null,
    )
    assert.equal(
      plan([
        {
          touch: [
            [10, 20, 0],
            [10, 20, -5],
          ],
        },
      ]),
      null,
    )
    assert.equal(plan([{ wait: 60_000 }]), null)
    assert.equal(plan([{ run: 42 }]), null)
    assert.equal(plan(Array.from({ length: 61 }, () => ({ wait: 1 }))), null)
  })
})

describe("a bench touch's path", () => {
  it('goes down at its first point, moves through the rest on their delays, and lifts at the last', () => {
    assert.deepEqual(
      touchEvents([
        [10, 20, 0],
        [30, 21, 16],
        [60, 22, 20],
      ]),
      [
        { kind: 'down', x: 10, y: 20, at: 0 },
        { kind: 'move', x: 30, y: 21, at: 16 },
        { kind: 'move', x: 60, y: 22, at: 36 },
        { kind: 'up', x: 60, y: 22, at: 36 },
      ],
    )
  })
})

describe('playing a bench plan', () => {
  it('plays a touch on its own timing', async () => {
    const { calls, deps } = fakeHands()
    await runBench(
      [
        {
          touch: [
            [10, 20, 0],
            [30, 21, 16],
            [60, 22, 20],
          ],
        },
      ],
      deps,
    )
    assert.deepEqual(calls, [
      '0 touch down 10,20',
      '16 touch move 30,21',
      '36 touch move 60,22',
      '36 touch up 60,22',
    ])
  })

  it('films a touch: a frame every 100 ms from its start until 400 ms after it lifts', async () => {
    const { calls, deps } = fakeHands()
    await runBench(
      [
        {
          touch: [
            [10, 20, 0],
            [60, 20, 150],
          ],
          film: true,
        },
      ],
      deps,
    )
    assert.deepEqual(calls, [
      '0 touch down 10,20',
      '0 frame 1 +0ms',
      '100 frame 1 +100ms',
      '150 touch move 60,20',
      '150 touch up 60,20',
      '200 frame 1 +200ms',
      '300 frame 1 +300ms',
      '400 frame 1 +400ms',
      '500 frame 1 +500ms',
    ])
  })

  it('waits, takes labelled frames, and logs what each step did', async () => {
    const { calls, deps } = fakeHands(async () => ({ open: true }))
    const log = await runBench([{ wait: 250 }, { frame: 'drawer open' }, { run: 'return 1' }], deps)
    assert.deepEqual(calls, ['250 frame drawer open', '250 run'])
    assert.deepEqual(log, [
      { step: 1, did: 'wait 250ms' },
      { step: 2, did: 'frame "drawer open"' },
      { step: 3, did: 'run', value: { open: true } },
    ])
  })

  it('logs a script that throws and plays on', async () => {
    const { deps } = fakeHands(async () => {
      throw new Error('no .drawer')
    })
    const log = await runBench([{ run: 'boom' }, { wait: 1 }], deps)
    assert.deepEqual(log, [
      { step: 1, did: 'run', error: 'Error: no .drawer' },
      { step: 2, did: 'wait 1ms' },
    ])
  })

  it('logs what a script returns as JSON, describing values JSON cannot carry', async () => {
    /** @type {Record<string, unknown>} */
    const node = { nodeName: 'DIV' }
    node.self = node
    const { deps } = fakeHands(async () => node)
    const [entry] = await runBench([{ run: 'return el' }], deps)
    assert.equal(typeof entry?.value, 'string')
  })
})

describe('gesture and action steps in a bench request', () => {
  const plan = (/** @type {unknown[]} */ steps) => benchRequestOf({ id: ID, page: 'app', steps })

  it('takes taps, holds, drags and swipes on named surfaces, segments and labelled controls', () => {
    const steps = [
      { tap: 'composer' },
      { tap: { surface: 'pick-strip', label: 'Copy' } },
      { hold: { surface: 'transcript', at: [0.5, 0.4] }, ms: 600 },
      { drag: { on: { segment: 3 }, dx: 120, dy: 0, ms: 300, holdMs: 450 }, film: true },
      { swipe: { on: 'drawer', dir: 'left' } },
    ]
    assert.deepEqual(plan(steps), { id: ID, page: 'app', steps })
  })

  it('takes setup actions: open a chat, go home, set the drawer', () => {
    const steps = [{ act: { chat: 'r1' } }, { act: { home: true } }, { act: { drawer: 'open' } }]
    assert.deepEqual(plan(steps), { id: ID, page: 'app', steps })
  })

  it('refuses gestures and actions it cannot play', () => {
    assert.equal(plan([{ tap: 'bad name!' }]), null, 'surface names stay url- and selector-safe')
    assert.equal(plan([{ tap: { surface: 'x', at: [2, 0.5] } }]), null, 'at stays inside 0–1')
    assert.equal(plan([{ hold: 'transcript', ms: 60_000 }]), null)
    assert.equal(plan([{ drag: { on: 'transcript', dx: 1e9, dy: 0 } }]), null)
    assert.equal(plan([{ swipe: { on: 'drawer', dir: 'sideways' } }]), null)
    assert.equal(plan([{ act: { send: 'hello' } }]), null, 'no sending from the bench')
    assert.equal(plan([{ act: { drawer: 'ajar' } }]), null)
  })
})

describe('compiling a gesture to a touch path', () => {
  const rect = { x: 100, y: 200, w: 200, h: 80 }
  const viewport = { w: 400, h: 800 }

  it('a tap goes down and up at the surface’s centre', () => {
    assert.deepEqual(gesturePoints({ tap: 'composer' }, rect, viewport), [
      [200, 240, 0],
      [200, 240, 50],
    ])
  })

  it('a target may name a point inside its surface, as ratios', () => {
    assert.deepEqual(gesturePoints({ tap: { surface: 'x', at: [0, 0.5] } }, rect, viewport), [
      [100, 240, 0],
      [100, 240, 50],
    ])
  })

  it('a hold holds still for its milliseconds, 500 by default', () => {
    assert.deepEqual(gesturePoints({ hold: 'transcript' }, rect, viewport), [
      [200, 240, 0],
      [200, 240, 500],
    ])
    assert.deepEqual(gesturePoints({ hold: 'transcript', ms: 700 }, rect, viewport), [
      [200, 240, 0],
      [200, 240, 700],
    ])
  })

  it('a drag holds, then moves in even steps over its milliseconds', () => {
    assert.deepEqual(
      gesturePoints(
        { drag: { on: 'transcript', dx: 80, dy: 0, ms: 240, holdMs: 400 } },
        rect,
        viewport,
      ),
      [
        [200, 240, 0],
        [200, 240, 400],
        [210, 240, 30],
        [220, 240, 30],
        [230, 240, 30],
        [240, 240, 30],
        [250, 240, 30],
        [260, 240, 30],
        [270, 240, 30],
        [280, 240, 30],
      ],
    )
  })

  it('a swipe flings fast in its direction, staying on screen', () => {
    assert.deepEqual(gesturePoints({ swipe: { on: 'transcript', dir: 'up' } }, rect, viewport), [
      [200, 240, 0],
      [200, 194, 40],
      [200, 148, 40],
      [200, 102, 40],
      [200, 56, 40],
      [200, 10, 40],
    ])
  })
})

describe('playing gestures and actions', () => {
  /**
   * Fake hands that know one surface and one viewport.
   * @param {boolean} found whether the surface is on screen
   */
  const gestureHands = (found = true) => {
    const { calls, deps } = fakeHands()
    return {
      calls,
      deps: {
        ...deps,
        locate: async (/** @type {unknown} */ target) => {
          calls.push(`locate ${JSON.stringify(target)}`)
          return found ? { x: 100, y: 200, w: 200, h: 80 } : null
        },
        viewport: () => ({ w: 400, h: 800 }),
        act: async (/** @type {unknown} */ what) => {
          calls.push(`act ${JSON.stringify(what)}`)
          return 'done'
        },
      },
    }
  }

  it('locates a tap’s surface and plays the touch there', async () => {
    const { calls, deps } = gestureHands()
    const log = await runBench([{ tap: 'composer' }], deps)
    assert.deepEqual(calls, [
      'locate "composer"',
      '0 touch down 200,240',
      '50 touch move 200,240',
      '50 touch up 200,240',
    ])
    assert.equal(log[0]?.did, 'tap composer (2 points over 50ms)')
  })

  it('logs a gesture whose surface is not on screen and plays on', async () => {
    const { deps } = gestureHands(false)
    const log = await runBench([{ tap: 'pick-strip' }, { wait: 1 }], deps)
    assert.deepEqual(log, [
      { step: 1, did: 'tap pick-strip', error: 'no such surface on screen' },
      { step: 2, did: 'wait 1ms' },
    ])
  })

  it('plays an action through the page and logs what it did', async () => {
    const { calls, deps } = gestureHands()
    const log = await runBench([{ act: { chat: 'r1' } }], deps)
    assert.deepEqual(calls, ['act {"chat":"r1"}'])
    assert.deepEqual(log, [{ step: 1, did: 'act {"chat":"r1"}', value: 'done' }])
  })
})
