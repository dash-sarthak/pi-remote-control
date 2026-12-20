import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readSse } from '../public/sse-reader.js'

/** Collect all frames an async iterable of chunks produces. */
const framesFrom = async (
  /** @type {Iterable<Uint8Array | string> | AsyncIterable<Uint8Array | string>} */ chunks,
) => {
  const frames = []
  for await (const frame of readSse(chunks)) frames.push(frame)
  return frames
}

describe('the server-sent event reader', () => {
  it('parses complete frames with event name and JSON data', async () => {
    const frames = await framesFrom(['event: delta\ndata: {"text":"he"}\n\n'])
    assert.deepEqual(frames, [{ event: 'delta', data: { text: 'he' } }])
  })

  it('reassembles frames split across chunk boundaries', async () => {
    const frames = await framesFrom([
      'event: delta\nda',
      'ta: {"text":"he"}\n',
      '\nevent: settled\ndata: {}\n\n',
    ])
    assert.deepEqual(frames, [
      { event: 'delta', data: { text: 'he' } },
      { event: 'settled', data: {} },
    ])
  })

  it('yields several frames carried by one chunk', async () => {
    const frames = await framesFrom([
      'event: delta\ndata: {"text":"a"}\n\nevent: delta\ndata: {"text":"b"}\n\n',
    ])
    assert.deepEqual(frames, [
      { event: 'delta', data: { text: 'a' } },
      { event: 'delta', data: { text: 'b' } },
    ])
  })

  it('skips comment lines used as keep-alives', async () => {
    const frames = await framesFrom([': ping\n\nevent: settled\ndata: {}\n\n'])
    assert.deepEqual(frames, [{ event: 'settled', data: {} }])
  })

  it('treats a data line without an event line as the default message event', async () => {
    const frames = await framesFrom(['data: {"ok":true}\n\n'])
    assert.deepEqual(frames, [{ event: 'message', data: { ok: true } }])
  })

  it('passes through frames whose data is not JSON as raw text', async () => {
    const frames = await framesFrom(['event: log\ndata: not json\n\n'])
    assert.deepEqual(frames, [{ event: 'log', data: 'not json' }])
  })
})
