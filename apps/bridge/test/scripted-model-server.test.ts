import { afterEach, describe, expect, it } from 'vitest';
import { startScriptedModelServer, type ScriptedModelServer } from './support/index.js';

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
    await expect.poll(() => server?.holding()).toBe(1);
    expect(contentsOf(seen)).toEqual(['one ']);

    server.release();
    seen += await readAll(reader);
    expect(contentsOf(seen)).toEqual(['one ', 'two']);
    expect(seen.endsWith('data: [DONE]\n\n')).toBe(true);
    expect(server.holding()).toBe(0);
  });
});

describe('Given a scripted text turn without a hold', () => {
  it('when a request arrives, then every fragment streams at once', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['a', 'b'] }] });
    expect(contentsOf(await readAll(await complete(server)))).toEqual(['a', 'b']);
    expect(server.holding()).toBe(0);
  });
});

describe('Given a server that has already answered', () => {
  it('when reset with a new script, then the next request gets that script’s first turn and the counters start over', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['first'] }, { text: ['second'] }] });
    expect(contentsOf(await readAll(await complete(server)))).toEqual(['first']);
    expect(contentsOf(await readAll(await complete(server)))).toEqual(['second']);
    expect(server.requestCount()).toBe(2);

    server.reset(['fresh']);

    expect(server.requestCount()).toBe(0);
    expect(server.requestBodies()).toEqual([]);
    expect(contentsOf(await readAll(await complete(server)))).toEqual(['fresh']);
  });

  it('when reset while a reply is held, then the hold is dropped and a later release streams nothing', async () => {
    server = await startScriptedModelServer({ turns: [{ text: ['one ', 'two'], holdAfter: 1 }] });
    const reader = await complete(server);
    await expect.poll(() => server?.holding()).toBe(1);

    server.reset(['next']);

    expect(server.holding()).toBe(0);
    server.release();
    expect(server.holding()).toBe(0);
    await reader.cancel();
  });
});
