import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, describe, it } from 'node:test'
import {
  createPiSessions,
  createThinkingTimer,
  thinkingLevelsOf,
  usageOf,
  wireEvent,
  wireMessage,
} from '../src/pi-sessions.mjs'
import { TITLE_PROMPT } from '../src/titles.mjs'
import { NO_EDITORS_SCRIPT } from '../src/editorless.mjs'

/**
 * @typedef {Object} FakeAgentSession
 * @property {string} sessionId
 * @property {Array<{role: string, content: unknown}>} messages
 * @property {((event: any) => void) | null} listener
 * @property {(listener: (event: any) => void) => () => void} subscribe
 * @property {(text?: string, options?: unknown) => Promise<void>} prompt
 * @property {() => Promise<void>} abort
 * @property {unknown} [modelRuntime]
 * @property {unknown} [model]
 * @property {(model: unknown) => Promise<void>} [setModel]
 */

/**
 * @typedef {Object} FakePi
 * @property {string | null} createdCwd
 * @property {string | null} openedPath
 * @property {unknown} builtWith
 * @property {{ sessionManager: unknown, customTools?: unknown[] } | null} builtOpts
 * @property {FakeAgentSession | null} lastSession
 * @property {{ create(cwd: string): Promise<FakeAgentSession>, list(cwd: string): Promise<Array<{id: string, name?: string, firstMessage: string, modified: Date, path: string, cwd?: string}>>, listAll(): Promise<Array<{id: string, path: string, name?: string, firstMessage: string, modified: Date, cwd?: string}>>, open(path: string): Promise<FakeAgentSession> }} SessionManager
 * @property {(opts: { sessionManager: unknown }) => Promise<{ session: FakeAgentSession }>} createAgentSession
 * @property {((cwd: string, options?: { shellPath?: string }) => { name: string, shellPath?: string })} [createBashToolDefinition]
 * @property {((options?: { shellPath?: string }) => { exec: () => Promise<{ exitCode: number }> })} [createLocalBashOperations]
 * @property {new (runtime: unknown) => { find(provider: string, id: string): unknown, getAll(): unknown[] }} ModelRegistry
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
    builtOpts: null,
    lastSession: null,
    ModelRegistry: class {
      constructor(/** @type {unknown} */ runtime) {
        fake.builtWith = runtime
      }
      find() {
        return undefined
      }
      getAll() {
        return []
      }
    },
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
    async createAgentSession(opts) {
      fake.builtWith = opts.sessionManager
      fake.builtOpts = opts
      fake.lastSession = /** @type {FakeAgentSession} */ (opts.sessionManager)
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

  it('registers custom tools on freshly created sessions', async () => {
    const pi = makeFakePi()
    const tools = [{ name: 'web_search' }]
    await createPiSessions(pi, { customTools: tools }).create('/tmp/demo')
    assert.deepEqual(pi.builtOpts?.customTools, tools)
  })

  it('registers custom tools on resumed sessions', async () => {
    const pi = makeFakePi()
    const tools = [{ name: 'web_search' }]
    await createPiSessions(pi, { customTools: tools }).open('a2')
    assert.deepEqual(pi.builtOpts?.customTools, tools)
  })

  it('leaves custom tools unset when none are configured', async () => {
    const pi = makeFakePi()
    await createPiSessions(pi).create('/tmp/demo')
    assert.equal(pi.builtOpts?.customTools, undefined)
  })

  it('binds every session’s bash tool to the shell pi-serve resolved, ahead of the other tools', async () => {
    const pi = makeFakePi()
    /** @type {Array<[string, { shellPath?: string } | undefined]>} */
    const asked = []
    pi.createBashToolDefinition = (
      /** @type {string} */ cwd,
      /** @type {{ shellPath?: string } | undefined} */ options,
    ) => {
      asked.push([cwd, options])
      return { name: 'bash', ...options }
    }
    const port = createPiSessions(pi, {
      shellPath: '/data/data/com.termux/files/usr/bin/bash',
      customTools: [{ name: 'web_search' }],
    })
    await port.create('/tmp/demo')
    assert.deepEqual(asked, [
      ['/tmp/demo', { shellPath: '/data/data/com.termux/files/usr/bin/bash' }],
    ])
    const tools = /** @type {Array<{ name: string }>} */ (pi.builtOpts?.customTools)
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['bash', 'web_search'],
    )
    await port.open('a2')
    assert.equal(asked.length, 2)
  })

  it('runs the user’s own commands on the same shell', async () => {
    const pi = makeFakePi()
    /** @type {Array<{ shellPath?: string } | undefined>} */
    const locals = []
    pi.createLocalBashOperations = (/** @type {{ shellPath?: string } | undefined} */ options) => {
      locals.push(options)
      return { exec: async () => ({ exitCode: 0 }) }
    }
    pi.createBashToolDefinition = (
      /** @type {string} */ cwd,
      /** @type {{ shellPath?: string } | undefined} */ options,
    ) => ({ name: 'bash', cwd, ...options })
    const handle = await createPiSessions(pi, { shellPath: '/usr/bin/bash' }).create('/tmp/demo')
    assert.deepEqual(
      /** @type {Array<{ name: string }>} */ (pi.builtOpts?.customTools).map((tool) => tool.name),
      ['bash'],
    )
    /** @type {any} */
    const session = pi.lastSession
    session.executeBash = async () => ({ output: '', exitCode: 0, cancelled: false })
    await handle.bash('ls', 'bash-1', false)
    assert.deepEqual(locals, [{ shellPath: '/usr/bin/bash' }])
  })

  it('forwards pi stream events in the pichat wire shape', async () => {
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
    const thoughtEnd = seen.find((event) => event.type === 'thinking_end')
    assert.equal(thoughtEnd.index, 0)
    assert.ok(Number.isFinite(thoughtEnd.durationMs) && thoughtEnd.durationMs >= 0)
    assert.equal(seen.indexOf(thoughtEnd), 3)
    assert.deepEqual(
      seen.filter((event) => event.type !== 'thinking_end'),
      [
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
      ],
    )
  })

  describe('timing a thinking block', () => {
    it('measures a thought from its start to the next block starting', () => {
      let at = 1000
      const timer = createThinkingTimer(() => at)
      assert.deepEqual(timer({ type: 'block_start', index: 0, kind: 'thinking' }), [
        { type: 'block_start', index: 0, kind: 'thinking' },
      ])
      at = 3100
      assert.deepEqual(timer({ type: 'block_start', index: 1, kind: 'text' }), [
        { type: 'thinking_end', index: 0, durationMs: 2100 },
        { type: 'block_start', index: 1, kind: 'text' },
      ])
    })

    it('closes a trailing thought when its message ends', () => {
      let at = 0
      const timer = createThinkingTimer(() => at)
      timer({ type: 'block_start', index: 0, kind: 'thinking' })
      timer({ type: 'block_delta', index: 0, delta: 'hm' })
      at = 4200
      const out = timer({ type: 'message_end', message: { role: 'assistant', content: [] } })
      assert.deepEqual(out, [
        { type: 'thinking_end', index: 0, durationMs: 4200 },
        { type: 'message_end', message: { role: 'assistant', content: [] } },
      ])
    })

    it('closes a thought when a new message starts, so an abort cannot leave it open', () => {
      let at = 0
      const timer = createThinkingTimer(() => at)
      timer({ type: 'block_start', index: 0, kind: 'thinking' })
      at = 800
      assert.deepEqual(timer({ type: 'message_start' }), [
        { type: 'thinking_end', index: 0, durationMs: 800 },
        { type: 'message_start' },
      ])
    })

    it('times each thought in turn, never the gaps the tools take', () => {
      let at = 0
      const timer = createThinkingTimer(() => at)
      timer({ type: 'block_start', index: 0, kind: 'thinking' })
      at = 1000
      timer({ type: 'block_start', index: 1, kind: 'toolCall' })
      at = 1500
      timer({ type: 'block_start', index: 2, kind: 'thinking' })
      at = 4000
      const out = timer({ type: 'message_end', message: {} })
      assert.deepEqual(out[0], { type: 'thinking_end', index: 2, durationMs: 2500 })
    })

    it('closes a trailing thought when the agent settles without a message end', () => {
      let at = 0
      const timer = createThinkingTimer(() => at)
      timer({ type: 'block_start', index: 0, kind: 'thinking' })
      at = 600
      assert.deepEqual(timer({ type: 'settled' }), [
        { type: 'thinking_end', index: 0, durationMs: 600 },
        { type: 'settled' },
      ])
    })

    it('passes events through untouched while nothing is thinking', () => {
      const timer = createThinkingTimer(() => 0)
      assert.deepEqual(timer({ type: 'block_delta', index: 0, delta: 'x' }), [
        { type: 'block_delta', index: 0, delta: 'x' },
      ])
      assert.deepEqual(timer({ type: 'settled' }), [{ type: 'settled' }])
    })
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

describe('chat usage through the pi adapter', () => {
  const stats = {
    userMessages: 3,
    assistantMessages: 4,
    toolCalls: 5,
    tokens: { input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, total: 6600 },
    cost: 0.0123,
  }

  it("maps pi's session stats and context usage into one compact shape", () => {
    assert.deepEqual(usageOf(stats, { tokens: 34000, contextWindow: 200000, percent: 17 }), {
      context: { tokens: 34000, window: 200000, percent: 17 },
      tokens: { input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, total: 6600 },
      cost: 0.0123,
      messages: { user: 3, assistant: 4 },
      toolCalls: 5,
    })
  })

  it('reports no context usage when pi has none, such as right after compaction', () => {
    assert.equal(usageOf(stats, undefined).context, null)
  })

  it("reads a live session's usage", async () => {
    const pi = /** @type {any} */ (makeFakePi())
    const handle = await createPiSessions(pi).create('/tmp/demo')
    pi.lastSession.getSessionStats = () => stats
    pi.lastSession.getContextUsage = () => ({ tokens: 10, contextWindow: 100, percent: 10 })
    assert.equal((await handle.usage()).context?.percent, 10)
  })
})

describe('naming chats through the pi adapter', () => {
  /**
   * A fake pi whose title model replies with `reply` (or throws).
   * @param {{ stopReason: string, content: Array<{ type: string, text?: string }> } | Error} reply
   */
  const piWithTitleModel = (reply) => {
    const pi = /** @type {any} */ (makeFakePi())
    /** @type {Array<{ model: any, context: any, options: any }>} */
    const asked = []
    pi.ModelRuntime = { create: async () => ({ runtime: 'titles' }) }
    pi.ModelRegistry = class {
      getAvailable() {
        return [
          { provider: 'zai', id: 'glm-5.3', type: 'chat' },
          { provider: 'zai', id: 'glm-5.3-flash', type: 'chat' },
        ]
      }
      streamSimple(
        /** @type {any} */ model,
        /** @type {any} */ context,
        /** @type {any} */ options,
      ) {
        asked.push({ model, context, options })
        return {
          result: async () => {
            if (reply instanceof Error) throw reply
            return reply
          },
        }
      }
    }
    return { pi, asked }
  }

  it("reads and changes a live session's name", async () => {
    const pi = /** @type {any} */ (makeFakePi())
    const handle = await createPiSessions(pi).create('/tmp/demo')
    const session = pi.lastSession
    session.sessionName = undefined
    session.setSessionName = (/** @type {string} */ name) => {
      session.sessionName = name
    }
    assert.equal(await handle.name(), null)
    await handle.rename('Build Triage')
    assert.equal(await handle.name(), 'Build Triage')
  })

  it('asks the fast model, with reasoning off, for a cleaned-up title', async () => {
    const { pi, asked } = piWithTitleModel({
      stopReason: 'stop',
      content: [{ type: 'text', text: '"Spain Visa Woes."' }],
    })
    const title = await createPiSessions(pi).suggestTitle('  they want a C1 certificate  ')
    assert.equal(title, 'Spain Visa Woes')
    assert.equal(asked[0]?.model.id, 'glm-5.3-flash')
    assert.equal(asked[0]?.options.reasoning, 'off')
    assert.equal(asked[0]?.context.systemPrompt, TITLE_PROMPT)
    assert.match(
      asked[0]?.context.messages[0].content[0].text,
      /<message>\nthey want a C1 certificate\n<\/message>/,
    )
  })

  it('counts the tokens and cost its title calls use', async () => {
    const usage = { input: 40, output: 6, totalTokens: 46, cost: { total: 0.0001 } }
    const { pi } = piWithTitleModel({
      stopReason: 'stop',
      content: [{ type: 'text', text: 'Pong' }],
      // @ts-expect-error the fake reply carries usage like pi's does
      usage,
    })
    const port = createPiSessions(pi)
    assert.deepEqual(port.titleUsage(), { calls: 0, input: 0, output: 0, total: 0, cost: 0 })
    await port.suggestTitle('a')
    await port.suggestTitle('b')
    assert.deepEqual(port.titleUsage(), {
      calls: 2,
      input: 80,
      output: 12,
      total: 92,
      cost: 0.0002,
    })
  })

  it('suggests no title when the model fails, never throwing', async () => {
    const failed = piWithTitleModel({ stopReason: 'error', content: [] })
    assert.equal(await createPiSessions(failed.pi).suggestTitle('hi'), null)
    const thrown = piWithTitleModel(new Error('offline'))
    assert.equal(await createPiSessions(thrown.pi).suggestTitle('hi'), null)
  })

  it('lists stored chats that have no name, with their first message', async () => {
    const pi = /** @type {any} */ (makeFakePi())
    pi.SessionManager.listAll = async () => [
      { id: 'n1', path: '/s/n1.jsonl', name: 'Named', firstMessage: 'x', modified: new Date(1) },
      { id: 'u1', path: '/s/u1.jsonl', firstMessage: 'raw first message', modified: new Date(2) },
    ]
    assert.deepEqual(await createPiSessions(pi).namingCandidates(), [
      { id: 'u1', firstMessage: 'raw first message' },
    ])
    assert.deepEqual(
      (await createPiSessions(pi).namingCandidates({ includeNamed: true })).map((chat) => chat.id),
      ['n1', 'u1'],
      'a full re-title includes named chats',
    )
  })

  it('names a stored chat by appending to its session file', async () => {
    const pi = /** @type {any} */ (makeFakePi())
    /** @type {Array<[string, string]>} */
    const named = []
    pi.SessionManager.open = async (/** @type {string} */ path) => ({
      appendSessionInfo: (/** @type {string} */ name) => named.push([path, name]),
    })
    const port = createPiSessions(pi)
    assert.equal(await port.renameStored('a2', 'Old Chat'), true)
    assert.deepEqual(named, [['/s/a2.jsonl', 'Old Chat']])
    assert.equal(await port.renameStored('nope', 'x'), false)
  })
})

describe('trashing sessions through the pi adapter', () => {
  const root = mkdtempSync(join(tmpdir(), 'pichat-trash-spec-'))
  after(() => rmSync(root, { recursive: true, force: true }))

  /**
   * A fake pi whose only stored session lives at a real file.
   * @param {string} file
   */
  const piWithSessionAt = (file) => {
    const pi = makeFakePi()
    pi.SessionManager.listAll = async () => [
      { id: 'doomed', path: file, modified: new Date(1), firstMessage: 'bye' },
    ]
    return pi
  }

  it('moves the session file into the trash directory, keeping its name', async () => {
    const sessionsDir = join(root, 'one')
    mkdirSync(sessionsDir)
    const file = join(sessionsDir, '2026-12-01_doomed.jsonl')
    writeFileSync(file, '{"type":"session"}\n')
    const trashDir = join(root, 'one-trash')
    const trashed = await createPiSessions(piWithSessionAt(file), { trashDir }).trash('doomed')
    assert.equal(trashed, true)
    assert.equal(existsSync(file), false)
    assert.equal(
      readFileSync(join(trashDir, '2026-12-01_doomed.jsonl'), 'utf8'),
      '{"type":"session"}\n',
    )
  })

  it('never overwrites an earlier trashed file with the same name', async () => {
    const sessionsDir = join(root, 'two')
    mkdirSync(sessionsDir)
    const trashDir = join(root, 'two-trash')
    mkdirSync(trashDir)
    writeFileSync(join(trashDir, 'same.jsonl'), 'older')
    const file = join(sessionsDir, 'same.jsonl')
    writeFileSync(file, 'newer')
    await createPiSessions(piWithSessionAt(file), { trashDir }).trash('doomed')
    const contents = readdirSync(trashDir).map((name) => readFileSync(join(trashDir, name), 'utf8'))
    assert.deepEqual(contents.sort(), ['newer', 'older'])
  })

  it('reports false for an id pi does not know', async () => {
    const port = createPiSessions(makeFakePi(), { trashDir: join(root, 'unused') })
    assert.equal(await port.trash('nope'), false)
    assert.equal(existsSync(join(root, 'unused')), false)
  })

  it("moves the session's artifact folder into the trash with its file", async () => {
    const sessionsRoot = join(root, 'four-sessions')
    const slug = join(sessionsRoot, '--home--')
    mkdirSync(slug, { recursive: true })
    const file = join(slug, '2026-12-01_doomed.jsonl')
    writeFileSync(file, '{"type":"session"}\n')
    const artifacts = join(sessionsRoot, 'doomed', 'artifacts', 'a1')
    mkdirSync(artifacts, { recursive: true })
    writeFileSync(join(artifacts, 'index.html'), '<p>hi</p>')
    const trashDir = join(root, 'four-trash')
    assert.equal(await createPiSessions(piWithSessionAt(file), { trashDir }).trash('doomed'), true)
    assert.equal(existsSync(join(sessionsRoot, 'doomed')), false)
    assert.equal(
      readFileSync(join(trashDir, 'doomed', 'artifacts', 'a1', 'index.html'), 'utf8'),
      '<p>hi</p>',
    )
  })
})

describe('the trash through the pi adapter', () => {
  const root = mkdtempSync(join(tmpdir(), 'pichat-restore-spec-'))
  after(() => rmSync(root, { recursive: true, force: true }))

  /**
   * Pi's view of a directory of session files: one entry per file, read
   * from the header line the spec writes.
   * @param {string} dir
   */
  const infosIn = (dir) =>
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const header = JSON.parse(readFileSync(join(dir, entry.name), 'utf8'))
            return {
              id: header.id,
              path: join(dir, entry.name),
              name: header.name,
              firstMessage: header.first,
              modified: new Date(header.modified),
              cwd: header.cwd,
            }
          })
      : []

  /**
   * A fake pi over real files: live chats live under `<base>/sessions/<cwd
   * name>/`, the directory `create(cwd)` reports for that cwd.
   * @param {string} base
   */
  const piOver = (base) => {
    const sessions = join(base, 'sessions')
    const dirFor = (/** @type {string} */ cwd) => join(sessions, basename(cwd))
    const pi = makeFakePi()
    pi.SessionManager.listAll = /** @type {any} */ (
      async (/** @type {string | undefined} */ dir) =>
        dir === undefined
          ? (existsSync(sessions) ? readdirSync(sessions) : []).flatMap((each) =>
              infosIn(join(sessions, each)),
            )
          : infosIn(dir)
    )
    pi.SessionManager.create = /** @type {any} */ (
      async (/** @type {string} */ cwd) => {
        mkdirSync(dirFor(cwd), { recursive: true })
        return { getSessionDir: () => dirFor(cwd) }
      }
    )
    /**
     * @param {string} id
     * @param {string} cwd
     * @param {string} [name]
     */
    const store = (id, cwd, name) => {
      mkdirSync(dirFor(cwd), { recursive: true })
      const file = join(dirFor(cwd), `2026-12-01_${id}.jsonl`)
      writeFileSync(file, JSON.stringify({ id, cwd, name, first: `about ${id}`, modified: 5000 }))
      return file
    }
    return { pi, store, dirFor }
  }

  it('lists deleted chats, the most recently deleted first', async () => {
    const base = join(root, 'list')
    const { pi, store } = piOver(base)
    store('older', '/w/notes', 'Older Chat')
    store('newer', '/w/notes')
    const port = createPiSessions(pi, { trashDir: join(base, 'trash') })
    await port.trash('older')
    await new Promise((done) => setTimeout(done, 20))
    await port.trash('newer')
    const trashed = await port.listTrash()
    assert.deepEqual(
      trashed.map(({ id, title, modified, cwd }) => ({ id, title, modified, cwd })),
      [
        { id: 'newer', title: 'about newer', modified: 5000, cwd: '/w/notes' },
        { id: 'older', title: 'Older Chat', modified: 5000, cwd: '/w/notes' },
      ],
    )
    assert.ok(trashed.every((chat) => chat.trashedAt > 0))
    assert.ok((trashed[0]?.trashedAt ?? 0) >= (trashed[1]?.trashedAt ?? 0))
  })

  it('lists nothing when nothing was ever deleted', async () => {
    const { pi } = piOver(join(root, 'empty'))
    assert.deepEqual(
      await createPiSessions(pi, { trashDir: join(root, 'empty', 'trash') }).listTrash(),
      [],
    )
  })

  it("restores a chat to the directory pi keeps its working directory's chats in", async () => {
    const base = join(root, 'restore')
    const { pi, store, dirFor } = piOver(base)
    const file = store('back', '/w/project')
    const trashDir = join(base, 'trash')
    const port = createPiSessions(pi, { trashDir })
    await port.trash('back')
    rmSync(dirFor('/w/project'), { recursive: true })
    assert.equal(await port.restore('back'), true)
    assert.equal(existsSync(file), true)
    assert.deepEqual(readdirSync(trashDir), [])
    assert.deepEqual(
      (await port.recent(10)).map((chat) => chat.id),
      ['back'],
    )
  })

  it('never overwrites a chat file when restoring', async () => {
    const base = join(root, 'clash')
    const { pi, store } = piOver(base)
    const file = store('twin', '/w/clash')
    const port = createPiSessions(pi, { trashDir: join(base, 'trash') })
    await port.trash('twin')
    writeFileSync(file, 'a newer file that took the name')
    assert.equal(await port.restore('twin'), true)
    assert.equal(readFileSync(file, 'utf8'), 'a newer file that took the name')
    assert.equal(readdirSync(join(base, 'sessions', 'clash')).length, 2)
  })

  it('reports false when restoring an id that is not in the trash', async () => {
    const { pi } = piOver(join(root, 'none'))
    const port = createPiSessions(pi, { trashDir: join(root, 'none', 'trash') })
    assert.equal(await port.restore('nope'), false)
  })

  it("brings the session's artifacts back when the chat is restored", async () => {
    const base = join(root, 'restore-artifacts')
    const { pi, store, dirFor } = piOver(base)
    const file = store('painted', '/w/project')
    const sessions = join(base, 'sessions')
    const artifacts = join(sessions, 'painted', 'artifacts', 'a1')
    mkdirSync(artifacts, { recursive: true })
    writeFileSync(join(artifacts, 'index.html'), '<p>hi</p>')
    const port = createPiSessions(pi, { trashDir: join(base, 'trash') })
    await port.trash('painted')
    assert.equal(existsSync(join(sessions, 'painted')), false)
    assert.equal(existsSync(file), false)
    rmSync(dirFor('/w/project'), { recursive: true })
    assert.equal(await port.restore('painted'), true)
    assert.equal(
      readFileSync(join(sessions, 'painted', 'artifacts', 'a1', 'index.html'), 'utf8'),
      '<p>hi</p>',
    )
    assert.deepEqual(readdirSync(join(base, 'trash')), [])
  })
})

