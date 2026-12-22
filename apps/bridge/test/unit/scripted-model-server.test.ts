import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { startScriptedModelServer, type ScriptedModelServer } from '../support/index.js';
import { untilEqual } from '../support/wait.js';

let server: ScriptedModelServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** Posts one chat-completion request and returns the response's body reader. */
async function complete(
  subject: ScriptedModelServer,
): Promise<ReadableStreamDefaultReader<Uint8Array>> {
  const response = await fetch(`${subject.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'scripted', messages: [], stream: true }),
  });
  if (response.body === null) throw new Error('no body');
  return response.body.getReader();
}

/** The `delta.content` fragments in a chunk of streamed SSE text. */
function contentsOf(text: string): string[] {
  return text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: {'))
    .map(
      (frame) =>
        (JSON.parse(frame.slice('data: '.length)) as { choices: { delta: { content?: string } }[] })
          .choices[0]?.delta.content,
    )
    .filter((content): content is string => content !== undefined && content !== '');
}

/** Reads until the stream ends, decoding everything it carried. */
async function readAll(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
}

describe('Given a scripted text turn that holds after its first fragment', () => {
  it('when a request arrives, then only the first fragment streams until release, then the rest', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['one ', 'two'], holdAfter: 1 }] });
    const reader = await complete(server);

    let seen = '';
    const decoder = new TextDecoder();
    while (!contentsOf(seen).includes('one ')) {
      const { value } = await reader.read();
      seen += decoder.decode(value, { stream: true });
    }
    await untilEqual(() => server?.holding(), 1);
    assert.deepEqual(contentsOf(seen), ['one ']);

    server.release();
    seen += await readAll(reader);
    assert.deepEqual(contentsOf(seen), ['one ', 'two']);
    assert.equal(seen.endsWith('data: [DONE]\n\n'), true);
    assert.equal(server.holding(), 0);
  });
});

describe('Given a scripted text turn without a hold', () => {
  it('when a request arrives, then every fragment streams at once', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['a', 'b'] }] });
    assert.deepEqual(contentsOf(await readAll(await complete(server))), ['a', 'b']);
    assert.equal(server.holding(), 0);
  });
});

describe('Given a server that has already answered', () => {
  it('when reset with a new script, then the next request gets that script’s first turn and the counters start over', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['first'] }, { text: ['second'] }] });
    assert.deepEqual(contentsOf(await readAll(await complete(server))), ['first']);
    assert.deepEqual(contentsOf(await readAll(await complete(server))), ['second']);
    assert.equal(server.requestCount(), 2);

    server.reset(['fresh']);

    assert.equal(server.requestCount(), 0);
    assert.deepEqual(server.requestBodies(), []);
    assert.deepEqual(contentsOf(await readAll(await complete(server))), ['fresh']);
  });

  it('when reset while a reply is held, then the hold is dropped and a later release streams nothing', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['one ', 'two'], holdAfter: 1 }] });
    const reader = await complete(server);
    await untilEqual(() => server?.holding(), 1);

    server.reset(['next']);

    assert.equal(server.holding(), 0);
    server.release();
    assert.equal(server.holding(), 0);
    await reader.cancel();
  });
});
