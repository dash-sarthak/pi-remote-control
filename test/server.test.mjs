import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createServer } from '../src/server.mjs'

const publicDir = new URL('../public', import.meta.url).pathname
const stateDir = join(tmpdir(), 'pitalk-server-spec')
mkdirSync(stateDir, { recursive: true })
const workspacesFile = join(stateDir, 'workspaces.json')
const defaultWorkspace = join(stateDir, 'conversations')
rmSync(workspacesFile, { force: true })
after(() => {
  rmSync(stateDir, { recursive: true, force: true })
  rmSync(join(homedir(), 'pitalk-tilde-spec'), { recursive: true, force: true })
})

/** @type {import('../src/server.mjs').SessionsPort & { listed: string[], created: string[], opened: string[], recentLimit: number | null, lastHandle: import('../src/server.mjs').SessionHandle & { aborted: boolean } | null }} */
const fakeSessions = {
  listed: /** @type {string[]} */ ([]),
  created: /** @type {string[]} */ ([]),
  opened: /** @type {string[]} */ ([]),
  recentLimit: /** @type {number | null} */ (null),
  /** @type {import('../src/server.mjs').SessionHandle & { aborted: boolean } | null} */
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
    this.opened.push(id)
    return fakeHandle(id)
  },
  async recent(/** @type {number} */ limit) {
    this.recentLimit = limit
    return [
      { id: 's2', title: 'recent chat', modified: 200, cwd: defaultWorkspace },
      { id: 's3', title: 'project chat', modified: 100, cwd: '/tmp/other' },
    ]
  },
}

/**
 * A session handle whose prompt streams deltas, tool frames, then settles.
 * @param {string} id
 * @returns {import('../src/server.mjs').SessionHandle & { aborted: boolean }}
 */
const fakeHandle = (id) => {
  /** @type {((event: {type: string, text?: string, name?: string}) => void) | null} */
  let listener = null
  let aborted = false
  return {
    id,
    subscribe(/** @type {import('../src/server.mjs').SessionListener} */ fn) {
      listener = fn
      return () => {
        listener = null
      }
    },
    async prompt() {
      listener?.({ type: 'delta', text: 'Hello' })
      listener?.({ type: 'tool_start', name: 'read' })
      listener?.({ type: 'tool_end', name: 'read' })
      listener?.({ type: 'delta', text: ' world' })
      listener?.({ type: 'settled' })
    },
    async abort() {
      aborted = true
    },
    async transcript() {
      return []
    },
    get aborted() {
      return aborted
    },
  }
}

const server = createServer({ sessions: fakeSessions, publicDir, workspacesFile, defaultWorkspace })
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
    assert.deepEqual(await res.json(), { id: 's2' })
    assert.deepEqual(fakeSessions.created, ['/tmp/demo'])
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
    assert.deepEqual(await res.json(), { id: 's1' })
    assert.deepEqual(fakeSessions.opened, ['s1'])
  })

  it('streams a prompt as SSE deltas and ends at settled', async () => {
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
      body: JSON.stringify({ text: 'hi' }),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
    assert.equal(
      await res.text(),
      'event: delta\ndata: {"text":"Hello"}\n\nevent: tool\ndata: {"phase":"start","name":"read"}\n\nevent: tool\ndata: {"phase":"end","name":"read"}\n\nevent: delta\ndata: {"text":" world"}\n\nevent: settled\ndata: {}\n\n',
    )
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

  it('lists workspaces with the default scratch space first', async () => {
    const res = await fetch(`${base}/api/workspaces`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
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
      body: JSON.stringify({ path: '~/pitalk-tilde-spec/ws' }),
    })
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), { path: `${homedir()}/pitalk-tilde-spec/ws` })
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
})
