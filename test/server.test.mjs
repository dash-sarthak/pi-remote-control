import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { get as httpsGet } from 'node:https'
import { homedir } from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { readSse } from '../public/sse-reader.js'
import { createArtifactStore } from '../src/artifacts.mjs'
import { ARTIFACT_CSP } from '../src/artifact-page.mjs'
import { createCaptureBroker } from '../src/captures.mjs'
import { createInstallDecisions } from '../src/installs.mjs'
import { createQuotaBook } from '../src/quota-book.mjs'
import { loadIdentity } from '../src/identity.mjs'
import { CLIENT_COOKIE, loadPairing } from '../src/pairing.mjs'
import { createServer } from '../src/server.mjs'

const publicDir = new URL('../public', import.meta.url).pathname
const stateDir = join(tmpdir(), 'pichat-server-spec')
mkdirSync(stateDir, { recursive: true })
const workspacesFile = join(stateDir, 'workspaces.json')
const defaultWorkspace = join(stateDir, 'conversations')
rmSync(workspacesFile, { force: true })
after(() => {
  rmSync(stateDir, { recursive: true, force: true })
  rmSync(join(homedir(), 'pichat-tilde-spec'), { recursive: true, force: true })
})

/** The model every fake session runs. */
const GLM = {
  provider: 'zai-coding-cn',
  id: 'glm-5.3',
  name: 'GLM 5.3',
  input: ['text'],
  thinkingLevels: ['low', 'high', 'max'],
}

/** @type {import('../src/server.mjs').SessionsPort & { listed: string[], created: string[], opened: string[], trashed: string[], restored: string[], searched: Array<[string, number]>, storedNames: Array<[string, string]>, live: Map<string, import('../src/server.mjs').SessionHandle>, usage: import('../src/server.mjs').TitleUsage, namedToo: boolean, recentLimit: number | null, listedProvider: string | null, lastHandle: import('../src/server.mjs').SessionHandle & { aborted: boolean, promptImages: unknown[], modelSet: string | null, providerSet: string | null, thinkingSet: string | null } | null }} */
const fakeSessions = {
  listed: /** @type {string[]} */ ([]),
  created: /** @type {string[]} */ ([]),
  opened: /** @type {string[]} */ ([]),
  trashed: /** @type {string[]} */ ([]),
  restored: /** @type {string[]} */ ([]),
  searched: /** @type {Array<[string, number]>} */ ([]),
  storedNames: /** @type {Array<[string, string]>} */ ([]),
  live: new Map(),
  namedToo: false,
  recentLimit: /** @type {number | null} */ (null),
  listedProvider: /** @type {string | null} */ (null),
  /** @type {import('../src/server.mjs').SessionHandle & { aborted: boolean, promptImages: unknown[], modelSet: string | null, providerSet: string | null, thinkingSet: string | null } | null} */
  lastHandle: null,
  async list(/** @type {string} */ cwd) {
    this.listed.push(cwd)
    return [{ id: 's1', title: 'fix the login bug', modified: 123 }]
  },
  async create(/** @type {string} */ cwd) {
    this.created.push(cwd)
    this.lastHandle = fakeHandle('s2')
    return this.lastHandle
  },
  async open(/** @type {string} */ id) {
    if (id === 'ghost' || this.trashed.includes(id)) throw new Error(`no session with id ${id}`)
    this.opened.push(id)
    const handle = fakeHandle(id, { settles: !id.startsWith('busy-') })
    this.live.set(id, handle)
    return handle
  },
  async search(/** @type {string} */ query, /** @type {number} */ limit) {
    this.searched.push([query, limit])
    return [
      { id: 's7', title: 'build triage', modified: 5, cwd: '/tmp/demo', snippet: '…the build…' },
    ]
  },
  async suggestTitle(/** @type {string} */ firstMessage) {
    this.usage = {
      calls: this.usage.calls + 1,
      input: this.usage.input + 30,
      output: this.usage.output + 5,
      total: this.usage.total + 35,
      cost: this.usage.cost + 0.5,
    }
    return firstMessage.trim() === '' ? null : `Named: ${firstMessage}`
  },
  usage: { calls: 0, input: 0, output: 0, total: 0, cost: 0 },
  titleUsage() {
    return { ...this.usage }
  },
  async namingCandidates(/** @type {{ includeNamed?: boolean }} */ options = {}) {
    this.namedToo = options.includeNamed === true
    return [
      { id: 'old-a', firstMessage: 'india delimitation' },
      { id: 'old-b', firstMessage: '' },
      { id: 'live-1', firstMessage: 'live chat' },
    ]
  },
  async renameStored(/** @type {string} */ id, /** @type {string} */ name) {
    this.storedNames.push([id, name])
    return true
  },
  async trash(/** @type {string} */ id) {
    if (id === 'ghost') return false
    this.trashed.push(id)
    return true
  },
  async listTrash() {
    return [
      { id: 'gone-1', title: 'deleted chat', modified: 100, cwd: '/tmp/other', trashedAt: 300 },
    ]
  },
  async restore(/** @type {string} */ id) {
    if (id !== 'gone-1') return false
    this.restored.push(id)
    return true
  },
  async recent(/** @type {number} */ limit) {
    this.recentLimit = limit
    return [
      { id: 's2', title: 'recent chat', modified: 200, cwd: defaultWorkspace },
      { id: 's3', title: 'project chat', modified: 100, cwd: '/tmp/other' },
    ]
  },
  async defaultModel() {
    return GLM
  },
  async listModels(/** @type {string} */ provider) {
    this.listedProvider = provider
    return [
      GLM,
      {
        provider: 'zai-coding-cn',
        id: 'glm-5.4',
        name: 'GLM 5.4',
        input: ['text', 'image'],
        thinkingLevels: ['low', 'high', 'max'],
      },
    ]
  },
}

/**
 * A session handle whose prompt streams deltas, tool frames, then settles —
 * or, with `settles: false`, stays in flight forever.
 * @param {string} id
 * @param {{ settles?: boolean }} [options]
 * @returns {import('../src/server.mjs').SessionHandle & { aborted: boolean, promptImages: unknown[], modelSet: string | null, providerSet: string | null, thinkingSet: string | null }}
 */
