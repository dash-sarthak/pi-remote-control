import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PiEvent } from '@pirc/protocol';
import {
  applyEvent,
  EMPTY_TRANSCRIPT,
  transcriptFromMessages,
  type Transcript,
} from '../../src/index.js';
import { assertMatches } from '../support/match.js';

/** Applies `events` in order to `start`. */
function play(events: readonly PiEvent[], start: Transcript = EMPTY_TRANSCRIPT): Transcript {
  return events.reduce(applyEvent, start);
}

const user = (text: string) => ({ role: 'user', content: text, timestamp: 1 });
const assistant = (content: unknown[], extra: Record<string, unknown> = {}) => ({
  role: 'assistant',
  content,
  model: 'scripted-model',
  stopReason: 'stop',
  timestamp: 2,
  ...extra,
});
const update = (assistantMessageEvent: Record<string, unknown>): PiEvent => ({
  type: 'message_update',
  assistantMessageEvent,
});

describe('Given messages from get_messages', () => {
  it('when they are read, then system messages are skipped and tool results fill their tool calls', () => {
    const transcript = transcriptFromMessages([
      { role: 'system', content: '', timestamp: 0 },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'List files' },
          { type: 'image', data: 'x', mimeType: 'image/png' },
        ],
        timestamp: 1,
      },
      assistant(
        [
          { type: 'thinking', thinking: 'I should run ls' },
          { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } },
        ],
        { stopReason: 'toolUse' },
      ),
      {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'a.txt\n' }],
        isError: false,
        timestamp: 3,
      },
      assistant([{ type: 'text', text: 'One file.' }]),
      { role: 'compactionSummary', summary: 'Earlier work', tokensBefore: 10, timestamp: 4 },
      { role: 'someFutureRole', timestamp: 5 },
    ]);
    assert.deepEqual(transcript, {
      items: [
        { kind: 'user', key: 'i1', text: 'List files', images: 1 },
        {
          kind: 'assistant',
          key: 'i2',
          streaming: false,
          stopReason: 'toolUse',
          model: 'scripted-model',
          blocks: [
            { kind: 'thinking', text: 'I should run ls', redacted: false },
            {
              kind: 'tool',
              id: 'c1',
              name: 'bash',
              args: { command: 'ls' },
              argsText: '{"command":"ls"}',
              status: 'done',
              output: 'a.txt\n',
            },
          ],
        },
        {
          kind: 'assistant',
          key: 'i3',
          streaming: false,
          stopReason: 'stop',
          model: 'scripted-model',
          blocks: [{ kind: 'text', text: 'One file.' }],
        },
        { kind: 'notice', key: 'i4', text: 'Earlier work' },
      ],
      running: false,
      queue: { steering: [], followUp: [] },
      nextKey: 5,
    });
  });

  it('when a tool result is an error, then the tool call is marked error', () => {
    const transcript = transcriptFromMessages([
      assistant([{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }], {
        stopReason: 'toolUse',
      }),
      {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'boom' }],
        isError: true,
        timestamp: 3,
      },
    ]);
    assertMatches(transcript.items[0], { blocks: [{ status: 'error', output: 'boom' }] });
  });

  it('when the input is not an array, then the transcript is empty', () => {
    assert.deepEqual(transcriptFromMessages({ nope: true }), EMPTY_TRANSCRIPT);
  });
});

