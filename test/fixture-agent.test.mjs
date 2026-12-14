import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fixtureCallOf, startFixtureAgent } from '../public/fixture-agent.js'

/**
 * A sealed fixture's window as the agent sees it: messages arrive as
 * events, replies go to `parent.postMessage`.
 */
const fakePage = () => {
  /** @type {unknown[]} */
  const replies = []
  const parent = { postMessage: (/** @type {unknown} */ reply) => void replies.push(reply) }
  const page = Object.assign(new EventTarget(), {
    parent,
    document: {
      fonts: { ready: Promise.resolve() },
      documentElement: { style: { setProperty: () => {} } },
      querySelector: () => null,
    },
  })
  /**
   * @param {unknown} data
   * @param {unknown} source
   */
  const post = async (data, source = parent) => {
    const event = Object.assign(new Event('message'), { data, source })
    page.dispatchEvent(event)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  startFixtureAgent(/** @type {any} */ (page))
  return { replies, post }
}

describe('the fixture agent', () => {
  it("takes the host's calls: settle, insets, locate a target, run a script", () => {
    assert.deepEqual(fixtureCallOf({ pichatFixture: 1, op: 'ready' }), { id: 1, op: 'ready' })
    assert.deepEqual(
      fixtureCallOf({ pichatFixture: 2, op: 'insets', top: '24px', bottom: '0px' }),
      {
        id: 2,
        op: 'insets',
        top: '24px',
        bottom: '0px',
      },
    )
    assert.deepEqual(fixtureCallOf({ pichatFixture: 3, op: 'locate', target: 'composer' }), {
      id: 3,
      op: 'locate',
      target: 'composer',
    })
    assert.deepEqual(fixtureCallOf({ pichatFixture: 4, op: 'evaluate', source: 'return 1' }), {
      id: 4,
      op: 'evaluate',
      source: 'return 1',
    })
  })

  it('ignores every other message', () => {
    assert.equal(fixtureCallOf({ op: 'ready' }), null)
    assert.equal(fixtureCallOf({ pichatFixture: 1, op: 'fetch' }), null)
    assert.equal(
      fixtureCallOf({ pichatFixture: 1, op: 'evaluate', source: 'x'.repeat(4001) }),
      null,
    )
    assert.equal(fixtureCallOf('ready'), null)
  })

  it('runs a script and answers with what it returns, as JSON carries it', async () => {
    const { replies, post } = fakePage()
    await post({ pichatFixture: 7, op: 'evaluate', source: 'return { open: true, at: 2 }' })
    assert.deepEqual(replies, [{ pichatFixtureReply: 7, value: { open: true, at: 2 } }])
  })

  it('answers a script that throws with the error', async () => {
    const { replies, post } = fakePage()
    await post({ pichatFixture: 8, op: 'evaluate', source: 'throw new TypeError("x is null")' })
    assert.deepEqual(replies, [{ pichatFixtureReply: 8, error: 'TypeError: x is null' }])
  })

  it('answers only the frame hosting it', async () => {
    const { replies, post } = fakePage()
    await post({ pichatFixture: 9, op: 'ready' }, { postMessage: () => {} })
    assert.deepEqual(replies, [])
    await post({ pichatFixture: 9, op: 'ready' })
    assert.deepEqual(replies, [{ pichatFixtureReply: 9, value: true }])
  })
})
