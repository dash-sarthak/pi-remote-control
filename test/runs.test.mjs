import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createServer } from '../src/server.mjs'

/**
 * @typedef {import('../src/server.mjs').SessionHandle} SessionHandle
 * @typedef {import('../public/conversation.js').WireEvent} WireEvent
 * @typedef {import('../public/conversation.js').WireMessage} WireMessage
 */

const stateDir = join(tmpdir(), 'pitalk-runs-spec')
mkdirSync(stateDir, { recursive: true })
after(() => rmSync(stateDir, { recursive: true, force: true }))

/**
 * A session whose prompt stays in flight until the spec finishes it.
 * @param {string} id
 */
const controllableHandle = (id) => {
  /** @type {Set<(event: WireEvent) => void>} */
  const listeners = new Set()
  /** @type {WireMessage[]} */
  const messages = [{ role: 'user', text: 'earlier' }]
  /** @type {() => void} */
  let finish = () => {}
  /** @type {(error: Error) => void} */
  let reject = () => {}
  const handle = {
    id,
    prompts: /** @type {string[]} */ ([]),
    subscribe(/** @type {(event: WireEvent) => void} */ fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    /** @param {WireEvent} event */
    emit(event) {
      for (const fn of listeners) fn(event)
    },
    async prompt(/** @type {string} */ text) {
      handle.prompts.push(text)
      messages.push({ role: 'user', text })
      await new Promise((resolve, fail) => {
        finish = () => resolve(null)
        reject = fail
      })
    },
    /** Settle the in-flight prompt the way pi does. */
    settle() {
      handle.emit({ type: 'settled' })
      finish()
    },
    /** @param {Error} error */
    crash(error) {
      reject(error)
    },
    abort: async () => {},
    transcript: async () => messages.slice(),
  }
  return handle
}

/** @type {Map<string, ReturnType<typeof controllableHandle>>} */
const handles = new Map()
let opens = 0
const server = createServer({
  sessions: {
    list: async () => [],
    recent: async () => [],
    async create() {
      const handle = controllableHandle(`s${handles.size + 1}`)
      handles.set(handle.id, handle)
      return handle
    },
    async open(/** @type {string} */ id) {
      opens += 1
      const handle = controllableHandle(id)
      handles.set(id, handle)
      return handle
    },
  },
  publicDir: new URL('../public', import.meta.url).pathname,
  workspacesFile: join(stateDir, 'workspaces.json'),
  defaultWorkspace: join(stateDir, 'conversations'),
})
await new Promise((ready) => server.listen({ host: '127.0.0.1', port: 0 }, () => ready(null)))
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
after(() => server.close())

/** @returns {Promise<ReturnType<typeof controllableHandle>>} */
const newSession = async () => {
  const res = await fetch(`${base}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd: '/tmp/demo' }),
  })
  const { id } = await res.json()
  return /** @type {ReturnType<typeof controllableHandle>} */ (handles.get(id))
}

/**
 * @param {string} id
 * @param {string} text
 */
const prompt = (id, text) =>
  fetch(`${base}/api/sessions/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })

/**
 * Read an attach stream's frames until it ends.
 * @param {Response} res
 * @returns {Promise<Array<{ event: string, data: any }>>}
 */
const framesOf = async (res) =>
  (await res.text())
    .split('\n\n')
    .filter((block) => block !== '')
    .map((block) => {
      const [eventLine = '', dataLine = ''] = block.split('\n')
      return { event: eventLine.slice(7), data: JSON.parse(dataLine.slice(6)) }
    })

/** @param {string} id */
const attach = (id) => fetch(`${base}/api/sessions/${id}/stream`)

describe('a session run', () => {
  it('starts on a prompt without waiting for the agent to finish', async () => {
    const handle = await newSession()
    const res = await prompt(handle.id, 'go')
    assert.equal(res.status, 202)
    assert.deepEqual(handle.prompts, ['go'])
    handle.settle()
  })

  it('replays the in-flight run to a client that attaches midway, then streams live to settled', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'go')
    handle.emit({ type: 'message_start' })
    const pending = attach(handle.id)
    const res = await pending
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
    handle.emit({ type: 'block_start', index: 0, kind: 'thinking' })
    handle.settle()
    assert.deepEqual(await framesOf(res), [
      { event: 'snapshot', data: { running: true, messages: [{ role: 'user', text: 'earlier' }] } },
      { event: 'user_message', data: { text: 'go' } },
      { event: 'message_start', data: {} },
      { event: 'block_start', data: { index: 0, kind: 'thinking' } },
      { event: 'settled', data: {} },
    ])
  })

  it('serves every attached client, so a dropped connection can come back', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'go')
    const first = await attach(handle.id)
    handle.emit({ type: 'message_start' })
    const second = await attach(handle.id)
    handle.settle()
    const [a, b] = await Promise.all([framesOf(first), framesOf(second)])
    assert.deepEqual(
      a.map((frame) => frame.event),
      b.map((frame) => frame.event),
    )
    assert.deepEqual(
      b.map((frame) => frame.event),
      ['snapshot', 'user_message', 'message_start', 'settled'],
    )
  })

  it('answers an idle session with its full transcript and settles at once', async () => {
    const handle = await newSession()
    assert.deepEqual(await framesOf(await attach(handle.id)), [
      {
        event: 'snapshot',
        data: { running: false, messages: [{ role: 'user', text: 'earlier' }] },
      },
      { event: 'settled', data: {} },
    ])
  })

  it('refuses a second prompt while a run is in flight', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'one')
    const res = await prompt(handle.id, 'two')
    assert.equal(res.status, 409)
    handle.settle()
  })

  it('reports a failed prompt as an error frame and settles', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'go')
    const res = await attach(handle.id)
    handle.crash(new Error('provider down'))
    const frames = await framesOf(res)
    assert.deepEqual(frames.slice(-2), [
      { event: 'error', data: { message: 'Error: provider down' } },
      { event: 'settled', data: {} },
    ])
  })

  it('reuses the live session when it is opened again', async () => {
    const handle = await newSession()
    const before = opens
    const res = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: '/tmp/demo', id: handle.id }),
    })
    assert.deepEqual(await res.json(), { id: handle.id })
    assert.equal(opens, before)
  })

  it('rejects attaching to an unknown session with a JSON 404', async () => {
    const res = await attach('ghost')
    assert.equal(res.status, 404)
  })
})
