import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JsonlDecoder, encodeJsonl } from '../../src/pi-rpc/jsonl.js';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Feeds every chunk to a fresh decoder and returns everything it produced, including at end of stream. */
function decodeAll(chunks: readonly Uint8Array[]): ReturnType<JsonlDecoder['push']> {
  const decoder = new JsonlDecoder();
  return [...chunks.flatMap((chunk) => decoder.push(chunk)), ...decoder.end()];
}

describe('JSONL framing of the pi RPC byte stream', () => {
  it('yields one record per LF-terminated line', () => {
    assert.deepEqual(decodeAll([bytes('{"a":1}\n{"b":2}\n')]), [
      { kind: 'record', value: { a: 1 } },
      { kind: 'record', value: { b: 2 } },
    ]);
  });

  it('accepts CRLF line endings', () => {
    assert.deepEqual(decodeAll([bytes('{"a":1}\r\n')]), [{ kind: 'record', value: { a: 1 } }]);
  });

  it('keeps U+2028 and U+2029 inside a string as part of the record', () => {
    const text = 'line\u2028separator\u2029paragraph';
    assert.deepEqual(decodeAll([bytes(`${JSON.stringify({ text })}\n`)]), [
      { kind: 'record', value: { text } },
    ]);
  });

  it('reassembles a record split across chunks, including mid-way through a multi-byte character', () => {
    const encoded = bytes('{"emoji":"📱"}\n');
    const splitInsideEmoji = 12;
    assert.deepEqual(
      decodeAll([encoded.slice(0, splitInsideEmoji), encoded.slice(splitInsideEmoji)]),
      [{ kind: 'record', value: { emoji: '📱' } }],
    );
  });

  it('ignores blank lines', () => {
    assert.deepEqual(decodeAll([bytes('\n\r\n{"a":1}\n\n')]), [
      { kind: 'record', value: { a: 1 } },
    ]);
  });

  it('reports a line that is not JSON as malformed and keeps decoding the next line', () => {
    const [malformed, record] = decodeAll([bytes('not json\n{"a":1}\n')]);
    assert.ok(malformed?.kind === 'malformed', 'the first frame is malformed');
    assert.equal(malformed.line, 'not json');
    assert.match(malformed.reason, /JSON/);
    assert.deepEqual(record, { kind: 'record', value: { a: 1 } });
  });

  it('reports bytes left without a trailing LF at end of stream as a truncated record', () => {
    assert.deepEqual(decodeAll([bytes('{"a":1}\n{"b":')]), [
      { kind: 'record', value: { a: 1 } },
      {
        kind: 'malformed',
        line: '{"b":',
        reason: 'stream ended before the record was terminated by LF',
      },
    ]);
  });

  it('encodes a command as exactly one LF-terminated line, escaping U+2028 so no reader can split it', () => {
    const line = encodeJsonl({ type: 'prompt', message: 'a\nb\u2028c' });
    assert.equal(line, '{"type":"prompt","message":"a\\nb\\u2028c"}\n');
    assert.deepEqual(decodeAll([bytes(line)]), [
      { kind: 'record', value: { type: 'prompt', message: 'a\nb\u2028c' } },
    ]);
  });
});