const fakeHandle = (id, { settles = true } = {}) => {
  /** @type {import('../src/server.mjs').SessionListener | null} */
  let listener = null
  let aborted = false
  const handle = {
    id,
    promptImages: /** @type {unknown[]} */ ([]),
    modelSet: /** @type {string | null} */ (null),
    providerSet: /** @type {string | null} */ (null),
    thinkingSet: /** @type {string | null} */ (null),
    subscribe(/** @type {import('../src/server.mjs').SessionListener} */ fn) {
      listener = fn
      return () => {
        listener = null
      }
    },
    async prompt(/** @type {string} */ _text, /** @type {unknown} */ images) {
      handle.promptImages.push(images)
      if (!settles) return
      listener?.({ type: 'message_start' })
      listener?.({ type: 'block_start', index: 0, kind: 'thinking' })
      listener?.({ type: 'block_delta', index: 0, delta: 'hm' })
      listener?.({ type: 'tool_start', id: 't1', name: 'read', args: {} })
      listener?.({ type: 'settled' })
    },
    async model() {
      return GLM
    },
    async setModel(/** @type {string} */ modelId, /** @type {string | undefined} */ provider) {
      if (modelId === 'glm-nope') throw new Error('no such model')
      handle.modelSet = modelId
      handle.providerSet = provider ?? null
    },
    thinkingLevelValue: 'off',
    async thinkingLevel() {
      return handle.thinkingLevelValue
    },
    async setThinkingLevel(/** @type {string} */ level) {
      handle.thinkingSet = level
      handle.thinkingLevelValue = level
      return handle.thinkingLevelValue
    },
    async abort() {
      aborted = true
    },
    steer: async () => {},
    bash: async () => ({ output: '', exitCode: 0, cancelled: false }),
    abortBash: () => {},
    clearQueue: async () => [],
    usage: async () => ({
      context: { tokens: 34000, window: 200000, percent: 17 },
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 },
      cost: 0.5,
      messages: { user: 1, assistant: 1 },
      toolCalls: 0,
    }),
    nameValue: /** @type {string | null} */ (null),
    async name() {
      return handle.nameValue
    },
    async rename(/** @type {string} */ name) {
      handle.nameValue = name
    },
    async transcript() {
      return []
    },
    get aborted() {
      return aborted
    },
  }
  return handle
}

