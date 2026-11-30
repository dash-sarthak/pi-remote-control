import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { sseFrame } from '../src/sse.mjs'

describe('server-sent event framing', () => {
  it('frames an event name with its JSON data and a blank-line terminator', () => {
    assert.equal(sseFrame('delta', { text: 'he' }), 'event: delta\ndata: {"text":"he"}\n\n')
  })
})