describe('photo attachments through the pi adapter', () => {
  it('keeps image blocks from user messages as wire images', () => {
    const message = {
      role: 'user',
      content: [
        { type: 'text', text: 'see this' },
        { type: 'image', data: 'aGk', mimeType: 'image/png' },
      ],
    }
    assert.deepEqual(wireMessage(message), {
      role: 'user',
      text: 'see this',
      images: [{ data: 'aGk', mimeType: 'image/png' }],
    })
  })

  it('drops image blocks without data or a mime type', () => {
    const message = {
      role: 'user',
      content: [
        { type: 'text', text: 'see' },
        { type: 'image', data: 'aGk' },
        { type: 'image', mimeType: 'image/png' },
      ],
    }
    assert.deepEqual(wireMessage(message), { role: 'user', text: 'see' })
  })

  it('passes images with the prompt', async () => {
    const pi = makeFakePi()
    /** @type {unknown[]} */
    const calls = []
    const port = createPiSessions(pi)
    const handle = await port.create('/tmp/demo')
    const session = /** @type {FakeAgentSession} */ (pi.lastSession)
    session.prompt = async (
      /** @type {string | undefined} */ text,
      /** @type {unknown} */ options,
    ) => {
      calls.push([text, options])
    }
    await handle.prompt('hi', [{ data: 'aGk', mimeType: 'image/png' }])
    await handle.prompt('plain')
    assert.deepEqual(calls, [
      ['hi', { images: [{ data: 'aGk', mimeType: 'image/png' }] }],
      ['plain', undefined],
    ])
  })
})

