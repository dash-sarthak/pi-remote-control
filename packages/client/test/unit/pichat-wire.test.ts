import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createThinkingTimer,
  modelInfo,
  thinkingLevelsOf,
  usageOf,
  wireEvent,
  wireMessage,
} from '../../src/index.js';

/**
 * Ported from PiChat's pi-serve specs (test/pi-sessions.test.mjs at the
 * UPSTREAM.txt commit): the same pi events and messages must give the same
 * PiChat wire, since PiChat's UI folds exactly that wire.
 */

describe('Given pi stream events', () => {
  it('when a reply streams, then they map to the PiChat wire shape, a thought timed at its end', () => {
    let at = 1_000;
    const time = createThinkingTimer(() => at);
    const seen: Record<string, unknown>[] = [];
    const feed = (event: Record<string, unknown>): void => {
      const wired = wireEvent(event);
      if (wired !== null) seen.push(...time(wired));
    };
    const partial = { role: 'assistant', content: [] };
    feed({ type: 'message_start', message: { role: 'user', content: 'hi' } });
    feed({ type: 'message_start', message: partial });
    feed({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'thinking_start', contentIndex: 0, partial },
    });
    feed({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'hm', partial },
    });
    at = 3_100;
    feed({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1, partial },
    });
    feed({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '{"', partial },
    });
    feed({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hm', thinkingSignature: 'x' },
          { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
        ],
        stopReason: 'toolUse',
        usage: {},
      },
    });
    feed({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: {} });
    feed({
      type: 'tool_execution_update',
      toolCallId: 't1',
      toolName: 'bash',
      args: {},
      partialResult: { content: [{ type: 'text', text: 'a' }] },
    });
    feed({
      type: 'tool_execution_end',
      toolCallId: 't1',
      toolName: 'bash',
      result: { content: [{ type: 'text', text: 'a\nb' }] },
      isError: false,
      durationMs: 9,
    });
    feed({ type: 'message_end', message: { role: 'toolResult', toolCallId: 't1', content: [] } });
    feed({ type: 'agent_settled', aborted: false });

    assert.deepEqual(seen, [
      { type: 'message_start' },
      { type: 'block_start', index: 0, kind: 'thinking' },
      { type: 'block_delta', index: 0, delta: 'hm' },
      { type: 'thinking_end', index: 0, durationMs: 2_100 },
      { type: 'block_start', index: 1, kind: 'toolCall' },
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', text: 'hm' },
            { type: 'toolCall', id: 't1', name: 'bash', args: { command: 'ls' } },
          ],
          stopReason: 'toolUse',
        },
      },
      { type: 'tool_start', id: 't1', name: 'bash', args: {} },
      { type: 'tool_update', id: 't1', output: 'a' },
      { type: 'tool_end', id: 't1', output: 'a\nb', isError: false, durationMs: 9 },
      { type: 'settled' },
    ]);
  });

  it('when a user message ends, then it streams as user_message, with its photos', () => {
    assert.deepEqual(
      wireEvent({
        type: 'message_end',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'also this' },
            { type: 'image', data: 'aGk', mimeType: 'image/png' },
          ],
        },
      }),
      {
        type: 'user_message',
        text: 'also this',
        images: [{ data: 'aGk', mimeType: 'image/png' }],
      },
    );
    assert.deepEqual(wireEvent({ type: 'message_end', message: { role: 'user', content: 'hi' } }), {
      type: 'user_message',
      text: 'hi',
    });
  });

  it('when the queue changes, then clients learn what waits, steering first', () => {
    assert.deepEqual(wireEvent({ type: 'queue_update', steering: ['a'], followUp: ['b'] }), {
      type: 'queue',
      messages: ['a', 'b'],
    });
  });

  it('when a tool hands back images or a file diff, then they travel with its end', () => {
    assert.deepEqual(
      wireEvent({
        type: 'tool_execution_end',
        toolCallId: 't1',
        result: {
          content: [
            { type: 'text', text: 'Screenshot' },
            { type: 'image', data: 'iVBOR', mimeType: 'image/png' },
          ],
          details: { diff: '-1 old\n+1 new' },
        },
        isError: false,
      }),
      {
        type: 'tool_end',
        id: 't1',
        output: 'Screenshot',
        isError: false,
        images: [{ data: 'iVBOR', mimeType: 'image/png' }],
        diff: '-1 old\n+1 new',
      },
    );
  });

  it('when a command of yours streams, then its output carries its id', () => {
    assert.deepEqual(
      wireEvent({
        type: 'bash_execution_start',
        id: 'b1',
        command: 'ls',
        excludeFromContext: true,
      }),
      { type: 'bash_start', id: 'b1', command: 'ls', excluded: true },
    );
    assert.deepEqual(
      wireEvent({
        type: 'bash_execution_end',
        id: 'b1',
        output: 'hi\n',
        exitCode: null,
        cancelled: true,
      }),
      { type: 'bash_end', id: 'b1', output: 'hi\n', exitCode: null, cancelled: true },
    );
    assert.deepEqual(wireEvent({ type: 'bash_execution_update', id: 'b1', delta: 'hi\n' }), {
      type: 'bash_output',
      id: 'b1',
      delta: 'hi\n',
    });
  });

  it('when the thinking level changes, then clients are told the new level', () => {
    assert.deepEqual(wireEvent({ type: 'thinking_level_changed', level: 'high' }), {
      type: 'thinking',
      level: 'high',
    });
  });

  it('when an event is one the UI does not render, then it maps to nothing', () => {
    assert.equal(wireEvent({ type: 'agent_start' }), null);
    assert.equal(wireEvent({ type: 'message_start', message: { role: 'toolResult' } }), null);
    assert.equal(wireEvent({ type: 'turn_end' }), null);
  });
});

