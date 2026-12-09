import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createFileStore } from '../src/files.mjs'
import { createServer } from '../src/server.mjs'

/**
 * @typedef {import('../src/server.mjs').SessionHandle} SessionHandle
 * @typedef {import('../public/conversation.js').WireEvent} WireEvent
 * @typedef {import('../public/conversation.js').WireMessage} WireMessage
 */

const stateDir = join(tmpdir(), 'pichat-runs-spec')
mkdirSync(stateDir, { recursive: true })
after(() => rmSync(stateDir, { recursive: true, force: true }))

/** A model that cannot see photos. */
const GLM = {
  provider: 'zai-coding-cn',
  id: 'glm-5.3',
  name: 'GLM 5.3',
  input: ['text'],
  thinkingLevels: ['low', 'high', 'max'],
}

/** The model a fresh fake session ends on: the server sets the default choice. */
const DEFAULT = { ...GLM, id: 'glm-5.4', name: 'GLM 5.4', input: ['text', 'image'] }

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
    promptImages: /** @type {unknown[]} */ ([]),
    modelInfo: GLM,
    subscribe(/** @type {(event: WireEvent) => void} */ fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    /** @param {WireEvent} event */
    emit(event) {
      for (const fn of listeners) fn(event)
    },
    async prompt(/** @type {string} */ text, /** @type {unknown} */ images) {
      handle.prompts.push(text)
      handle.promptImages.push(images)
      messages.push({ role: 'user', text })
      await new Promise((resolve, fail) => {
        finish = () => resolve(null)
        reject = fail
      })
    },
    model: async () => handle.modelInfo,
    thinkingLevel: async () => 'off',
    async setThinkingLevel(/** @type {string} */ level) {
      return level
    },
    async setModel(/** @type {string} */ modelId) {
      if (modelId !== 'glm-5.4') throw new Error(`no such model: ${modelId}`)
      handle.modelInfo = { ...DEFAULT, id: modelId }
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
    steers: /** @type {unknown[]} */ ([]),
    /** @type {Promise<void> | null} */
    steerGate: null,
    /** @type {() => void} */
    releaseSteers: () => {},
    /** Make steer calls wait until the spec releases them. */
    holdSteers() {
      handle.steerGate = new Promise((resolve) => {
        handle.releaseSteers = () => resolve()
      })
    },
    async steer(/** @type {string} */ text, /** @type {unknown} */ images) {
      if (handle.steerGate !== null) await handle.steerGate
      handle.steers.push([text, images])
      handle.queued.push(text)
    },
    /** Commands run, each held until the spec finishes it. */
    bashes: /** @type {Array<{ command: string, id: string, excluded: boolean }>} */ ([]),
    /** @type {(result: { output: string, exitCode: number | null, cancelled: boolean }) => void} */
    finishBash: () => {},
    bashStopped: 0,
    async bash(
      /** @type {string} */ command,
      /** @type {string} */ bashId,
      /** @type {boolean} */ excluded,
    ) {
      handle.bashes.push({ command, id: bashId, excluded })
      return new Promise((resolve) => {
        handle.finishBash = resolve
      })
    },
    abortBash() {
      handle.bashStopped += 1
      handle.finishBash({ output: '', exitCode: null, cancelled: true })
    },
    queued: /** @type {string[]} */ ([]),
    cleared: 0,
    async clearQueue() {
      handle.cleared += 1
      const waiting = handle.queued
      handle.queued = []
      return waiting
    },
    transcript: async () => messages.slice(),
    /** Begin with an empty transcript, as a brand-new chat does. */
    forgetHistory() {
      messages.length = 0
    },
    usage: async () => ({
      context: null,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
      messages: { user: 0, assistant: 0 },
      toolCalls: 0,
    }),
    nameValue: /** @type {string | null} */ (null),
    name: async () => handle.nameValue,
    async rename(/** @type {string} */ name) {
      handle.nameValue = name
    },
  }
  return handle
}

/** Titles the fake namer was asked for, and how the spec answers them. */
const naming = {
  asked: /** @type {string[]} */ ([]),
  /** @type {(title: string | null) => void} */
  answer: () => {},
  /** @param {string} firstMessage */
  suggest(firstMessage) {
    naming.asked.push(firstMessage)
    return new Promise((resolve) => {
      naming.answer = resolve
    })
  },
}

/** Names the fake notifier was handed, one entry per detached settle. */
const notifications = {
  sent: /** @type {Array<string | null>} */ ([]),
}