describe('model awareness through the pi adapter', () => {
  /** @returns {any} */
  const fakeModel = () => ({
    provider: 'zai-coding-cn',
    id: 'glm-5.3',
    name: 'GLM 5.3',
    input: ['text'],
    type: 'chat',
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: 'low',
      medium: null,
      high: 'high',
      xhigh: null,
      max: 'max',
    },
  })

  /**
   * A fake pi whose sessions report a model, switch models, and share a
   * registry over their model runtime.
   * @returns {FakePi & { registry: any }}
   */
  const makeModelAwarePi = () => {
    const pi = /** @type {any} */ (makeFakePi())
    const model = fakeModel()
    /** @type {{ find(provider: string, id: string): any }} */
    const registry = {
      find(/** @type {string} */ provider, /** @type {string} */ id) {
        if (provider === 'zai-coding-cn' && id === 'glm-5.4') {
          return { ...model, id: 'glm-5.4', name: 'GLM 5.4', input: ['text', 'image'] }
        }
        if (provider === 'kimi-coding' && id === 'k3') {
          return { ...model, provider, id, name: 'Kimi K3', input: ['text', 'image'] }
        }
        return undefined
      },
    }
    pi.ModelRegistry = class {
      constructor(/** @type {unknown} */ runtime) {
        pi.registryRuntime = runtime
      }
      find(/** @type {string} */ provider, /** @type {string} */ id) {
        return registry.find(provider, id)
      }
      getAll() {
        return [
          model,
          { ...model, id: 'glm-5.4', name: 'GLM 5.4', input: ['text', 'image'] },
          { provider: 'anthropic', id: 'claude-opus', name: 'Opus', input: ['text'], type: 'chat' },
        ]
      }
    }
    pi.SessionManager.create = async (/** @type {string} */ cwd) => {
      pi.createdCwd = cwd
      const session = /** @type {any} */ (makeSession('fresh-1', []))
      session.model = model
      session.setModel = async (/** @type {unknown} */ next) => {
        session.model = next
      }
      pi.lastSession = session
      return session
    }
    pi.createAgentSession = async (/** @type {{ sessionManager: any }} */ opts) => {
      pi.builtWith = opts.sessionManager
      const session = /** @type {any} */ (opts.sessionManager)
      session.modelRuntime = { runtime: true }
      return { session }
    }
    return pi
  }

  it('reports the session model in the wire shape', async () => {
    const port = createPiSessions(makeModelAwarePi())
    const handle = await port.create('/tmp/demo')
    assert.deepEqual(await handle.model(), {
      provider: 'zai-coding-cn',
      id: 'glm-5.3',
      name: 'GLM 5.3',
      input: ['text'],
      thinkingLevels: ['low', 'high', 'max'],
    })
  })

  it('switches the model through the registry and reports it back', async () => {
    const pi = makeModelAwarePi()
    const port = createPiSessions(pi)
    const handle = await port.create('/tmp/demo')
    await handle.setModel('glm-5.4')
    const session = /** @type {any} */ (pi.lastSession)
    assert.equal(session.model.id, 'glm-5.4')
    assert.equal((await handle.model())?.id, 'glm-5.4')
  })

  it('switches to a model on another plan when the plan is named', async () => {
    const pi = makeModelAwarePi()
    const handle = await createPiSessions(pi).create('/tmp/demo')
    await handle.setModel('k3', 'kimi-coding')
    assert.deepEqual(
      [(await handle.model())?.provider, (await handle.model())?.id],
      ['kimi-coding', 'k3'],
    )
  })

  it('tells listeners when the chat moves to another model mid-run', async () => {
    const pi = makeModelAwarePi()
    const handle = await createPiSessions(pi).create('/tmp/demo')
    /** @type {any[]} */
    const heard = []
    handle.subscribe((event) => heard.push(event))
    const session = /** @type {any} */ (pi.lastSession)
    session.listener({ type: 'message_start', message: { role: 'assistant' } })
    session.model = { ...session.model, provider: 'kimi-coding', id: 'k3', name: 'Kimi K3' }
    session.listener({ type: 'message_start', message: { role: 'assistant' } })
    session.listener({ type: 'message_start', message: { role: 'assistant' } })
    const moves = heard.filter((event) => event.type === 'model')
    assert.deepEqual(
      moves.map((event) => [event.model.provider, event.model.id]),
      [['kimi-coding', 'k3']],
    )
  })

  /**
   * Give the next session pi's active-tool controls over a starting loadout.
   *
   * @param {any} pi
   * @param {string[]} loadout
   */
  const withToolControls = (pi, loadout) => {
    const build = pi.createAgentSession
    pi.createAgentSession = async (/** @type {any} */ opts) => {
      const built = await build(opts)
      let active = loadout
      built.session.getActiveToolNames = () => active
      built.session.setActiveToolsByName = (/** @type {string[]} */ names) => {
        active = names
      }
      return built
    }
  }

  it('declares image-only tools only while the chat model can see images', async () => {
    const pi = makeModelAwarePi()
    withToolControls(pi, ['read', 'bash', 'web_search', 'screenshot_app'])
    const port = createPiSessions(pi, { visionTools: ['screenshot_app'] })
    const handle = await port.create('/tmp/demo')
    const session = /** @type {any} */ (pi.lastSession)
    assert.deepEqual(session.getActiveToolNames(), ['read', 'bash', 'web_search'])
    await handle.setModel('glm-5.4')
    assert.deepEqual(session.getActiveToolNames(), ['read', 'bash', 'web_search', 'screenshot_app'])
  })

  it('leaves the loadout alone when no tool needs images', async () => {
    const pi = makeModelAwarePi()
    withToolControls(pi, ['read', 'bash'])
    await createPiSessions(pi).create('/tmp/demo')
    assert.deepEqual(/** @type {any} */ (pi.lastSession).getActiveToolNames(), ['read', 'bash'])
  })

  it('refuses to switch to a model it cannot find', async () => {
    const port = createPiSessions(makeModelAwarePi())
    const handle = await port.create('/tmp/demo')
    await assert.rejects(handle.setModel('glm-nope'), /no such model/)
  })

  it('lists chat models for one provider', async () => {
    const port = createPiSessions(makeModelAwarePi())
    await port.create('/tmp/demo')
    assert.deepEqual(await port.listModels('zai-coding-cn'), [
      {
        provider: 'zai-coding-cn',
        id: 'glm-5.3',
        name: 'GLM 5.3',
        input: ['text'],
        thinkingLevels: ['low', 'high', 'max'],
      },
      {
        provider: 'zai-coding-cn',
        id: 'glm-5.4',
        name: 'GLM 5.4',
        input: ['text', 'image'],
        thinkingLevels: ['low', 'high', 'max'],
      },
    ])
  })

  /**
   * A model-aware fake whose settings runtime (used before any session
   * exists) knows the same models.
   */
  const settingsAwarePi = () => {
    const pi = /** @type {any} */ (makeModelAwarePi())
    pi.ModelRuntime = { create: async () => ({ runtime: 'settings' }) }
    return pi
  }

  it("lists models from pi's settings before any session exists", async () => {
    const port = createPiSessions(settingsAwarePi())
    assert.deepEqual(
      (await port.listModels('zai-coding-cn')).map((model) => model.id),
      ['glm-5.3', 'glm-5.4'],
    )
  })

  it("reports the default model from pi's settings, before any session exists", async () => {
    const port = createPiSessions(settingsAwarePi(), {
      settingsDefault: () => ({ provider: 'zai-coding-cn', id: 'glm-5.4' }),
    })
    assert.deepEqual(await port.defaultModel(), {
      provider: 'zai-coding-cn',
      id: 'glm-5.4',
      name: 'GLM 5.4',
      input: ['text', 'image'],
      thinkingLevels: ['low', 'high', 'max'],
    })
  })

  it('reports no default model when settings name none or an unknown one', async () => {
    assert.equal(await createPiSessions(settingsAwarePi()).defaultModel(), null)
    const port = createPiSessions(settingsAwarePi(), {
      settingsDefault: () => ({ provider: 'zai-coding-cn', id: 'glm-gone' }),
    })
    assert.equal(await port.defaultModel(), null)
  })
})