const quotaBook = createQuotaBook()
const server = createServer({
  sessions: fakeSessions,
  publicDir,
  workspacesFile,
  defaultWorkspace,
  quotaBook,
})
await new Promise((resolveListen) => {
  server.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
})
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`

after(() => server.close())

describe('the pi-serve HTTP API', () => {
  it('serves the static shell at the root', async () => {
    const res = await fetch(`${base}/`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/)
    assert.match(await res.text(), /<main id="app">/)
  })

  it('answers unknown API routes with a JSON 404', async () => {
    const res = await fetch(`${base}/api/nope`)
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
    assert.ok('error' in (await res.json()))
  })

  it('lists sessions for a cwd through the sessions port', async () => {
    const res = await fetch(`${base}/api/sessions?cwd=${encodeURIComponent('/tmp/demo')}`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      sessions: [{ id: 's1', title: 'fix the login bug', modified: 123 }],
    })
    assert.deepEqual(fakeSessions.listed, ['/tmp/demo'])
  })

  it('rejects a session list request without a cwd', async () => {
    const res = await fetch(`${base}/api/sessions`)
    assert.equal(res.status, 400)
    assert.ok('error' in (await res.json()))
  })

  it('creates a session for a cwd through the sessions port', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: '/tmp/demo' }),
    })
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { id: 's2', model: GLM, thinking: 'high' })
    assert.deepEqual(fakeSessions.created, ['/tmp/demo'])
  })

  it('creates a session on the model picked before it existed', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: '/tmp/demo', model: 'glm-5.4' }),
    })
    assert.equal(res.status, 201)
    assert.equal(fakeSessions.lastHandle?.modelSet, 'glm-5.4')
  })

  it('still creates the session on its default model when the picked one is unknown', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: '/tmp/demo', model: 'glm-nope' }),
    })
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { id: 's2', model: GLM, thinking: 'off' })
  })

  it('starts a new chat on GLM-5.4 at High when no choice was picked, whatever its folder', async () => {
    for (const cwd of ['/tmp/demo', defaultWorkspace]) {
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd }),
      })
      const handle = fakeSessions.lastHandle
      assert.deepEqual(
        [handle?.providerSet, handle?.modelSet, handle?.thinkingSet],
        ['zai-coding-cn', 'glm-5.4', 'high'],
      )
    }
  })

  it('still starts on the first choice while the plan is out of quota', async () => {
    quotaBook.mark('zai-coding-cn', Date.now() + 60_000)
    try {
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
      assert.equal(fakeSessions.lastHandle?.modelSet, 'glm-5.4')
    } finally {
      quotaBook.mark('zai-coding-cn', 0)
    }
  })

  it('creates a chat on a picked choice, model and effort together', async () => {
    await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cwd: '/tmp/demo',
        choice: { provider: 'zai-coding-cn', model: 'glm-5.3-flash', thinking: 'high' },
      }),
    })
    const handle = fakeSessions.lastHandle
    assert.deepEqual(
      [handle?.providerSet, handle?.modelSet, handle?.thinkingSet],
      ['zai-coding-cn', 'glm-5.3-flash', 'high'],
    )
  })

  it('rejects a create request without a cwd', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(res.status, 400)
  })

  it('rejects a create request whose body is not JSON', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    })
    assert.equal(res.status, 400)
  })

  it('opens a resumed session by id through the sessions port', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: '/tmp/demo', id: 's1' }),
    })
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { id: 's1', model: GLM, thinking: 'off' })
    assert.deepEqual(fakeSessions.opened, ['s1'])
  })

  it('rejects messages for an unknown session with a JSON 404', async () => {
    const res = await fetch(`${base}/api/sessions/ghost/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hi' }),
    })
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
  })

  it('returns the transcript of a known session', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/messages`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { messages: [] })
  })

  it('rejects transcript requests for unknown sessions with a JSON 404', async () => {
    const res = await fetch(`${base}/api/sessions/ghost/messages`)
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
  })

  it('re-opens a session from disk when a request arrives after a server restart', async () => {
    const transcript = await fetch(`${base}/api/sessions/disk-1/messages`)
    assert.equal(transcript.status, 200)
    assert.ok(fakeSessions.opened.includes('disk-1'), 'the port must be asked to open the id')
    const prompted = await fetch(`${base}/api/sessions/disk-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'continue' }),
    })
    assert.equal(prompted.status, 202)
  })

  it('re-attaches the event stream of a session that only exists on disk', async () => {
    const res = await fetch(`${base}/api/sessions/disk-2/stream`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
    const body = await res.text()
    assert.match(body, /^event: snapshot/)
  })

  it('re-opens through one port call when parallel requests race on the same id', async () => {
    fakeSessions.opened = fakeSessions.opened.filter((id) => id !== 'disk-3')
    const [a, b] = await Promise.all([
      fetch(`${base}/api/sessions/disk-3/messages`),
      fetch(`${base}/api/sessions/disk-3/messages`),
    ])
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
    assert.equal(fakeSessions.opened.filter((id) => id === 'disk-3').length, 1)
  })

  it('searches chats through the sessions port', async () => {
    const res = await fetch(
      `${base}/api/sessions/search?q=${encodeURIComponent('biuld red')}&limit=5`,
    )
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      sessions: [
        { id: 's7', title: 'build triage', modified: 5, cwd: '/tmp/demo', snippet: '…the build…' },
      ],
    })
    assert.deepEqual(fakeSessions.searched.at(-1), ['biuld red', 5])
  })

  it('caps search results at 30 by default and 100 at most', async () => {
    await fetch(`${base}/api/sessions/search?q=x`)
    assert.deepEqual(fakeSessions.searched.at(-1), ['x', 30])
    await fetch(`${base}/api/sessions/search?q=x&limit=5000`)
    assert.deepEqual(fakeSessions.searched.at(-1), ['x', 100])
  })

  it('rejects a search without a query', async () => {
    const res = await fetch(`${base}/api/sessions/search`)
    assert.equal(res.status, 400)
  })

  it('names every unnamed chat once: live ones through the session, stored ones on disk', async () => {
    await fetch(`${base}/api/sessions/live-1/messages`)
    const res = await fetch(`${base}/api/sessions/titles`, { method: 'POST' })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      named: 2,
      total: 3,
      usage: { calls: 2, input: 60, output: 10, total: 70, cost: 1 },
    })
    assert.deepEqual(fakeSessions.storedNames, [['old-a', 'Named: india delimitation']])
    assert.equal(/** @type {any} */ (fakeSessions.live.get('live-1')).nameValue, 'Named: live chat')
  })

  it('re-titles named chats too when asked for all, live ones included', async () => {
    const live = /** @type {any} */ (fakeSessions.live.get('live-1'))
    live.nameValue = 'Old Name'
    const res = await fetch(`${base}/api/sessions/titles?all=1`, { method: 'POST' })
    assert.equal(res.status, 200)
    assert.equal(fakeSessions.namedToo, true)
    assert.equal(live.nameValue, 'Named: live chat')
  })

  it("reports a chat's usage, re-opening it from disk if needed", async () => {
    const res = await fetch(`${base}/api/sessions/usage-1/usage`)
    assert.equal(res.status, 200)
    const usage = await res.json()
    assert.equal(usage.context.percent, 17)
    assert.equal(usage.tokens.total, 10)
    assert.equal((await fetch(`${base}/api/sessions/ghost/usage`)).status, 404)
  })

  it('moves a deleted session to the trash through the sessions port', async () => {
    const res = await fetch(`${base}/api/sessions/old-1`, { method: 'DELETE' })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
    assert.ok(fakeSessions.trashed.includes('old-1'))
  })

  it('lists deleted chats through the sessions port', async () => {
    const res = await fetch(`${base}/api/trash`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      sessions: [
        { id: 'gone-1', title: 'deleted chat', modified: 100, cwd: '/tmp/other', trashedAt: 300 },
      ],
    })
  })

  it('restores a deleted chat through the sessions port', async () => {
    const res = await fetch(`${base}/api/trash/gone-1/restore`, { method: 'POST' })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
    assert.deepEqual(fakeSessions.restored, ['gone-1'])
  })

  it('answers restoring a chat that is not in the trash with a JSON 404', async () => {
    const res = await fetch(`${base}/api/trash/ghost/restore`, { method: 'POST' })
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
  })

  it('answers deleting an unknown session with a JSON 404', async () => {
    const res = await fetch(`${base}/api/sessions/ghost`, { method: 'DELETE' })
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
  })

  it('refuses to delete a session while its run is in flight', async () => {
    const prompted = await fetch(`${base}/api/sessions/busy-1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'take your time' }),
    })
    assert.equal(prompted.status, 202)
    const res = await fetch(`${base}/api/sessions/busy-1`, { method: 'DELETE' })
    assert.equal(res.status, 409)
    assert.ok(!fakeSessions.trashed.includes('busy-1'))
  })

  it('forgets the live session it deleted, so later requests 404', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const deleted = await fetch(`${base}/api/sessions/${created.id}`, { method: 'DELETE' })
    assert.equal(deleted.status, 200)
    const res = await fetch(`${base}/api/sessions/${created.id}/messages`)
    assert.equal(res.status, 404)
  })

  it('lists workspaces with the default scratch space first, and the home directory', async () => {
    const res = await fetch(`${base}/api/workspaces`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      home: homedir(),
      defaultPath: defaultWorkspace,
      workspaces: [defaultWorkspace],
    })
  })

  it('creates a workspace at an absolute path and lists it', async () => {
    const res = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: join(stateDir, 'newspace/deep') }),
    })
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { path: join(stateDir, 'newspace/deep') })
    const listed = await (await fetch(`${base}/api/workspaces`)).json()
    assert.deepEqual(listed.workspaces, [defaultWorkspace, join(stateDir, 'newspace/deep')])
  })

  it('expands a leading tilde to the home directory', async () => {
    const res = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '~/pichat-tilde-spec/ws' }),
    })
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { path: `${homedir()}/pichat-tilde-spec/ws` })
  })

  it('returns 200 when the workspace directory already exists', async () => {
    const res = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: stateDir }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { path: stateDir })
  })

  it('rejects relative workspace paths', async () => {
    const res = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'relative/path' }),
    })
    assert.equal(res.status, 400)
  })

  it('rejects workspace paths where a non-directory already exists', async () => {
    const filePath = join(stateDir, 'occupied.txt')
    writeFileSync(filePath, 'x')
    const res = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: filePath }),
    })
    assert.equal(res.status, 400)
  })

  it('lists only non-hidden subdirectories of a path for browsing', async () => {
    mkdirSync(join(stateDir, 'browse/visible'), { recursive: true })
    mkdirSync(join(stateDir, 'browse/.hidden'), { recursive: true })
    writeFileSync(join(stateDir, 'browse/plain-file.txt'), 'x')
    const res = await fetch(`${base}/api/dirs?path=${encodeURIComponent(join(stateDir, 'browse'))}`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      path: join(stateDir, 'browse'),
      dirs: ['visible'],
    })
  })

  it('expands tilde and rejects non-directories when browsing', async () => {
    const tilde = await fetch(`${base}/api/dirs?path=${encodeURIComponent('~')}`)
    assert.equal(tilde.status, 200)
    assert.equal(/** @type {{ path: string }} */ (await tilde.json()).path, homedir())

    const filePath = join(stateDir, 'occupied.txt')
    const fileRes = await fetch(`${base}/api/dirs?path=${encodeURIComponent(filePath)}`)
    assert.equal(fileRes.status, 400)

    const noPath = await fetch(`${base}/api/dirs`)
    assert.equal(noPath.status, 400)
  })

  it('lists recent sessions across workspaces, newest first', async () => {
    const res = await fetch(`${base}/api/sessions/recent?limit=20`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      sessions: [
        { id: 's2', title: 'recent chat', modified: 200, cwd: defaultWorkspace },
        { id: 's3', title: 'project chat', modified: 100, cwd: '/tmp/other' },
      ],
    })
    assert.equal(fakeSessions.recentLimit, 20)
  })

  it('aborts an active session through the sessions port', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/abort`, { method: 'POST' })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
    assert.equal(fakeSessions.lastHandle?.aborted, true)
  })

  it('lists chat models for one provider', async () => {
    const res = await fetch(`${base}/api/models?provider=zai-coding-cn`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      models: [
        GLM,
        {
          provider: 'zai-coding-cn',
          id: 'glm-5.4',
          name: 'GLM 5.4',
          input: ['text', 'image'],
          thinkingLevels: ['low', 'high', 'max'],
        },
      ],
    })
    assert.equal(fakeSessions.listedProvider, 'zai-coding-cn')
  })

  it('reports the model a new chat starts on, before any chat exists', async () => {
    const res = await fetch(`${base}/api/models/default`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { model: GLM })
  })

  it("lists a folder's ranked choices, which one a new chat starts on, and the plan out of quota", async () => {
    const until = Date.now() + 60_000
    quotaBook.mark('zai-coding-cn', until)
    try {
      const res = await fetch(`${base}/api/models/choices?cwd=${encodeURIComponent('/tmp/demo')}`)
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.mode, 'project')
      assert.deepEqual(
        body.choices.map((/** @type {{ label: string }} */ choice) => choice.label),
        ['GLM-5.4 · High', 'GLM-5.3 Flash · Max', 'GLM-5.4 · Medium', 'GLM-5.3 Flash · High'],
      )
      assert.equal(body.default.label, 'GLM-5.4 · High')
      assert.equal(body.out['zai-coding-cn'], until)
    } finally {
      quotaBook.mark('zai-coding-cn', 0)
    }
  })

  it('rejects a choice list without a folder', async () => {
    const res = await fetch(`${base}/api/models/choices`)
    assert.equal(res.status, 400)
  })

  it('rejects a model list without a provider', async () => {
    const res = await fetch(`${base}/api/models`)
    assert.equal(res.status, 400)
  })

  it('switches the model of a session and reports it back', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'glm-5.4' }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { model: GLM })
  })

  it('switches a session to a choice on another plan, with its effort', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'zai-coding-cn', id: 'glm-5.4', thinking: 'max' }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { model: GLM, thinking: 'max' })
    const handle = fakeSessions.lastHandle
    assert.deepEqual(
      [handle?.providerSet, handle?.modelSet, handle?.thinkingSet],
      ['zai-coding-cn', 'glm-5.4', 'max'],
    )
  })

  it('rejects model switches for unknown sessions with a JSON 404', async () => {
    const res = await fetch(`${base}/api/sessions/ghost/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'glm-5.4' }),
    })
    assert.equal(res.status, 404)
  })

  it('rejects model switches without a model id', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(res.status, 400)
  })

  it('rejects model switches to an unknown model id with 400', async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'glm-nope' }),
    })
    assert.equal(res.status, 400)
    assert.ok('error' in (await res.json()))
  })
})

describe("a chat's thinking level", () => {
  /** Create a session and answer its id. */
  const newChat = async () => {
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    return created.id
  }

  it('changes the thinking level and reports the applied one back', async () => {
    const id = await newChat()
    const res = await fetch(`${base}/api/sessions/${id}/thinking`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ level: 'high' }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { level: 'high' })
    assert.equal(fakeSessions.lastHandle?.thinkingSet, 'high')
  })

  it('rejects a level the model does not support, without changing anything', async () => {
    const id = await newChat()
    const before = fakeSessions.lastHandle?.thinkingSet
    const res = await fetch(`${base}/api/sessions/${id}/thinking`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ level: 'medium' }),
    })
    assert.equal(res.status, 400)
    assert.equal(fakeSessions.lastHandle?.thinkingSet, before)
  })

  it('rejects a body without a level', async () => {
    const id = await newChat()
    const res = await fetch(`${base}/api/sessions/${id}/thinking`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(res.status, 400)
  })

  it('answers 404 for an unknown session', async () => {
    const res = await fetch(`${base}/api/sessions/ghost/thinking`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ level: 'high' }),
    })
    assert.equal(res.status, 404)
  })
})

describe('test bench runs over HTTP', () => {
  const captures = createCaptureBroker({ timeoutMs: 2000, benchTimeoutMs: 2000 })
  const benchServer = createServer({
    sessions: fakeSessions,
    publicDir,
    workspacesFile,
    defaultWorkspace,
    captures,
  })
  /** @type {string} */
  let at = ''
  before(async () => {
    await new Promise((resolveListen) => {
      benchServer.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (benchServer.address()).port}`
  })
  after(() => benchServer.closeAllConnections())
  after(() => benchServer.close())

  /**
   * Open the app's stream; `nextRun` resolves with the id of the next bench run sent on it.
   *
   * @param {AbortController} controller closes the stream
   */
  const listen = async (controller) => {
    const res = await fetch(`${at}/api/captures/stream`, { signal: controller.signal })
    const body = /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (res.body))
    return {
      nextRun: async () => {
        for await (const frame of readSse(body)) {
          if (frame.event === 'bench') return /** @type {{ id: string }} */ (frame.data).id
        }
        throw new Error('stream ended')
      },
    }
  }

  /** @param {unknown} plan */
  const start = (plan) =>
    fetch(`${at}/api/bench`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(plan),
    })

  const plan = { page: 'drawer', steps: [{ wait: 10 }] }

  it("plays a posted plan through the app's stream and answers with the page's log and the sheet", async () => {
    const controller = new AbortController()
    const app = await listen(controller)
    const asked = app.nextRun()
    const answer = start(plan)
    const id = await asked
    await fetch(`${at}/api/bench/${id}/log`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ log: [{ step: 1, did: 'wait 10ms' }] }),
    })
    await fetch(`${at}/api/bench/${id}/frames`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('sheet'),
    })
    const res = await answer
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      log: [{ step: 1, did: 'wait 10ms' }],
      sheet: Buffer.from('sheet').toString('base64'),
    })
    controller.abort()
  })

  it('answers with no sheet when the run took no frames', async () => {
    const controller = new AbortController()
    const app = await listen(controller)
    const asked = app.nextRun()
    const answer = start(plan)
    const id = await asked
    await fetch(`${at}/api/bench/${id}/frames`, { method: 'POST' })
    await fetch(`${at}/api/bench/${id}/log`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ log: [] }),
    })
    assert.deepEqual(await (await answer).json(), { log: [], sheet: null })
    controller.abort()
  })

  it('answers with what the app reports when the run fails', async () => {
    const controller = new AbortController()
    const app = await listen(controller)
    const asked = app.nextRun()
    const answer = start(plan)
    const id = await asked
    await fetch(`${at}/api/bench/${id}/log`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'the fixture page did not load in time' }),
    })
    const res = await answer
    assert.equal(res.status, 502)
    assert.match((await res.json()).error, /did not load/)
    controller.abort()
  })

  it('refuses a plan without a page or steps, and a run when the app is not open', async () => {
    assert.equal((await start({ page: 'drawer', steps: [] })).status, 400)
    assert.equal((await start({ steps: [{ wait: 1 }] })).status, 400)
    const closed = await start(plan)
    assert.equal(closed.status, 503)
    assert.match((await closed.json()).error, /not open/)
  })
})