/** @type {Map<string, ReturnType<typeof controllableHandle>>} */
const handles = new Map()
let opens = 0
/**
 * Paths the fake pdftotext was run on.
 *
 * @type {string[]}
 */
const pdfReads = []
const server = createServer({
  sessions: {
    list: async () => [],
    recent: async () => [],
    listModels: async () => [],
    defaultModel: async () => null,
    trash: async () => false,
    listTrash: async () => [],
    restore: async () => false,
    search: async () => [],
    suggestTitle: (/** @type {string} */ firstMessage) => naming.suggest(firstMessage),
    namingCandidates: async () => [],
    titleUsage: () => ({ calls: 0, input: 0, output: 0, total: 0, cost: 0 }),
    renameStored: async () => false,
    async create() {
      const handle = controllableHandle(`s${handles.size + 1}`)
      handles.set(handle.id, handle)
      return handle
    },
    async open(/** @type {string} */ id) {
      if (id === 'ghost') throw new Error(`no session with id ${id}`)
      opens += 1
      const handle = controllableHandle(id)
      handles.set(id, handle)
      return handle
    },
  },
  notify: (name) => notifications.sent.push(name),
  publicDir: new URL('../public', import.meta.url).pathname,
  workspacesFile: join(stateDir, 'workspaces.json'),
  defaultWorkspace: join(stateDir, 'conversations'),
  files: createFileStore(join(stateDir, 'files'), {
    pdftotext: async (path) => {
      pdfReads.push(path)
      const filler = 'a line of the annual report about nothing in particular\n'.repeat(500)
      return path.endsWith('report.pdf')
        ? { status: 'ok', text: `${filler}\f${filler}\n\nThe zebra lives on page two.\n\f` }
        : { status: 'ok', text: 'Electricity bill, total due 4,210\f' }
    },
  }),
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
 * @param {unknown[]} [images]
 */
const prompt = (id, text, images) =>
  fetch(`${base}/api/sessions/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(images === undefined ? { text } : { text, images }),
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

/** Let pending promise callbacks run. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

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
      {
        event: 'snapshot',
        data: {
          running: true,
          messages: [{ role: 'user', text: 'earlier' }],
          model: DEFAULT,
          title: null,
          thinking: 'off',
        },
      },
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
        data: {
          running: false,
          messages: [{ role: 'user', text: 'earlier' }],
          model: DEFAULT,
          title: null,
          thinking: 'off',
        },
      },
      { event: 'settled', data: {} },
    ])
  })

  it('carries the thinking level in snapshots', async () => {
    const handle = await newSession()
    const [snapshot] = await framesOf(await attach(handle.id))
    assert.equal(snapshot?.data.thinking, 'off')
  })

  it('queues a prompt sent while a run is in flight for the agent to read at its next step', async () => {
    const handle = await newSession()
    handle.modelInfo = { ...GLM, input: ['text', 'image'] }
    await prompt(handle.id, 'one')
    const res = await prompt(handle.id, 'two', [{ data: 'aGk', mimeType: 'image/png' }])
    assert.equal(res.status, 202)
    assert.deepEqual(await res.json(), { ok: true, queued: true })
    assert.deepEqual(handle.prompts, ['one'])
    assert.deepEqual(handle.steers, [['two', [{ data: 'aGk', mimeType: 'image/png' }]]])
    handle.settle()
  })

  it('streams the queue and each message the agent picks up, echoing the prompt only once', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'go')
    const res = await attach(handle.id)
    handle.emit({ type: 'user_message', text: 'go' })
    handle.emit({ type: 'queue', messages: ['two'] })
    handle.emit({ type: 'queue', messages: [] })
    handle.emit({ type: 'user_message', text: 'two' })
    handle.settle()
    assert.deepEqual((await framesOf(res)).slice(1), [
      { event: 'user_message', data: { text: 'go' } },
      { event: 'queue', data: { messages: ['two'] } },
      { event: 'queue', data: { messages: [] } },
      { event: 'user_message', data: { text: 'two' } },
      { event: 'settled', data: {} },
    ])
  })

  it('starts a fresh run when the run settles while a message is being queued', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'one')
    handle.holdSteers()
    const sending = prompt(handle.id, 'two')
    await tick()
    handle.settle()
    handle.releaseSteers()
    assert.equal((await sending).status, 202)
    await tick()
    assert.deepEqual(handle.prompts, ['one', 'two'])
    assert.equal(handle.cleared, 1)
    handle.settle()
  })

  it('stops a run by emptying its queue and handing the waiting messages back', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'one')
    handle.queued = ['two', 'three']
    const res = await fetch(`${base}/api/sessions/${handle.id}/abort`, { method: 'POST' })
    assert.deepEqual(await res.json(), { ok: true, restored: ['two', 'three'] })
    assert.equal(handle.cleared, 1)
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
    assert.deepEqual(await res.json(), { id: handle.id, model: DEFAULT, thinking: 'off' })
    assert.equal(opens, before)
  })

  it('sends photo attachments with the prompt and echoes them in the user message', async () => {
    const handle = await newSession()
    handle.modelInfo = { ...GLM, id: 'glm-5.4', input: ['text', 'image'] }
    const photo = { data: 'aGk', mimeType: 'image/png' }
    const res = await prompt(handle.id, 'see this', [photo])
    assert.equal(res.status, 202)
    assert.deepEqual(handle.promptImages, [[photo]])
    const stream = await attach(handle.id)
    handle.settle()
    const frames = await framesOf(stream)
    assert.deepEqual(
      frames.map((frame) => frame.event),
      ['snapshot', 'user_message', 'settled'],
    )
    assert.deepEqual(frames[1]?.data, { text: 'see this', images: [photo] })
  })

  it('refuses photos for a model that cannot see them, without prompting', async () => {
    const handle = await newSession()
    handle.modelInfo = GLM
    const res = await prompt(handle.id, 'see', [{ data: 'aGk', mimeType: 'image/png' }])
    assert.equal(res.status, 422)
    const body = await res.json()
    assert.equal(body.model?.id, 'glm-5.3')
    assert.deepEqual(handle.prompts, [])
  })

  it('allows photos once the model is switched to one that sees them', async () => {
    const handle = await newSession()
    handle.modelInfo = GLM
    await fetch(`${base}/api/sessions/${handle.id}/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'glm-5.4' }),
    })
    const res = await prompt(handle.id, 'see', [{ data: 'aGk', mimeType: 'image/png' }])
    assert.equal(res.status, 202)
    handle.settle()
  })

  it('takes up to ten photos with a prompt and refuses eleven', async () => {
    const handle = await newSession()
    await fetch(`${base}/api/sessions/${handle.id}/model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'glm-5.4' }),
    })
    const photos = (/** @type {number} */ n) =>
      Array.from({ length: n }, () => ({ data: 'aGk', mimeType: 'image/jpeg' }))
    const eleven = await prompt(handle.id, 'see', photos(11))
    assert.equal(eleven.status, 400)
    assert.deepEqual(await eleven.json(), { error: 'at most ten photos are allowed' })
    const ten = await prompt(handle.id, 'see', photos(10))
    assert.equal(ten.status, 202)
    handle.settle()
  })

  it('rejects prompts whose image attachments are malformed', async () => {
    const handle = await newSession()
    const bad = [
      [{ data: 'aGk', mimeType: 'text/plain' }],
      [{ data: 42, mimeType: 'image/png' }],
      [{ mimeType: 'image/png' }],
      ['not an object'],
    ]
    for (const images of bad) {
      const res = await prompt(handle.id, 'see', images)
      assert.equal(res.status, 400)
    }
    assert.deepEqual(handle.prompts, [])
  })

  it('rejects attaching to an unknown session with a JSON 404', async () => {
    const res = await attach('ghost')
    assert.equal(res.status, 404)
  })
})

/**
 * Upload a document the way the app does.
 * @param {string} name
 * @param {string | Uint8Array} body
 */
const upload = (name, body) =>
  fetch(`${base}/api/files?name=${encodeURIComponent(name)}`, {
    method: 'PUT',
    body: typeof body === 'string' ? body : new Blob([new Uint8Array(body)]),
  })

/**
 * @param {string} id
 * @param {string} text
 * @param {unknown} documents
 */
const promptWithDocuments = (id, text, documents) =>
  fetch(`${base}/api/sessions/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, documents }),
  })

