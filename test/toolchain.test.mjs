import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

describe('toolchain wiring', () => {
  it('executes BDD specs from test/ under node:test', () => {
    assert.equal(2 + 2, 4)
  })
})