describe('app captures over HTTP', () => {
  const captures = createCaptureBroker({ timeoutMs: 2000 })
  const fixturesDir = new URL('../tools/visual', import.meta.url).pathname
  const captureServer = createServer({
    sessions: fakeSessions,
    publicDir,
    workspacesFile,
    defaultWorkspace,
    captures,
    fixturesDir,
  })
  /** @type {string} */
  let at = ''
  before(async () => {
    await new Promise((resolveListen) => {
      captureServer.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (captureServer.address()).port}`
  })
  after(() => captureServer.closeAllConnections())
  after(() => captureServer.close())

  /**
   * Open the app's capture stream and resolve with the id of the first
   * request that arrives on it.
   *
   * @param {AbortController} controller closes the stream
   */
  const listen = async (controller) => {
    const res = await fetch(`${at}/api/captures/stream`, { signal: controller.signal })
    assert.equal(res.status, 200)
    const body = /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (res.body))
    return {
      nextRequest: async () => {
        for await (const frame of readSse(body)) {
          if (frame.event === 'capture') return /** @type {{ id: string }} */ (frame.data).id
        }
        throw new Error('stream ended')
      },
    }
  }

  it("relays a capture request to the app's stream and the png it posts back", async () => {
    const controller = new AbortController()
    const app = await listen(controller)
    const asked = app.nextRequest()
    const captured = captures.request({ fixture: 'models' })
    const id = await asked
    const posted = await fetch(`${at}/api/captures/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('png bytes'),
    })
    assert.equal(posted.status, 200)
    assert.equal((await captured).toString(), 'png bytes')
    controller.abort()
  })

  it('relays an error the app reports instead of a png', async () => {
    const controller = new AbortController()
    const app = await listen(controller)
    const asked = app.nextRequest()
    const captured = assert.rejects(captures.request({ fixture: 'models' }), /PixelCopy failed/)
    const id = await asked
    await fetch(`${at}/api/captures/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'PixelCopy failed: 2' }),
    })
    await captured
    controller.abort()
  })

  it('answers 404 for a capture nobody is waiting for', async () => {
    const res = await fetch(`${at}/api/captures/ghost`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('late'),
    })
    assert.equal(res.status, 404)
  })

  it('serves fixture pages and the app modules they import, nothing outside them', async () => {
    const page = await fetch(`${at}/tools/visual/models.html`)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /^text\/html/)
    const module = await fetch(`${at}/public/state.js`)
    assert.equal(module.status, 200)
    assert.match(module.headers.get('content-type') ?? '', /^text\/javascript/)
    const escape = await fetch(`${at}/tools/visual/%2e%2e%2f%2e%2e%2fpackage.json`)
    assert.equal(escape.status, 404)
  })

  it('seals a fixture page off from the app: its own opaque origin, no network, the bench agent inside', async () => {
    const page = await fetch(`${at}/tools/visual/models.html`)
    const policy = page.headers.get('content-security-policy') ?? ''
    assert.match(policy, /^sandbox allow-scripts;/)
    assert.doesNotMatch(policy, /allow-same-origin/)
    assert.match(policy, /connect-src 'none'/)
    assert.match(policy, /frame-src 'none'/)
    const html = await page.text()
    assert.match(
      html,
      /<script type="module" src="\/public\/fixture-agent\.js"><\/script>\s*<\/head>/,
    )
  })

  it('lets a sealed fixture load its modules and fonts, which needs CORS from its opaque origin', async () => {
    for (const path of ['/public/state.js', '/tools/visual/fixture.js']) {
      const res = await fetch(`${at}${path}`, { headers: { origin: 'null' } })
      assert.equal(res.headers.get('access-control-allow-origin'), '*', path)
      assert.equal(res.headers.get('access-control-allow-credentials'), null, path)
    }
  })

  it('gives no CORS to the app or its api: only fixture files are shared', async () => {
    const app = await fetch(`${at}/`, { headers: { origin: 'null' } })
    assert.equal(app.headers.get('access-control-allow-origin'), null)
    const api = await fetch(`${at}/api/sessions`, { headers: { origin: 'null' } })
    assert.equal(api.headers.get('access-control-allow-origin'), null)
  })

  it('serves no fixtures when the server has none configured', async () => {
    const res = await fetch(`${base}/tools/visual/models.html`)
    assert.equal(res.status, 404)
  })
})

describe('install cards over HTTP', () => {
  const decisions = createInstallDecisions({ timeoutMs: 2000 })
  const installServer = createServer({
    sessions: fakeSessions,
    publicDir,
    workspacesFile,
    defaultWorkspace,
    installs: decisions,
  })
  /** @type {string} */
  let at = ''
  before(async () => {
    await new Promise((resolveListen) => {
      installServer.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (installServer.address()).port}`
  })
  after(() => installServer.close())

  /**
   * @param {string} id
   * @param {unknown} body
   */
  const tap = (id, body) =>
    fetch(`${at}/api/installs/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it("hands the user's tap to the install waiting for that tool call", async () => {
    const waiting = decisions.wait('call-7', undefined)
    const res = await tap('call-7', { install: true })
    assert.equal(res.status, 200)
    assert.equal(await waiting, 'install')
    const declined = decisions.wait('call-8', undefined)
    await tap('call-8', { install: false })
    assert.equal(await declined, 'decline')
  })

  it('answers 404 when no install is waiting, and 400 for a body without a yes or no', async () => {
    assert.equal((await tap('ghost', { install: true })).status, 404)
    const waiting = decisions.wait('call-9', undefined)
    assert.equal((await tap('call-9', { install: 'yes' })).status, 400)
    await tap('call-9', { install: false })
    await waiting
  })
})

describe('voice input over HTTP', () => {
  const voice = {
    ready: false,
    heard: /** @type {string} */ (''),
    started: false,
    askedChunk: /** @type {number | null} */ (null),
    setupStarts: 0,
    status() {
      return { cli: this.ready, model: this.ready, ready: this.ready }
    },
    setup: {
      running: () => false,
      log: () => ['Downloading whisper.cpp'],
      start() {
        voice.setupStarts += 1
        voice.ready = true
        return Promise.resolve({ ok: true })
      },
    },
    /**
     * @param {Buffer} chunk
     * @param {boolean} start
     */
    appendAudio(chunk, start) {
      if (start) voice.heard = ''
      voice.started = start
      voice.heard += chunk.toString('binary')
      return Promise.resolve()
    },
    /**
     * @param {number} chunk
     */
    transcribeChunk(chunk = 0) {
      voice.askedChunk = chunk
      return Promise.resolve({ text: 'send this message', chunks: 1 })
    },
  }
  const voiceServer = createServer({
    sessions: fakeSessions,
    publicDir,
    workspacesFile,
    defaultWorkspace,
    voice,
  })
  /** @type {string} */
  let at = ''
  before(async () => {
    await new Promise((resolveListen) => {
      voiceServer.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (voiceServer.address()).port}`
  })
  after(() => voiceServer.close())

  it('answers the whisper status and any setup progress', async () => {
    voice.ready = false
    const res = await fetch(`${at}/api/voice`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      cli: false,
      model: false,
      ready: false,
      settingUp: false,
      log: ['Downloading whisper.cpp'],
    })
  })

  it('starts the setup without making the client wait for it', async () => {
    const before = voice.setupStarts
    const res = await fetch(`${at}/api/voice/setup`, { method: 'POST' })
    assert.equal(res.status, 202)
    assert.equal(voice.setupStarts, before + 1)
  })

  it('keeps the pcm chunks the shell streams in, in order', async () => {
    const first = await fetch(`${at}/api/voice/audio`, {
      method: 'POST',
      headers: { 'x-voice-start': '1' },
      body: 'one ',
    })
    const second = await fetch(`${at}/api/voice/audio`, { method: 'POST', body: 'two' })
    assert.equal(first.status, 204)
    assert.equal(second.status, 204)
    assert.equal(voice.started, false, 'only the first chunk is a start')
    assert.equal(voice.heard, 'one two')
  })

  it('transcribes one chunk of the kept recording, without a body', async () => {
    const res = await fetch(`${at}/api/voice/transcribe?chunk=1`, { method: 'POST' })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { text: 'send this message', chunks: 1 })
    assert.equal(voice.askedChunk, 1)
  })

  it('refuses to transcribe before whisper is ready', async () => {
    voice.ready = false
    const res = await fetch(`${at}/api/voice/transcribe`, { method: 'POST' })
    assert.equal(res.status, 409)
    voice.ready = true
  })
})