describe('a shell command of yours', () => {
  /**
   * @param {string} id
   * @param {unknown} body
   */
  const runBash = (id, body) =>
    fetch(`${base}/api/sessions/${id}/bash`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('runs as a run of its own: started, its output, how it ended, then settled', async () => {
    const handle = await newSession()
    const res = await runBash(handle.id, { command: 'ls', excluded: true })
    assert.equal(res.status, 202)
    const ran = /** @type {{ command: string, id: string, excluded: boolean }} */ (handle.bashes[0])
    assert.deepEqual({ ...ran, id: '' }, { command: 'ls', id: '', excluded: true })
    const stream = await attach(handle.id)
    handle.emit({ type: 'bash_output', id: ran.id, delta: 'a\n' })
    handle.finishBash({ output: 'a\n', exitCode: 0, cancelled: false })
    const frames = await framesOf(stream)
    assert.deepEqual(frames.slice(1), [
      { event: 'bash_start', data: { id: ran.id, command: 'ls', excluded: true } },
      { event: 'bash_output', data: { id: ran.id, delta: 'a\n' } },
      { event: 'bash_end', data: { id: ran.id, output: 'a\n', exitCode: 0, cancelled: false } },
      { event: 'settled', data: {} },
    ])
  })

  it('refuses a command that is not a non-empty string', async () => {
    const handle = await newSession()
    assert.equal((await runBash(handle.id, { command: '  ' })).status, 400)
    assert.equal((await runBash(handle.id, {})).status, 400)
    assert.deepEqual(handle.bashes, [])
  })

  it('stops a running command with the stop button', async () => {
    const handle = await newSession()
    await runBash(handle.id, { command: 'sleep 99' })
    await fetch(`${base}/api/sessions/${handle.id}/abort`, { method: 'POST' })
    assert.equal(handle.bashStopped, 1)
    await tick()
    assert.deepEqual(
      (await framesOf(await attach(handle.id))).map((frame) => frame.event),
      ['snapshot', 'settled'],
      'the stopped command settled its run',
    )
  })

  it('runs inside a reply that is streaming, leaving the reply to settle the run', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'go')
    const stream = await attach(handle.id)
    await runBash(handle.id, { command: 'pwd' })
    handle.finishBash({ output: '/tmp\n', exitCode: 0, cancelled: false })
    await tick()
    handle.settle()
    assert.deepEqual(
      (await framesOf(stream)).map((frame) => frame.event),
      ['snapshot', 'user_message', 'bash_start', 'bash_end', 'settled'],
    )
  })
})

