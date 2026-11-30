import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createPiSessions } from '../src/pi-sessions.mjs'

/**
 * @typedef {Object} FakeAgentSession
 * @property {string} sessionId
 * @property {Array<{role: string, content: unknown}>} messages
 * @property {((event: any) => void) | null} listener
 * @property {(listener: (event: any) => void) => () => void} subscribe
 * @property {(text?: string) => Promise<void>} prompt
 * @property {() => Promise<void>} abort
 */

/**
 * @typedef {Object} FakePi
 * @property {string | null} createdCwd
 * @property {string | null} openedPath
 * @property {unknown} builtWith
 * @property {FakeAgentSession | null} lastSession
 * @property {{ create(cwd: string): Promise<FakeAgentSession>, list(cwd: string): Promise<Array<{id: string, name?: string, firstMessage: string, modified: Date, path: string, cwd?: string}>>, listAll(): Promise<Array<{id: string, path: string, name?: string, firstMessage: string, modified: Date, cwd?: string}>>, open(path: string): Promise<FakeAgentSession> }} SessionManager
 * @property {(opts: { sessionManager: unknown }) => Promise<{ session: FakeAgentSession }>} createAgentSession
 */

/**
 * A fake pi agent session that records its subscribed listener.
 * @param {string} sessionId
 * @param {Array<{role: string, content: unknown}>} messages
 * @returns {FakeAgentSession}
 */
const makeSession = (sessionId, messages) => {
  /** @type {((event: any) => void) | null} */
  let listener = null
  return {
    sessionId,
    messages,
    get listener() {
      return listener
    },
    subscribe(
      /** @type {(event: { type: string, assistantMessageEvent?: { type: string, delta?: string }, toolName?: string, agent_settled?: boolean }) => void} */ fn,
    ) {
      listener = fn
      return () => {
        listener = null
      }
    },
    async prompt() {},
    async abort() {},
  }
}

/**
 * A fake pi SDK module that records what the adapter calls.
 * @returns {FakePi}
 */
const makeFakePi = () => {
  /** @type {FakePi} */
  const fake = {
    createdCwd: null,
    openedPath: null,
    builtWith: null,
    lastSession: null,
    SessionManager: {
      async create(cwd) {
        fake.createdCwd = cwd
        return makeSession('fresh-1', [])
      },
      async list() {
        return [
          {
            id: 'a1',
            name: 'fix the login bug',
            firstMessage: 'help with auth',
            modified: new Date(1000),
            path: '/s/a1.jsonl',
          },
          {
            id: 'a2',
            firstMessage: 'unnamed session text',
            modified: new Date(2000),
            path: '/s/a2.jsonl',
          },
        ]
      },
      async listAll() {
        return [
          {
            id: 'a2',
            path: '/s/a2.jsonl',
            modified: new Date(2000),
            cwd: '/tmp/demo',
            firstMessage: 'unnamed session text',
          },
        ]
      },
      async open(path) {
        fake.openedPath = path
        return makeSession('opened-1', [])
      },
    },
    async createAgentSession({ sessionManager }) {
      fake.builtWith = sessionManager
      fake.lastSession = /** @type {FakeAgentSession} */ (sessionManager)
      return { session: fake.lastSession }
    },
  }
  return fake
}

describe('the pi sessions adapter', () => {
  it('lists sessions mapping pi session info to the wire shape', async () => {
    const port = createPiSessions(makeFakePi())
    assert.deepEqual(await port.list('/tmp/demo'), [
      { id: 'a1', title: 'fix the login bug', modified: 1000 },
      { id: 'a2', title: 'unnamed session text', modified: 2000 },
    ])
  })

  it('creates a session bound to a fresh pi session manager for the cwd', async () => {
    const pi = makeFakePi()
    const port = createPiSessions(pi)
    const handle = await port.create('/tmp/demo')
    assert.equal(pi.createdCwd, '/tmp/demo')
    assert.equal(handle.id, 'fresh-1')
  })

  it('opens a session by id through its path from the full listing', async () => {
    const pi = makeFakePi()
    const port = createPiSessions(pi)
    const handle = await port.open('a2')
    assert.equal(pi.openedPath, '/s/a2.jsonl')
    assert.equal(handle.id, 'opened-1')
  })

  it('forwards pi stream events in the pitalk wire shape', async () => {
    const pi = makeFakePi()
    const port = createPiSessions(pi)
    const handle = await port.open('a2')
    const seen = /** @type {any[]} */ ([])
    handle.subscribe((/** @type {any} */ event) => seen.push(event))
    const raw = /** @type {any} */ (pi.lastSession)
    const partial = { role: 'assistant', content: [] }
    raw.listener({ type: 'message_start', message: { role: 'user', content: 'hi' } })
    raw.listener({ type: 'message_start', message: partial })
    raw.listener({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'thinking_start', contentIndex: 0, partial },
    })
    raw.listener({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'hm', partial },
    })
    raw.listener({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1, partial },
    })
    raw.listener({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '{"', partial },
    })
    raw.listener({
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
    })
    raw.listener({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: {} })
    raw.listener({
      type: 'tool_execution_update',
      toolCallId: 't1',
      toolName: 'bash',
      args: {},
      partialResult: { content: [{ type: 'text', text: 'a' }] },
    })
    raw.listener({
      type: 'tool_execution_end',
      toolCallId: 't1',
      toolName: 'bash',
      result: { content: [{ type: 'text', text: 'a\nb' }] },
      isError: false,
      durationMs: 9,
    })
    raw.listener({
      type: 'message_end',
      message: { role: 'toolResult', toolCallId: 't1', content: [] },
    })
    raw.listener({ type: 'agent_settled', aborted: false })
    assert.deepEqual(seen, [
      { type: 'message_start' },
      { type: 'block_start', index: 0, kind: 'thinking' },
      { type: 'block_delta', index: 0, delta: 'hm' },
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
    ])
  })

  it('lists recent sessions across workspaces, newest first', async () => {
    const port = createPiSessions(makeFakePi())
    assert.deepEqual(await port.recent(5), [
      { id: 'a2', title: 'unnamed session text', modified: 2000, cwd: '/tmp/demo' },
    ])
  })

  it('returns the transcript in wire shape, keeping thinking, tool calls and results', async () => {
    const pi = makeFakePi()
    const port = createPiSessions(pi)
    pi.SessionManager.open = async () =>
      /** @type {any} */ (
        makeSession(
          'opened-1',
          /** @type {any[]} */ ([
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
            {
              role: 'assistant',
              content: [],
              stopReason: 'aborted',
              errorMessage: 'Operation aborted',
            },
          ]),
        )
      )
    const handle = await port.open('a2')
    assert.deepEqual(await handle.transcript(), [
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
    ])
  })

  it('flattens user messages whose content is a block array', async () => {
    const pi = makeFakePi()
    const port = createPiSessions(pi)
    pi.SessionManager.open = async () =>
      /** @type {any} */ (
        makeSession('opened-1', [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'why is the build red?' },
              { type: 'image', data: 'zzz' },
            ],
          },
        ])
      )
    const handle = await port.open('a2')
    assert.deepEqual(await handle.transcript(), [{ role: 'user', text: 'why is the build red?' }])
  })
})