describe('Given a thinking timer', () => {
  it('when a thought ends with its message, then the trailing thought is closed first', () => {
    let at = 0;
    const timer = createThinkingTimer(() => at);
    timer({ type: 'block_start', index: 0, kind: 'thinking' });
    timer({ type: 'block_delta', index: 0, delta: 'hm' });
    at = 4_200;
    assert.deepEqual(timer({ type: 'message_end', message: { role: 'assistant', content: [] } }), [
      { type: 'thinking_end', index: 0, durationMs: 4_200 },
      { type: 'message_end', message: { role: 'assistant', content: [] } },
    ]);
  });

  it('when a new message starts or the agent settles, then an open thought is closed', () => {
    let at = 0;
    const timer = createThinkingTimer(() => at);
    timer({ type: 'block_start', index: 0, kind: 'thinking' });
    at = 800;
    assert.deepEqual(timer({ type: 'message_start' }), [
      { type: 'thinking_end', index: 0, durationMs: 800 },
      { type: 'message_start' },
    ]);
    timer({ type: 'block_start', index: 0, kind: 'thinking' });
    at = 1_400;
    assert.deepEqual(timer({ type: 'settled' }), [
      { type: 'thinking_end', index: 0, durationMs: 600 },
      { type: 'settled' },
    ]);
  });

  it('when thoughts alternate with tools, then each is timed alone, never the gaps', () => {
    let at = 0;
    const timer = createThinkingTimer(() => at);
    timer({ type: 'block_start', index: 0, kind: 'thinking' });
    at = 1_000;
    timer({ type: 'block_start', index: 1, kind: 'toolCall' });
    at = 1_500;
    timer({ type: 'block_start', index: 2, kind: 'thinking' });
    at = 4_000;
    assert.deepEqual(timer({ type: 'message_end', message: {} })[0], {
      type: 'thinking_end',
      index: 2,
      durationMs: 2_500,
    });
  });

  it('when nothing is thinking, then events pass through untouched', () => {
    const timer = createThinkingTimer(() => 0);
    assert.deepEqual(timer({ type: 'block_delta', index: 0, delta: 'x' }), [
      { type: 'block_delta', index: 0, delta: 'x' },
    ]);
    assert.deepEqual(timer({ type: 'settled' }), [{ type: 'settled' }]);
  });
});