describe('the artifact view route', () => {
  const sessionsRoot = mkdtempSync(join(tmpdir(), 'pichat-view-spec-'))
  after(() => rmSync(sessionsRoot, { recursive: true, force: true }))
  const artifacts = createArtifactStore(sessionsRoot)
  const server = createServer({
    sessions: fakeSessions,
    publicDir,
    workspacesFile,
    defaultWorkspace,
    quotaBook,
    artifacts,
  })
  /** @type {string} */
  let at = ''
  before(async () => {
    await new Promise((resolveListen) => {
      server.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
  })
  after(() => server.close())

  it('serves a saved html artifact by id behind the sandbox policy', async () => {
    const saved = await artifacts.save({
      sessionId: 'viewing',
      title: 'Clock',
      language: 'html',
      code: '<p>12:00</p>',
    })
    assert.ok(saved.status === 'ok')
    if (saved.status !== 'ok') return
    const res = await fetch(`${at}/view/${saved.artifact.id}`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/)
    assert.equal(res.headers.get('content-security-policy'), ARTIFACT_CSP)
    assert.equal(await res.text(), '<p>12:00</p>')
  })

  it('serves a react artifact with the vendored builds and its code as data', async () => {
    const saved = await artifacts.save({
      sessionId: 'viewing',
      title: 'Leaf',
      language: 'react',
      code: 'export default () => <p>leaf</p>',
    })
    assert.ok(saved.status === 'ok')
    if (saved.status !== 'ok') return
    const res = await fetch(`${at}/view/${saved.artifact.id}`)
    const body = await res.text()
    assert.ok(body.includes('/vendor/artifact/babel.min.js'), 'loads babel')
    assert.ok(body.includes('\\u003cp>leaf\\u003c/p>'), 'code embedded as data')
  })

  it('answers 404 for an artifact id nothing saved', async () => {
    const res = await fetch(`${at}/view/no-such-id`)
    assert.equal(res.status, 404)
    assert.ok('error' in (await res.json()))
  })
})

describe('pi-serve over TLS', () => {
  it("serves its API over https with pi-serve's identity to a client that trusts only that identity", async () => {
    const identity = await loadIdentity(join(stateDir, 'tls-identity'))
    const tlsServer = createServer({
      sessions: fakeSessions,
      publicDir,
      workspacesFile,
      defaultWorkspace,
      tls: { key: identity.key, cert: identity.cert },
    })
    await new Promise((resolveListen) => {
      tlsServer.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    const port = /** @type {import('node:net').AddressInfo} */ (tlsServer.address()).port
    try {
      const status = await new Promise((resolveGet, rejectGet) => {
        httpsGet({ host: '127.0.0.1', port, path: '/api/workspaces', ca: identity.cert }, (res) => {
          res.resume()
          resolveGet(res.statusCode)
        }).on('error', rejectGet)
      })
      assert.equal(status, 200)
    } finally {
      tlsServer.closeAllConnections()
      tlsServer.close()
    }
  })
})

describe('pi-serve answers only paired callers', () => {
  const secret = 'd'.repeat(64)
  /** @type {string[]} */
  const notices = []
  /** @type {import('node:http').Server} */
  let gated
  let at = ''
  before(async () => {
    const pairing = await loadPairing({
      file: join(stateDir, 'paired-clients.json'),
      notify: (text) => notices.push(text),
      newCode: () => '482913',
    })
    gated = createServer({
      sessions: fakeSessions,
      publicDir,
      workspacesFile,
      defaultWorkspace,
      pairing,
    })
    await new Promise((resolveListen) => {
      gated.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (gated.address()).port}`
  })
  after(() => gated.close())

  const cookie = { cookie: `${CLIENT_COOKIE}=${secret}` }

  it('refuses the API and artifacts to a caller that is not paired', async () => {
    const api = await fetch(`${at}/api/workspaces`)
    assert.equal(api.status, 401)
    assert.deepEqual(await api.json(), { error: 'unpaired' })
    assert.equal((await fetch(`${at}/view/some-id`)).status, 401)
    assert.equal((await fetch(`${at}/api/workspaces`, { headers: cookie })).status, 401)
  })

  it('still serves the static page, so the app can show its pairing screen', async () => {
    assert.equal((await fetch(`${at}/`)).status, 200)
  })

  it('pairs the caller whose cookie carries a secret, given the notified code', async () => {
    assert.deepEqual(await (await fetch(`${at}/api/pair`, { headers: cookie })).json(), {
      paired: false,
    })
    const sent = await fetch(`${at}/api/pair/code`, { method: 'POST' })
    assert.equal(sent.status, 200)
    assert.match(notices.at(-1) ?? '', /482 913/)
    const paired = await fetch(`${at}/api/pair`, {
      method: 'POST',
      headers: { ...cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ code: '482913' }),
    })
    assert.equal(paired.status, 200)
    assert.deepEqual(await (await fetch(`${at}/api/pair`, { headers: cookie })).json(), {
      paired: true,
    })
    assert.equal((await fetch(`${at}/api/workspaces`, { headers: cookie })).status, 200)
  })

  it('refuses even a paired secret when the browser says the request came from another site or a sealed frame', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const headers = { ...cookie, 'sec-fetch-site': site }
      const api = await fetch(`${at}/api/workspaces`, { headers })
      assert.equal(api.status, 403, site)
      assert.deepEqual(await api.json(), { error: 'cross-site' })
      assert.equal((await fetch(`${at}/view/some-id`, { headers })).status, 403, site)
      const code = await fetch(`${at}/api/pair/code`, { method: 'POST', headers })
      assert.equal(code.status, 403, site)
    }
    for (const site of ['same-origin', 'none']) {
      const headers = { ...cookie, 'sec-fetch-site': site }
      assert.equal((await fetch(`${at}/api/workspaces`, { headers })).status, 200, site)
    }
  })

  it('answers a code tried when none is waiting with 410 expired', async () => {
    const res = await fetch(`${at}/api/pair`, {
      method: 'POST',
      headers: { cookie: `${CLIENT_COOKIE}=${'e'.repeat(64)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ code: '000000' }),
    })
    assert.equal(res.status, 410)
    assert.deepEqual(await res.json(), { error: 'expired' })
  })
})

describe('the pre-turn pick in the message route', () => {
  /**
   * A server whose one chat sees images and remembers what it was prompted.
   *
   * @param {{ pick: (ask: any) => Promise<{ text: string, images: Array<{ data: string, mimeType: string }> } | null> } | undefined} retina
   * @param {boolean} [sees]
   */
  const wired = async (retina, sees = true) => {
    /** @type {Array<{ text: string, images: unknown }>} */
    const prompts = []
    /** @type {any[]} */
    const asked = []
    const handle = /** @type {any} */ (fakeHandle('r1'))
    handle.prompt = async (/** @type {string} */ text, /** @type {unknown} */ images) => {
      prompts.push({ text, images })
    }
    handle.model = async () => ({ ...GLM, input: sees ? ['text', 'image'] : ['text'] })
    handle.transcript = async () => [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'c1',
            name: 'watch_video',
            args: { url: 'https://youtu.be/kQf7sUyjQ_o' },
          },
        ],
      },
    ]
    const sessions = /** @type {any} */ ({
      ...fakeSessions,
      create: async () => handle,
      open: async () => handle,
    })
    const retinaPort =
      retina === undefined
        ? undefined
        : { pick: (/** @type {any} */ ask) => (asked.push(ask), retina.pick(ask)) }
    const server = createServer({
      sessions,
      publicDir,
      workspacesFile,
      defaultWorkspace,
      retina: retinaPort,
    })
    await new Promise((resolveListen) => {
      server.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    /** @param {{ text: string, images?: unknown[] }} body */
    const send = async (body) =>
      fetch(`${base}/api/sessions/${created.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    return {
      prompts,
      asked,
      send,
      close: () => new Promise((resolve) => server.close(() => resolve(null))),
    }
  }

  it("adds the pick's line and pictures to the message, the user's photos first", async () => {
    const { prompts, asked, send, close } = await wired({
      pick: async () => ({
        text: '[retina] "the horse" → terms: horse · sent 0:25–0:35 (frames at 0:25)',
        images: [{ data: 'cmV0aW5h', mimeType: 'image/jpeg' }],
      }),
    })
    const photo = { data: 'cGhvdG8=', mimeType: 'image/jpeg' }
    const res = await send({ text: 'the horse', images: [photo] })
    assert.equal(res.status, 202)
    assert.equal(
      prompts[0]?.text,
      'the horse\n\n[retina] "the horse" → terms: horse · sent 0:25–0:35 (frames at 0:25)',
    )
    assert.deepEqual(prompts[0]?.images, [photo, { data: 'cmV0aW5h', mimeType: 'image/jpeg' }])
    assert.equal(asked.length, 1)
    assert.equal(asked[0].session, 'r1')
    assert.equal(asked[0].text, 'the horse')
    assert.equal(asked[0].photos, 1)
    assert.equal(asked[0].sees, true)
    assert.deepEqual(asked[0].context, { tokens: 34000, window: 200000, percent: 17 })
    assert.equal(asked[0].transcript[0].content[0].name, 'watch_video')
    await close()
  })

  it('leaves the message alone when the pick has nothing, or when there is no pick', async () => {
    const quiet = await wired({ pick: async () => null })
    await quiet.send({ text: 'hello there' })
    assert.equal(quiet.prompts[0]?.text, 'hello there')
    assert.deepEqual(quiet.prompts[0]?.images, [])
    await quiet.close()
    const bare = await wired(undefined)
    await bare.send({ text: 'hello there' })
    assert.equal(bare.asked.length, 0)
    assert.equal(bare.prompts[0]?.text, 'hello there')
    await bare.close()
  })

  it('asks the pick for a text-only model too, and sends only its line', async () => {
    const { prompts, asked, send, close } = await wired(
      { pick: async () => ({ text: '[retina] "the horse" → terms: horse', images: [] }) },
      false,
    )
    const res = await send({ text: 'the horse' })
    assert.equal(res.status, 202)
    assert.equal(asked[0]?.sees, false)
    assert.equal(prompts[0]?.text, 'the horse\n\n[retina] "the horse" → terms: horse')
    assert.deepEqual(prompts[0]?.images, [])
    await close()
  })

  it('names the video a message uploads to the pick, by its key', async () => {
    /** @type {any[]} */
    const asked = []
    const id = 'a'.repeat(64)
    const handle = /** @type {any} */ (fakeHandle('r2'))
    /** @type {Array<{ text: string, images: unknown }>} */
    const prompts = []
    handle.prompt = async (/** @type {string} */ text, /** @type {unknown} */ images) => {
      prompts.push({ text, images })
    }
    handle.model = async () => ({ ...GLM, input: ['text', 'image'] })
    const server = createServer({
      sessions: /** @type {any} */ ({
        ...fakeSessions,
        create: async () => handle,
        open: async () => handle,
      }),
      publicDir,
      workspacesFile,
      defaultWorkspace,
      files: /** @type {any} */ ({
        open: async (/** @type {string} */ openId, /** @type {string} */ name) => ({
          id: openId,
          name,
          kind: 'video',
          bytes: 1,
          path: `/files/${name}`,
        }),
        blockFor: async () =>
          '<document name="clip.mp4" kind="video" key="aaaaaaaaaaaaaaaa"></document>',
      }),
      retina: {
        pick: (/** @type {any} */ ask) => {
          asked.push(ask)
          return Promise.resolve({
            text: '[retina] the uploaded video "clip.mp4" → sent 0:00–0:45 (shot sheets 1 of 1)',
            images: [],
          })
        },
      },
    })
    await new Promise((resolveListen) => {
      server.listen({ host: '127.0.0.1', port: 0 }, () => resolveListen(null))
    })
    const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
    const created = await (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: '/tmp/demo' }),
      })
    ).json()
    const res = await fetch(`${base}/api/sessions/${created.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'have a look', documents: [{ id, name: 'clip.mp4' }] }),
    })
    assert.equal(res.status, 202)
    assert.deepEqual(asked[0]?.uploads, ['a'.repeat(16)])
    assert.equal(
      prompts[0]?.text,
      '<document name="clip.mp4" kind="video" key="aaaaaaaaaaaaaaaa"></document>\n\nhave a look\n\n[retina] the uploaded video "clip.mp4" → sent 0:00–0:45 (shot sheets 1 of 1)',
    )
    await new Promise((resolve) => server.close(() => resolve(null)))
  })

  it('keeps serving when the pick throws', async () => {
    const { prompts, send, close } = await wired({
      pick: async () => {
        throw new Error('sqlite locked')
      },
    })
    const res = await send({ text: 'the horse' })
    assert.equal(res.status, 202)
    assert.equal(prompts[0]?.text, 'the horse')
    await close()
  })
})