describe('thinking levels through the pi adapter', () => {
  /** GLM's level map, exactly as the models store carries it. */
  const GLM_MAP = {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  }

  /**
   * A fake pi whose fresh sessions run a reasoning model with GLM's level
n   * map and record thinking-level changes the way pi clamps and applies them.
   */
  const thinkingPi = () => {
    const pi = /** @type {any} */ (makeFakePi())
    pi.SessionManager.create = async () => {
      const session = /** @type {any} */ (makeSession('fresh-1', []))
      session.model = {
        provider: 'zai-coding-cn',
        id: 'glm-5.3',
        name: 'GLM 5.3',
        input: ['text'],
        type: 'chat',
        reasoning: true,
        thinkingLevelMap: GLM_MAP,
      }
      session.thinkingLevel = 'low'
      session.setThinkingLevel = (/** @type {string} */ level) => {
        session.thinkingLevel = level
      }
      pi.lastSession = session
      return session
    }
    return pi
  }

  it('reports the levels a reasoning model supports, in pi order', () => {
    assert.deepEqual(thinkingLevelsOf({ reasoning: true, thinkingLevelMap: GLM_MAP }), [
      'low',
      'high',
      'max',
    ])
  })

  it('reports the base levels for a reasoning model without a level map', () => {
    assert.deepEqual(thinkingLevelsOf({ reasoning: true }), [
      'off',
      'minimal',
      'low',
      'medium',
      'high',
    ])
  })

  it('reports only off for a model that cannot reason', () => {
    assert.deepEqual(thinkingLevelsOf({ reasoning: false, thinkingLevelMap: GLM_MAP }), ['off'])
  })

  it('carries the supported levels in the wire model', async () => {
    const port = createPiSessions(thinkingPi())
    const handle = await port.create('/tmp/demo')
    assert.deepEqual(await handle.model(), {
      provider: 'zai-coding-cn',
      id: 'glm-5.3',
      name: 'GLM 5.3',
      input: ['text'],
      thinkingLevels: ['low', 'high', 'max'],
    })
  })

  it("reads and changes a live session's thinking level, reporting the applied one", async () => {
    const pi = thinkingPi()
    const port = createPiSessions(pi)
    const handle = await port.create('/tmp/demo')
    assert.equal(await handle.thinkingLevel(), 'low')
    assert.equal(await handle.setThinkingLevel('high'), 'high')
    const session = /** @type {any} */ (pi.lastSession)
    assert.equal(session.thinkingLevel, 'high')
  })

  it('tells clients when the thinking level changes', () => {
    assert.deepEqual(wireEvent({ type: 'thinking_level_changed', level: 'high' }), {
      type: 'thinking',
      level: 'high',
    })
  })
})

