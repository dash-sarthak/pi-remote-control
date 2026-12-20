import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { unbrickingLines } from '../src/session-repair.mjs'

/** A session file as pi writes it: one JSON document per line. */
const LINES = [
  JSON.stringify({ type: 'session', id: 's1', cwd: '/c', timestamp: '2026-12-15T02:11:54.774Z' }),
  JSON.stringify({
    type: 'message',
    id: 'm1',
    parentId: 's1',
    timestamp: '2026-12-15T02:12:00.000Z',
    message: {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
      ],
      timestamp: 1,
    },
  }),
  JSON.stringify({
    type: 'message',
    id: 'm2',
    parentId: 'm1',
    timestamp: '2026-12-15T02:12:05.000Z',
    message: {
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'read',
      content: [
        { type: 'text', text: 'a sheet' },
        { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' },
      ],
      isError: false,
      timestamp: 2,
    },
  }),
  JSON.stringify({
    type: 'message',
    id: 'm3',
    parentId: 'm2',
    timestamp: '2026-12-15T02:12:09.000Z',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'the sheet shows' }],
      stopReason: 'error',
      errorMessage: '400: {"code":"1301"}',
      timestamp: 3,
    },
  }),
  JSON.stringify({ type: 'model_change', id: 'm4', provider: 'zai-coding-cn', modelId: 'glm-5.4' }),
]

describe('unbricking a session file', () => {
  it('replaces every picture with a note, line for line, and leaves the rest as it was', () => {
    const { lines, replaced } = unbrickingLines(LINES)
    assert.equal(replaced, 2)
    assert.equal(lines.length, LINES.length)
    assert.equal(lines[0] ?? '', LINES[0] ?? '')
    assert.equal(lines[3] ?? '', LINES[3] ?? '')
    assert.equal(lines[4] ?? '', LINES[4] ?? '')
    const user = JSON.parse(lines[1] ?? '')
    assert.deepEqual(user.message.content, [
      { type: 'text', text: 'look' },
      {
        type: 'text',
        text: '[picture removed 2026-12-15: the provider’s safety filter refused the request that carried it, code 1301; it would have refused every later turn]',
      },
    ])
    assert.equal(user.id, 'm1')
    const tool = JSON.parse(lines[2] ?? '')
    assert.equal(tool.message.content[1].type, 'text')
    assert.equal(tool.message.toolName, 'read')
    assert.deepEqual(unbrickingLines([LINES[0] ?? '', LINES[3] ?? '']), {
      lines: [LINES[0] ?? '', LINES[3] ?? ''],
      replaced: 0,
    })
  })

  it('leaves a line it cannot read alone', () => {
    const { lines, replaced } = unbrickingLines(['not json', LINES[1] ?? ''])
    assert.equal(lines[0] ?? '', 'not json')
    assert.equal(replaced, 1)
  })
})