describe('documents with a prompt', () => {
  it('stores an uploaded text file and answers with how to send it', async () => {
    const res = await upload('notes.md', '# Notes\nbuy milk\n')
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.deepEqual(Object.keys(body).sort(), ['bytes', 'id', 'kind', 'name', 'size'])
    assert.deepEqual(
      [body.name, body.kind, body.size, body.bytes],
      ['notes.md', 'text', '17 B', 17],
    )
  })

  it('keeps serving after an upload is cancelled partway', async () => {
    const { request } = await import('node:http')
    await new Promise((done) => {
      const req = request(`${base}/api/files?name=cut.txt`, {
        method: 'PUT',
        headers: { 'content-length': '100000' },
      })
      req.on('error', () => done(null))
      req.write('partial text', () => setTimeout(() => req.destroy(), 50))
    })
    await tick()
    const res = await upload('after.txt', 'still here')
    assert.equal(res.status, 201)
  })

  it('refuses an upload that is not a document, with the reason', async () => {
    const res = await upload('x.zip', new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))
    assert.equal(res.status, 415)
    assert.match((await res.json()).error, /can't read x.zip/)
  })

  it('puts the document ahead of what the user typed, as the model reads it', async () => {
    const { id, name } = await (await upload('notes.md', 'buy milk\n')).json()
    const handle = await newSession()
    const res = await promptWithDocuments(handle.id, 'what do I need?', [{ id, name }])
    assert.equal(res.status, 202)
    const sent = handle.prompts[0] ?? ''
    assert.match(
      sent,
      /^<document name="notes.md" kind="text" size="9 B" lines="1" path="[^"]+" chars="9">\nbuy milk\n\n<\/document>\n\nwhat do I need\?$/,
    )
    handle.settle()
  })

  it('refuses a document that was never uploaded, and more than four', async () => {
    const handle = await newSession()
    const ghost = await promptWithDocuments(handle.id, 'hi', [
      { id: 'f'.repeat(64), name: 'a.txt' },
    ])
    assert.equal(ghost.status, 400)
    assert.deepEqual(await ghost.json(), { error: 'a document was not found; upload it again' })
    const { id, name } = await (await upload('n.txt', 'n')).json()
    const five = await promptWithDocuments(handle.id, 'hi', Array(5).fill({ id, name }))
    assert.equal(five.status, 400)
    assert.deepEqual(await five.json(), { error: 'at most four documents are allowed' })
    assert.deepEqual(handle.prompts, [])
  })

  it('starts reading a PDF the moment its upload ends, before it is sent', async () => {
    const res = await upload('bill.pdf', '%PDF-1.7\nbill\n')
    assert.equal(res.status, 201)
    const { id, name, kind } = await res.json()
    assert.equal(kind, 'pdf')
    await tick()
    assert.equal(pdfReads.length, 1)
    const handle = await newSession()
    await promptWithDocuments(handle.id, 'how much do I owe?', [{ id, name }])
    assert.match(handle.prompts[0] ?? '', /--- page 1 of 1 ---\nElectricity bill, total due 4,210/)
    assert.equal(pdfReads.length, 1)
    handle.settle()
  })

  it('picks the passages of a long PDF by what the user typed', async () => {
    const { id, name } = await (await upload('report.pdf', '%PDF-1.7\nreport\n')).json()
    const handle = await newSession()
    await promptWithDocuments(handle.id, 'where does the zebra live?', [{ id, name }])
    assert.match(handle.prompts[0] ?? '', /--- page 2 of 2 ---\nThe zebra lives on page two\./)
    handle.settle()
  })

  it("names a chat from the document's details, not its whole text", async () => {
    const { id, name } = await (await upload('plan.md', 'secret body\n')).json()
    const handle = await newSession()
    handle.forgetHistory()
    naming.asked = []
    await promptWithDocuments(handle.id, 'tidy this', [{ id, name }])
    await tick()
    assert.deepEqual(naming.asked, [
      '<document name="plan.md" kind="text" size="12 B" lines="1">\n\ntidy this',
    ])
    naming.answer(null)
    await tick()
    handle.settle()
  })
})