describe('images a tool hands back', () => {
  const png = { type: 'image', data: 'iVBOR', mimeType: 'image/png' }

  it('travel with a stored tool result', () => {
    assert.deepEqual(
      wireMessage({
        role: 'toolResult',
        toolCallId: 't1',
        content: [{ type: 'text', text: 'Screenshot' }, png],
        isError: false,
      }),
      {
        role: 'toolResult',
        toolCallId: 't1',
        text: 'Screenshot',
        isError: false,
        images: [{ data: 'iVBOR', mimeType: 'image/png' }],
      },
    )
  })

  it('travel with a tool that just finished', () => {
    assert.deepEqual(
      wireEvent({
        type: 'tool_execution_end',
        toolCallId: 't1',
        result: { content: [{ type: 'text', text: 'Screenshot' }, png] },
        isError: false,
      }),
      {
        type: 'tool_end',
        id: 't1',
        output: 'Screenshot',
        isError: false,
        images: [{ data: 'iVBOR', mimeType: 'image/png' }],
      },
    )
  })
})

describe('the diff a file edit hands back', () => {
  const details = { diff: '-1 old\n+1 new', patch: '@@', firstChangedLine: 1 }

  it('travels with a stored tool result', () => {
    assert.deepEqual(
      wireMessage({
        role: 'toolResult',
        toolCallId: 't1',
        content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in a.js.' }],
        details,
        isError: false,
      }),
      {
        role: 'toolResult',
        toolCallId: 't1',
        text: 'Successfully replaced 1 block(s) in a.js.',
        isError: false,
        diff: '-1 old\n+1 new',
      },
    )
  })

  it('travels with an edit that just finished', () => {
    assert.deepEqual(
      wireEvent({
        type: 'tool_execution_end',
        toolCallId: 't1',
        result: {
          content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in a.js.' }],
          details,
        },
        isError: false,
      }),
      {
        type: 'tool_end',
        id: 't1',
        output: 'Successfully replaced 1 block(s) in a.js.',
        isError: false,
        diff: '-1 old\n+1 new',
      },
    )
  })

  it('stays off results whose details carry no diff', () => {
    const message = wireMessage({
      role: 'toolResult',
      toolCallId: 't1',
      content: [{ type: 'text', text: 'ok' }],
      details: { fixture: null, width: 1, height: 1 },
      isError: false,
    })
    assert.equal(message !== null && 'diff' in message, false)
  })
})

