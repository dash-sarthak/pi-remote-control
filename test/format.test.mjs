import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { relativeTime } from '../public/format.js'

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