describe('Given stored pi messages', () => {
  it('when read, then thinking, tool calls, results and errors keep their wire shape', () => {
    const messages = [
      { role: 'system', content: 'ignored' },
      { role: 'user', content: 'list files' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'use ls' },
          { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
        ],
        stopReason: 'toolUse',
      },
      {
        role: 'toolResult',
        toolCallId: 't1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'a.txt' }],
        isError: false,
        durationMs: 70,
      },
      { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Operation aborted' },
    ];
    assert.deepEqual(messages.map(wireMessage), [
      null,
      { role: 'user', text: 'list files' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', text: 'use ls' },
          { type: 'toolCall', id: 't1', name: 'bash', args: { command: 'ls' } },
        ],
        stopReason: 'toolUse',
      },
      { role: 'toolResult', toolCallId: 't1', text: 'a.txt', isError: false, durationMs: 70 },
      { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Operation aborted' },
    ]);
  });

  it('when a user message holds blocks, then its text is flattened and only whole images kept', () => {
    assert.deepEqual(
      wireMessage({
        role: 'user',
        content: [
          { type: 'text', text: 'see this' },
          { type: 'image', data: 'aGk', mimeType: 'image/png' },
          { type: 'image', data: 'no-mime' },
          { type: 'image', mimeType: 'image/png' },
        ],
      }),
      { role: 'user', text: 'see this', images: [{ data: 'aGk', mimeType: 'image/png' }] },
    );
  });

  it('when a tool result carries a diff in its details, then the diff travels; otherwise none', () => {
    assert.deepEqual(
      wireMessage({
        role: 'toolResult',
        toolCallId: 't1',
        content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in a.js.' }],
        details: { diff: '-1 old\n+1 new', patch: '@@' },
        isError: false,
      }),
      {
        role: 'toolResult',
        toolCallId: 't1',
        text: 'Successfully replaced 1 block(s) in a.js.',
        isError: false,
        diff: '-1 old\n+1 new',
      },
    );
    const plain = wireMessage({
      role: 'toolResult',
      toolCallId: 't1',
      content: [{ type: 'text', text: 'ok' }],
      details: { width: 1 },
      isError: false,
    });
    assert.ok(plain !== null && !('diff' in plain));
  });

  it('when a command of yours is stored, then it keeps whether the model sees it', () => {
    const stored = {
      role: 'bashExecution',
      command: 'ls',
      output: 'a\n',
      exitCode: 0,
      cancelled: false,
      truncated: false,
      timestamp: 1,
      excludeFromContext: true,
    };
    assert.deepEqual(wireMessage(stored), {
      role: 'bash',
      command: 'ls',
      output: 'a\n',
      exitCode: 0,
      cancelled: false,
      excluded: true,
    });
    assert.deepEqual(
      wireMessage({ ...stored, exitCode: undefined, excludeFromContext: undefined }),
      {
        role: 'bash',
        command: 'ls',
        output: 'a\n',
        exitCode: null,
        cancelled: false,
        excluded: false,
      },
    );
  });
});

describe('Given a pi model', () => {
  const GLM_MAP = {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  };

  it('when it reasons with a level map, then only its mapped levels are offered, in pi order', () => {
    assert.deepEqual(thinkingLevelsOf({ reasoning: true, thinkingLevelMap: GLM_MAP }), [
      'low',
      'high',
      'max',
    ]);
  });

  it('when it reasons without a level map, then the base levels are offered', () => {
    assert.deepEqual(thinkingLevelsOf({ reasoning: true }), [
      'off',
      'minimal',
      'low',
      'medium',
      'high',
    ]);
  });

  it('when it cannot reason, then only off is offered', () => {
    assert.deepEqual(thinkingLevelsOf({ reasoning: false, thinkingLevelMap: GLM_MAP }), ['off']);
  });

  it('when mapped to the wire, then it carries its provider, id, name, inputs and levels', () => {
    assert.deepEqual(
      modelInfo({
        provider: 'zai-coding-cn',
        id: 'glm-5.3',
        name: 'GLM 5.3',
        input: ['text'],
        reasoning: true,
        thinkingLevelMap: GLM_MAP,
      }),
      {
        provider: 'zai-coding-cn',
        id: 'glm-5.3',
        name: 'GLM 5.3',
        input: ['text'],
        thinkingLevels: ['low', 'high', 'max'],
      },
    );
    assert.deepEqual(modelInfo({ provider: 'p', id: 'm' }), {
      provider: 'p',
      id: 'm',
      name: 'm',
      input: [],
      thinkingLevels: ['off'],
    });
    assert.equal(modelInfo(undefined), null);
  });
});

describe("Given pi's session stats", () => {
  const stats = {
    userMessages: 3,
    assistantMessages: 4,
    toolCalls: 5,
    tokens: { input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, total: 6600 },
    cost: 0.0123,
  };

  it('when mapped with context usage, then they form one compact usage shape', () => {
    assert.deepEqual(usageOf(stats, { tokens: 34_000, contextWindow: 200_000, percent: 17 }), {
      context: { tokens: 34_000, window: 200_000, percent: 17 },
      tokens: { input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, total: 6600 },
      cost: 0.0123,
      messages: { user: 3, assistant: 4 },
      toolCalls: 5,
    });
  });

  it('when pi has no context usage, such as right after compaction, then context is null', () => {
    assert.equal(usageOf(stats, undefined).context, null);
  });
});