describe('Given a stream of pi events', () => {
  it('when a reply streams, then text grows delta by delta and message_end makes it final', () => {
    const started = play([
      { type: 'agent_start' },
      { type: 'message_start', message: user('Hi') },
      { type: 'message_end', message: user('Hi') },
      { type: 'message_start', message: assistant([], { stopReason: 'pending' }) },
      update({ type: 'text_start', contentIndex: 0 }),
      update({ type: 'text_delta', contentIndex: 0, delta: 'Hel' }),
      update({ type: 'text_delta', contentIndex: 0, delta: 'lo' }),
    ]);
    assert.equal(started.running, true);
    assert.deepEqual(started.items, [
      { kind: 'user', key: 'i1', text: 'Hi', images: 0 },
      {
        kind: 'assistant',
        key: 'i2',
        streaming: true,
        stopReason: 'pending',
        model: 'scripted-model',
        blocks: [{ kind: 'text', text: 'Hello' }],
      },
    ]);

    const finished = play(
      [
        { type: 'message_end', message: assistant([{ type: 'text', text: 'Hello!' }]) },
        { type: 'agent_settled', aborted: false },
      ],
      started,
    );
    assert.equal(finished.running, false);
    assert.deepEqual(finished.items[1], {
      kind: 'assistant',
      key: 'i2',
      streaming: false,
      stopReason: 'stop',
      model: 'scripted-model',
      blocks: [{ kind: 'text', text: 'Hello!' }],
    });
  });

  it('when thinking and a tool call stream, then each has its own block and the tool runs to done', () => {
    const transcript = play([
      { type: 'message_start', message: assistant([], { stopReason: 'pending' }) },
      update({ type: 'thinking_start', contentIndex: 0 }),
      update({ type: 'thinking_delta', contentIndex: 0, delta: 'Let me look' }),
      update({ type: 'toolcall_start', contentIndex: 1, id: 'c9', toolName: 'read' }),
      update({ type: 'toolcall_delta', contentIndex: 1, delta: '{"path":' }),
      update({ type: 'toolcall_delta', contentIndex: 1, delta: '"a.txt"}' }),
    ]);
    assertMatches(transcript.items[0], {
      blocks: [
        { kind: 'thinking', text: 'Let me look', redacted: false },
        {
          kind: 'tool',
          id: 'c9',
          name: 'read',
          args: undefined,
          argsText: '{"path":"a.txt"}',
          status: 'pending',
          output: '',
        },
      ],
    });

    const ran = play(
      [
        update({
          type: 'toolcall_end',
          contentIndex: 1,
          toolCall: { type: 'toolCall', id: 'c9', name: 'read', arguments: { path: 'a.txt' } },
        }),
        {
          type: 'tool_execution_start',
          toolCallId: 'c9',
          toolName: 'read',
          args: { path: 'a.txt' },
        },
        {
          type: 'tool_execution_update',
          toolCallId: 'c9',
          toolName: 'read',
          args: {},
          partialResult: { content: [{ type: 'text', text: 'par' }] },
        },
      ],
      transcript,
    );
    assertMatches(ran.items[0], {
      blocks: [{}, { args: { path: 'a.txt' }, status: 'running', output: 'par' }],
    });

    const done = play(
      [
        {
          type: 'tool_execution_end',
          toolCallId: 'c9',
          toolName: 'read',
          result: { content: [{ type: 'text', text: 'partial and more' }] },
          isError: false,
        },
      ],
      ran,
    );
    assertMatches(done.items[0], {
      blocks: [{}, { status: 'done', output: 'partial and more' }],
    });
  });

  it('when updates arrive without a message_start (joined mid-reply), then the reply is still shown', () => {
    const transcript = play([
      update({ type: 'text_delta', contentIndex: 0, delta: 'tail of a reply' }),
    ]);
    assert.deepEqual(transcript.items, [
      {
        kind: 'assistant',
        key: 'i1',
        streaming: true,
        stopReason: 'pending',
        blocks: [{ kind: 'text', text: 'tail of a reply' }],
      },
    ]);
  });

  it('when the reply fails, then the error message is kept on the item', () => {
    const transcript = play([
      { type: 'message_start', message: assistant([], { stopReason: 'pending' }) },
      {
        type: 'message_end',
        message: assistant([], { stopReason: 'error', errorMessage: '529 overloaded' }),
      },
    ]);
    assertMatches(transcript.items[0], {
      streaming: false,
      stopReason: 'error',
      errorMessage: '529 overloaded',
    });
  });

  it('when the queue changes, then the transcript carries the pending steering and follow-ups', () => {
    const transcript = play([
      { type: 'queue_update', steering: ['go left'], followUp: ['then summarise'] },
    ]);
    assert.deepEqual(transcript.queue, { steering: ['go left'], followUp: ['then summarise'] });
  });

  it('when events are unknown or malformed, then the transcript is unchanged', () => {
    const before = play([{ type: 'message_start', message: user('Hi') }]);
    const after = play(
      [
        { type: 'compaction_start', reason: 'threshold' },
        { type: 'message_start' },
        { type: 'message_update', assistantMessageEvent: 'nonsense' },
        { type: 'tool_execution_end', toolCallId: 'unknown-call', result: {} },
        { type: 'queue_update', steering: 'not a list' },
      ],
      before,
    );
    assert.deepEqual(after, before);
  });
});