describe('messages sent while a reply runs, through the pi adapter', () => {
  it('queues a message as steering, with its photos, for the agent to read at its next step', async () => {
    const pi = makeFakePi()
    const handle = await createPiSessions(pi).create('/tmp/demo')
    /** @type {unknown[]} */
    const calls = []
    const session = /** @type {any} */ (pi.lastSession)
    session.steer = async (/** @type {string} */ text, /** @type {unknown} */ images) => {
      calls.push([text, images])
    }
    await handle.steer('also check the logs', [{ data: 'aGk', mimeType: 'image/png' }])
    await handle.steer('and be brief')
    assert.deepEqual(calls, [
      ['also check the logs', [{ data: 'aGk', mimeType: 'image/png' }]],
      ['and be brief', undefined],
    ])
  })

  it('runs a command of yours through pi, in the session, kept from the model on request', async () => {
    const pi = makeFakePi()
    const handle = await createPiSessions(pi).create('/tmp/demo')
    const session = /** @type {any} */ (pi.lastSession)
    /** @type {unknown[]} */
    const calls = []
    session.executeBash = async (
      /** @type {string} */ command,
      /** @type {unknown} */ onChunk,
      /** @type {unknown} */ options,
    ) => {
      calls.push([command, onChunk, options])
      return { output: 'hi\n', exitCode: 0, cancelled: false, truncated: false }
    }
    let stopped = false
    session.abortBash = () => {
      stopped = true
    }
    assert.deepEqual(await handle.bash('echo hi', 'b1', true), {
      output: 'hi\n',
      exitCode: 0,
      cancelled: false,
    })
    assert.deepEqual(calls, [['echo hi', undefined, { id: 'b1', excludeFromContext: true }]])
    handle.abortBash()
    assert.equal(stopped, true)
  })

  it("runs your commands on pi's own shell with editors turned off", async () => {
    const pi = /** @type {any} */ (makeFakePi())
    /** @type {unknown[]} */
    const shells = []
    pi.createLocalBashOperations = (/** @type {{ shellPath?: string }} */ options) => ({
      exec: async (/** @type {string} */ command) => {
        shells.push([options.shellPath, command])
        return { exitCode: 0 }
      },
    })
    pi.createBashToolDefinition = () => ({ name: 'bash' })
    const handle = await createPiSessions(pi, { shellPath: '/bin/bash' }).create('/tmp/demo')
    const session = /** @type {any} */ (pi.lastSession)
    /** @type {any} */
    let used = null
    session.executeBash = async (
      /** @type {string} */ _command,
      /** @type {unknown} */ _onChunk,
      /** @type {any} */ options,
    ) => {
      used = options.operations
      return { output: '', exitCode: 0, cancelled: false, truncated: false }
    }
    await handle.bash('git commit', 'b1', false)
    await used.exec('git commit', '/tmp/demo', { onData: () => {} })
    assert.deepEqual(shells, [['/bin/bash', `. '${NO_EDITORS_SCRIPT}'\ngit commit`]])
  })

  it('streams a command’s output as it comes, under its id', () => {
    assert.deepEqual(wireEvent({ type: 'bash_execution_update', id: 'b1', delta: 'hi\n' }), {
      type: 'bash_output',
      id: 'b1',
      delta: 'hi\n',
    })
  })

  it('keeps a stored command in the transcript, whether the model sees it or not', () => {
    const stored = {
      role: 'bashExecution',
      command: 'ls',
      output: 'a\n',
      exitCode: 0,
      cancelled: false,
      truncated: false,
      timestamp: 1,
      excludeFromContext: true,
    }
    assert.deepEqual(wireMessage(stored), {
      role: 'bash',
      command: 'ls',
      output: 'a\n',
      exitCode: 0,
      cancelled: false,
      excluded: true,
    })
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
    )
  })

  it('empties the queue and hands back what was waiting', async () => {
    const pi = makeFakePi()
    const handle = await createPiSessions(pi).create('/tmp/demo')
    const session = /** @type {any} */ (pi.lastSession)
    session.clearQueue = () => ({ steering: ['one'], followUp: ['two'] })
    assert.deepEqual(await handle.clearQueue(), ['one', 'two'])
  })

  it('tells clients what is waiting in the queue', () => {
    assert.deepEqual(wireEvent({ type: 'queue_update', steering: ['a'], followUp: ['b'] }), {
      type: 'queue',
      messages: ['a', 'b'],
    })
  })

  it('streams a user message the agent picked up, with its photos', () => {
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
      { type: 'user_message', text: 'also this', images: [{ data: 'aGk', mimeType: 'image/png' }] },
    )
    assert.deepEqual(wireEvent({ type: 'message_end', message: { role: 'user', content: 'hi' } }), {
      type: 'user_message',
      text: 'hi',
    })
  })
})