describe('naming a chat', () => {
  it('names an unnamed chat from its first message while the run streams, telling clients', async () => {
    const handle = await newSession()
    naming.asked = []
    await prompt(handle.id, 'go')
    const stream = await attach(handle.id)
    await tick()
    assert.deepEqual(naming.asked, ['earlier'], 'the first user message names the chat')
    naming.answer('Earlier Things')
    await tick()
    handle.settle()
    const frames = await framesOf(stream)
    assert.equal(handle.nameValue, 'Earlier Things')
    assert.deepEqual(frames.find((frame) => frame.event === 'title')?.data, {
      title: 'Earlier Things',
    })
  })

  it("leaves a named chat's name alone", async () => {
    const handle = await newSession()
    handle.nameValue = 'Kept'
    naming.asked = []
    await prompt(handle.id, 'go')
    await tick()
    handle.settle()
    assert.deepEqual(naming.asked, [])
    assert.equal(handle.nameValue, 'Kept')
  })

  it('keeps a chat unnamed when no title comes back', async () => {
    const handle = await newSession()
    await prompt(handle.id, 'go')
    await tick()
    naming.answer(null)
    await tick()
    handle.settle()
    assert.equal(handle.nameValue, null)
  })

  it("carries the chat's name in later snapshots", async () => {
    const handle = await newSession()
    handle.nameValue = 'Build Triage'
    const [snapshot] = await framesOf(await attach(handle.id))
    assert.equal(snapshot?.data.title, 'Build Triage')
  })
})

describe('notifying a phone that stopped listening', () => {
  it('hands the chat to the notifier when a run settles with no client attached', async () => {
    const handle = await newSession()
    handle.nameValue = 'Build Triage'
    notifications.sent = []
    await prompt(handle.id, 'go')
    handle.settle()
    await tick()
    assert.deepEqual(notifications.sent, ['Build Triage'])
  })

  it('hands no name when the chat is unnamed', async () => {
    const handle = await newSession()
    notifications.sent = []
    await prompt(handle.id, 'go')
    handle.settle()
    await tick()
    assert.deepEqual(notifications.sent, [null])
  })

  it('stays quiet while a client watches, then notifies once nobody is listening', async () => {
    const handle = await newSession()
    notifications.sent = []
    await prompt(handle.id, 'go')
    const stream = await attach(handle.id)
    handle.settle()
    await framesOf(stream)
    await tick()
    assert.deepEqual(notifications.sent, [], 'the watching client made a notification pointless')
    await prompt(handle.id, 'again')
    handle.settle()
    await tick()
    assert.deepEqual(notifications.sent, [null])
  })
})
