import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compactNumber, formatCost, relativeTime } from '../public/format.js'

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)

describe('relative time', () => {
  it('says now for under a minute', () => {
    assert.equal(relativeTime(NOW - 30_000, NOW), 'now')
  })

  it('counts minutes, hours and days', () => {
    assert.equal(relativeTime(NOW - 5 * 60_000, NOW), '5m')
    assert.equal(relativeTime(NOW - 3 * 3_600_000, NOW), '3h')
    assert.equal(relativeTime(NOW - 2 * 86_400_000, NOW), '2d')
  })

  it('falls back to weeks past seven days', () => {
    assert.equal(relativeTime(NOW - 15 * 86_400_000, NOW), '2w')
  })
})

describe('compact numbers', () => {
  it('keeps small counts exact and shortens large ones', () => {
    assert.equal(compactNumber(0), '0')
    assert.equal(compactNumber(850), '850')
    assert.equal(compactNumber(1234), '1.2k')
    assert.equal(compactNumber(34000), '34k')
    assert.equal(compactNumber(200000), '200k')
    assert.equal(compactNumber(1_250_000), '1.3M')
  })
})

describe('costs', () => {
  it('shows dollars with as many digits as a small amount needs', () => {
    assert.equal(formatCost(0), '$0')
    assert.equal(formatCost(0.42), '$0.42')
    assert.equal(formatCost(0.0123), '$0.012')
    assert.equal(formatCost(0.00004), '<$0.0001')
    assert.equal(formatCost(3.5), '$3.50')
  })
})