describe('pi extensions through the adapter', () => {
  /** A fake pi whose resource loaders record how they were built and reloaded. */
  const loaderPi = () => {
    const pi = /** @type {any} */ (makeFakePi())
    pi.loaders = []
    pi.getAgentDir = () => '/agent'
    pi.DefaultResourceLoader = class {
      /** @param {any} opts */
      constructor(opts) {
        this.opts = opts
        this.reloaded = false
        pi.loaders.push(this)
      }
      async reload() {
        this.reloaded = true
      }
    }
    return pi
  }
  const extension = () => {}

  it("loads them on a fresh session, through a resource loader for the chat's folder", async () => {
    const pi = loaderPi()
    await createPiSessions(pi, { extensions: [extension] }).create('/tmp/demo')
    const [loader] = pi.loaders
    assert.deepEqual(loader.opts, {
      cwd: '/tmp/demo',
      agentDir: '/agent',
      extensionFactories: [extension],
    })
    assert.equal(loader.reloaded, true)
    assert.equal(pi.builtOpts.resourceLoader, loader)
  })

  it('loads them on a resumed session, from the folder it ran in', async () => {
    const pi = loaderPi()
    await createPiSessions(pi, { extensions: [extension] }).open('a2')
    assert.equal(pi.loaders[0].opts.cwd, '/tmp/demo')
    assert.equal(pi.builtOpts.resourceLoader, pi.loaders[0])
  })

  it("leaves pi's own resource loader alone when none are configured", async () => {
    const pi = loaderPi()
    await createPiSessions(pi).create('/tmp/demo')
    assert.equal(pi.loaders.length, 0)
    assert.equal('resourceLoader' in pi.builtOpts, false)
  })
})
