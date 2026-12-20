import { describe, expect, it } from 'vitest';
import { historySince } from '../src/history/history-since.js';

const first = { role: 'user', content: 'Read notes.txt', timestamp: 1 };
const second = {
  role: 'assistant',
  content: [{ type: 'text', text: 'Done.' }],
  stopReason: 'stop',
};
const third = { role: 'user', content: 'And again', timestamp: 3 };

describe('Given the messages pi holds for a session', () => {
  it('when the phone holds nothing yet, then every message comes back with the mark of the whole history', () => {
    const answer = historySince([first, second], undefined);
    expect(answer).toEqual({
      from: 0,
      messages: [first, second],
      count: 2,
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
    });
  });

  it('when the phone holds a prefix pi still has, then only the messages after it come back', () => {
    const earlier = historySince([first, second], undefined);
    const answer = historySince([first, second, third], earlier);
    expect(answer.from).toBe(2);
    expect(answer.messages).toEqual([third]);
    expect(answer.count).toBe(3);
    expect(answer.fingerprint).toBe(historySince([first, second, third], undefined).fingerprint);
  });

  it('when the phone holds everything already, then no message comes back', () => {
    const earlier = historySince([first, second], undefined);
    expect(historySince([first, second], earlier)).toEqual({ ...earlier, from: 2, messages: [] });
  });

  it('when the messages the phone holds were rewritten, then every message comes back', () => {
    const earlier = historySince([first, second], undefined);
    const compacted = [{ role: 'user', content: 'Summary of the chat' }, third];
    expect(historySince(compacted, earlier)).toMatchObject({ from: 0, messages: compacted });
  });

  it('when the phone claims more messages than pi holds, then every message comes back', () => {
    const longer = historySince([first, second, third], undefined);
    expect(historySince([first, second], longer)).toMatchObject({ from: 0, count: 2 });
  });

  it('when pi reloads the same messages with their fields in another order, then the fingerprint is the same', () => {
    const reloaded = [
      { timestamp: 1, content: 'Read notes.txt', role: 'user' },
      { stopReason: 'stop', role: 'assistant', content: [{ text: 'Done.', type: 'text' }] },
    ];
    expect(historySince(reloaded, undefined).fingerprint).toBe(
      historySince([first, second], undefined).fingerprint,
    );
  });

  it('when the history is empty, then its mark is the empty mark', () => {
    expect(historySince([], undefined)).toEqual({
      from: 0,
      messages: [],
      count: 0,
      fingerprint: '',
    });
  });
});
