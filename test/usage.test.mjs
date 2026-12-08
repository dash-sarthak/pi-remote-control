import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { usageSummary } from '../public/usage.js'

const usage = {
  context: { tokens: 34_210, window: 200_000, percent: 17.1 },
  tokens: { input: 18_400, output: 2_310, cacheRead: 412_000, cacheWrite: 9_800, total: 442_510 },
  cost: 0.0123,
  messages: { user: 6, assistant: 6 },
  toolCalls: 14,
}

describe('the usage sheet', () => {
  it('leads with the context window on one line: use, window and percent', () => {
    const summary = usageSummary(usage)
    assert.equal(summary.percent, 17)
    assert.equal(summary.context, '34k of 200k')
  })

  it('folds the rest into four short rows, each pairing what belongs together', () => {
    assert.deepEqual(usageSummary(usage).rows, [
      ['Tokens', '18k in · 2.3k out'],
      ['Cache', '412k read · 9.8k write'],
      ['Turns', '6 messages · 14 tools'],
      ['Cost', '$0.012'],
    ])
  })

  it('says the context is not known yet before the first reply', () => {
    const summary = usageSummary({ ...usage, context: null })
    assert.equal(summary.percent, null)
    assert.equal(summary.context, 'Known after the next reply')
  })

  it('names a single message and tool without a plural', () => {
    const one = usageSummary({ ...usage, messages: { user: 1, assistant: 1 }, toolCalls: 1 })
    assert.deepEqual(one.rows[2], ['Turns', '1 message · 1 tool'])
  })
})
