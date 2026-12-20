import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createBenchTool } from '../src/bench-tool.mjs'

/** A minimal stand-in for the TypeBox module. */
const type = {
  /** @param {Record<string, unknown>} properties */
  Object: (properties) => ({ type: 'object', properties }),
  /** @param {Record<string, unknown>} [opts] */
  String: (opts) => ({ type: 'string', ...opts }),
  /**
   * @param {unknown} items
   * @param {Record<string, unknown>} [opts]
   */
  Array: (items, opts) => ({ type: 'array', items, ...opts }),
  Unknown: () => ({}),
}

/**
 * A tool over a fake broker that records plans and answers with `answer`.
 *
 * @param {(plan: { page: string, steps: unknown[] }) => Promise<{ log: unknown, sheet: Buffer | null }>} answer
 */
const toolWith = (answer) => {
  /** @type {Array<{ page: string, steps: unknown[] }>} */
  const plans = []
  const tool = createBenchTool({
    type,
    captures: {
      bench: (plan) => {
        plans.push(plan)
        return answer(plan)
      },
    },
  })
  /** @param {Record<string, unknown>} params */
  const run = (params) => tool.execute('call-1', params, undefined, undefined, undefined)
  return { tool, plans, run }
}

describe('the test_app tool', () => {
  it('hands the plan to the app and answers with the log and the contact sheet', async () => {
    const { plans, run } = toolWith(async () => ({
      log: [
        { step: 1, did: 'touch 3 points over 36ms, filmed 5 frames' },
        { step: 2, did: 'run', value: { open: true } },
        { step: 3, did: 'run', error: 'TypeError: x is null' },
        { step: 4, did: 'run' },
      ],
      sheet: Buffer.from('sheet'),
    }))
    const steps = [
      {
        touch: [
          [10, 20, 0],
          [60, 20, 16],
        ],
        film: true,
      },
      { run: 'return 1' },
    ]
    const result = await run({ page: 'drawer', steps })
    assert.deepEqual(plans, [{ page: 'drawer', steps }])
    assert.equal(result.isError, undefined)
    assert.deepEqual(result.content, [
      {
        type: 'text',
        text: [
          'Test run on "drawer":',
          '1. touch 3 points over 36ms, filmed 5 frames',
          '2. run → {"open":true}',
          '3. run failed: TypeError: x is null',
          '4. run',
          'Contact sheet of the frames attached, in order, left to right then down.',
        ].join('\n'),
      },
      { type: 'image', data: Buffer.from('sheet').toString('base64'), mimeType: 'image/png' },
    ])
  })

  it('attaches no image when the run took no frames', async () => {
    const { run } = toolWith(async () => ({ log: [{ step: 1, did: 'wait 10ms' }], sheet: null }))
    const result = await run({ page: 'drawer', steps: [{ wait: 10 }] })
    assert.deepEqual(result.content, [
      { type: 'text', text: 'Test run on "drawer":\n1. wait 10ms' },
    ])
  })

  it('reports a run the app could not finish as a tool error', async () => {
    const { run } = toolWith(async () => {
      throw new Error('PiChat is not open on the phone')
    })
    const result = await run({ page: 'drawer', steps: [{ wait: 1 }] })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result.content), /not open/)
  })

  it('refuses a plan without a page or steps before asking the app', async () => {
    const { plans, run } = toolWith(async () => ({ log: [], sheet: null }))
    assert.equal((await run({ page: 'drawer', steps: [] })).isError, true)
    assert.equal((await run({ steps: [{ wait: 1 }] })).isError, true)
    assert.deepEqual(plans, [])
  })

  it('refuses the real app before asking it: the model tests fixtures only, never conversations', async () => {
    const { plans, run } = toolWith(async () => ({ log: [], sheet: null }))
    const result = await run({ page: 'app', steps: [{ wait: 1 }] })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result.content), /fixture/)
    assert.deepEqual(plans, [])
  })

  it('teaches the plan format and when to reach for it', () => {
    const { tool } = toolWith(async () => ({ log: [], sheet: null }))
    assert.equal(tool.name, 'test_app')
    for (const part of ['touch', 'film', 'wait', 'frame', 'run', 'fixture']) {
      assert.match(tool.description, new RegExp(part))
    }
    for (const part of ['read-only', '"app"']) {
      assert.doesNotMatch(tool.description, new RegExp(part))
    }
  })
})
