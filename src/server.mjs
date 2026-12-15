import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { crossSite, presentedSecret } from './pairing.mjs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { MAX_DOCUMENTS, formatSize } from '../public/documents.js'
import { CHOICES, defaultChoice } from '../public/model-plan.js'
import { MAX_PHOTOS } from '../public/photo-size.js'
import { ARTIFACT_CSP, artifactDocument } from './artifact-page.mjs'
import { chatMode } from './chat-context.mjs'
import { createQuotaBook } from './quota-book.mjs'
import { resolveStatic } from './static-files.mjs'
import { createRun } from './runs.mjs'
import { addWorkspacePath, loadWorkspaces, writeWorkspacesFile } from './workspaces.mjs'

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   modified: number,
 *   cwd?: string,
 * }} SessionSummary
 * @typedef {{ data: string, mimeType: string }} WireImage
 * @typedef {{
 *   provider: string,
 *   id: string,
 *   name: string,
 *   input: string[],
 *   thinkingLevels: string[],
 * }} ModelInfo
 * @typedef {(event: import('../public/conversation.js').WireEvent) => void} SessionListener
 * @typedef {{
 *   id: string,
 *   prompt(text: string, images?: WireImage[]): Promise<void>,
 *   abort(): Promise<void>,
 *   bash(command: string, id: string, excluded: boolean): Promise<BashResult>,
 *   abortBash(): void,
 *   steer(text: string, images?: WireImage[]): Promise<void>,
 *   clearQueue(): Promise<string[]>,
 *   subscribe(listener: SessionListener): () => void,
 *   transcript(): Promise<import('../public/conversation.js').WireMessage[]>,
 *   model(): Promise<ModelInfo | null>,
 *   setModel(id: string, provider?: string): Promise<void>,
 *   thinkingLevel(): Promise<string>,
 *   setThinkingLevel(level: string): Promise<string>,
 *   name(): Promise<string | null>,
 *   rename(name: string): Promise<void>,
 *   usage(): Promise<ChatUsage>,
 * }} SessionHandle
 * @typedef {{ output: string, exitCode: number | null, cancelled: boolean }} BashResult
 *   how a command you ran ended; `exitCode` is null when it was stopped
 * @typedef {{
 *   context: { tokens: number | null, window: number, percent: number | null } | null,
 *   tokens: { input: number, output: number, cacheRead: number, cacheWrite: number, total: number },
 *   cost: number,
 *   messages: { user: number, assistant: number },
 *   toolCalls: number,
 * }} ChatUsage a chat's context-window use and spend, as pi reports them
 * @typedef {{
 *   list(cwd: string): Promise<SessionSummary[]>,
 *   recent(limit: number): Promise<SessionSummary[]>,
 *   create(cwd: string): Promise<SessionHandle>,
 *   open(id: string): Promise<SessionHandle>,
 *   listModels(provider: string): Promise<ModelInfo[]>,
 *   defaultModel(): Promise<ModelInfo | null>,
 *   trash(id: string): Promise<boolean>,
 *   listTrash(): Promise<TrashedChat[]>,
 *   restore(id: string): Promise<boolean>,
 *   search(query: string, limit: number): Promise<SearchResult[]>,
 *   suggestTitle(firstMessage: string): Promise<string | null>,
 *   namingCandidates(options?: { includeNamed?: boolean }): Promise<Array<{ id: string, firstMessage: string }>>,
 *   renameStored(id: string, name: string): Promise<boolean>,
 *   titleUsage(): TitleUsage,
 * }} SessionsPort
 * @typedef {{ id: string, title: string, modified: number, cwd: string, trashedAt: number }} TrashedChat
 *   a deleted chat: `trashedAt` is when it moved to the trash (ms epoch)
 * @typedef {{ calls: number, input: number, output: number, total: number, cost: number }} TitleUsage
 *   tokens and cost spent naming chats since the server started
 * @typedef {import('./session-index.mjs').SearchResult} SearchResult
 * @typedef {{
 *   status(): { cli: boolean, model: boolean, ready: boolean },
 *   setup: { start(): Promise<{ ok: boolean, error?: string }>, log(): string[], running(): boolean },
 *   appendAudio(chunk: Buffer, start: boolean): Promise<void>,
 *   transcribeChunk(chunk?: number): Promise<{ text: string, chunks: number } | { error: string }>,
 * }} VoicePort the voice engine's install (zipformer.mjs, or whisper.mjs's
 *   Parakeet): its status, its setup, transcription
 */

/** Mime types pi accepts as image attachments. */
const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp|bmp)$/

/**
 * Read the image attachments of a prompt body: at most MAX_PHOTOS, each
 * base64 data with an image mime type.
 *
 * @param {unknown} body the parsed request body
 * @returns {{ images: WireImage[], error: string | null }}
 */
const imagesOf = (body) => {
  const value = body !== null && typeof body === 'object' && 'images' in body ? body.images : null
  if (value === null || value === undefined) return { images: [], error: null }
  if (!Array.isArray(value)) {
    return { images: [], error: 'images must be { data: base64, mimeType: image/* }' }
  }
  if (value.length > MAX_PHOTOS) return { images: [], error: 'at most ten photos are allowed' }
  /** @type {WireImage[]} */
  const images = []
  for (const each of value) {
    const ok =
      each !== null &&
      typeof each === 'object' &&
      typeof each.data === 'string' &&
      IMAGE_MIME.test(each.mimeType)
    if (ok !== true) {
      return { images: [], error: 'images must be { data: base64, mimeType: image/* }' }
    }
    images.push({ data: each.data, mimeType: each.mimeType })
  }
  return { images, error: null }
}

/**
 * The model-facing blocks for the documents a prompt body names, each
 * `{ id, name }` as its upload answered: at most MAX_DOCUMENTS, every one
 * stored.
 *
 * @param {unknown} body the parsed request body
 * @param {ReturnType<typeof import('./files.mjs').createFileStore> | undefined} files
 * @param {string} question what the user typed, to pick passages of long documents by
 * @returns {Promise<{ blocks: string[], videos: string[], error: string | null }>} `videos` are the uploaded videos' keys
 */
const documentsOf = async (body, files, question) => {
  const value =
    body !== null && typeof body === 'object' && 'documents' in body ? body.documents : null
  if (value === null || value === undefined) return { blocks: [], videos: [], error: null }
  if (!Array.isArray(value)) return { blocks: [], videos: [], error: 'documents must be a list' }
  if (value.length > MAX_DOCUMENTS) {
    return { blocks: [], videos: [], error: 'at most four documents are allowed' }
  }
  const blocks = []
  /** the videos among them, by the key the video tools know them by */
  const videos = []
  for (const each of value) {
    const id = typeof each?.id === 'string' ? each.id : ''
    const name = typeof each?.name === 'string' ? each.name : ''
    const file = files === undefined ? null : await files.open(id, name)
    if (file === null || files === undefined) {
      return { blocks: [], videos: [], error: 'a document was not found; upload it again' }
    }
    if (file.kind === 'video') videos.push(file.id.slice(0, 16))
    blocks.push(await files.blockFor(file, question))
  }
  return { blocks, videos, error: null }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

/**
 * @typedef {Awaited<ReturnType<typeof import('./pairing.mjs').loadPairing>>} Pairing
 */

/** The HTTP status each refused pairing step answers with. */
const PAIR_STATUS = /** @type {const} */ ({
  wait: 429,
  locked: 423,
  wrong: 403,
  expired: 410,
  'no-secret': 400,
})

/**
 * The pairing endpoints, open to every caller: `GET /api/pair` says whether
 * the caller is paired, `POST /api/pair/code` posts a code as a
 * notification, `POST /api/pair` with `{ code }` pairs the secret in the
 * caller's cookie. Refusals answer `{ error: reason }`.
 *
 * @param {Pairing} pairing
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} path `/api/pair` or `/api/pair/code`
 */
const answerPairing = async (pairing, req, res, path) => {
  if (path === '/api/pair' && req.method === 'GET') {
    return sendJson(res, 200, { paired: pairing.authorized(req) })
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
  if (path === '/api/pair/code') {
    const sent = pairing.requestCode()
    return sent.ok
      ? sendJson(res, 200, { ok: true })
      : sendJson(res, PAIR_STATUS[sent.reason], { error: sent.reason })
  }
  const body = await readJson(req)
  const code =
    body !== null && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
      ? body.code
      : ''
  const paired = await pairing.pair(presentedSecret(req) ?? '', code)
  return paired.ok
    ? sendJson(res, 200, { paired: true })
    : sendJson(res, PAIR_STATUS[paired.reason], { error: paired.reason })
}

/**
 * Read and parse a JSON request body.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>} the parsed body, or null when it is not JSON.
 */
const readJson = async (req) => {
  try {
    return JSON.parse((await readBody(req)).toString('utf8'))
  } catch {
    return null
  }
}

/**
 * The model choice a request body names under `choice`, or null when it
 * names none.
 *
 * @param {object} body
 * @returns {{ provider: string, model: string, thinking: string } | null}
 */
const choiceIn = (body) => {
  const choice = 'choice' in body ? body.choice : null
  if (choice === null || typeof choice !== 'object') return null
  const { provider, model, thinking } = /** @type {Record<string, unknown>} */ (choice)
  return typeof provider === 'string' && typeof model === 'string' && typeof thinking === 'string'
    ? { provider, model, thinking }
    : null
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Buffer>} the whole request body
 */
const readBody = async (req) => {
  const chunks = []
  for await (const chunk of req) chunks.push(/** @type {Buffer} */ (chunk))
  return Buffer.concat(chunks)
}

/**
 * The reason an app gave for a failed capture.
 *
 * @param {Buffer} body a JSON `{ error }` body
 * @returns {string}
 */
const errorOf = (body) => {
  try {
    const parsed = JSON.parse(body.toString('utf8'))
    return typeof parsed?.error === 'string' ? parsed.error : 'the app could not capture'
  } catch {
    return 'the app could not capture'
  }
}

/**
 * The file a fixture page asks for: fixture pages under `/tools/visual/`
 * and the app files they import under `/public/`.
 *
 * @param {string} fixturesDir
 * @param {string} publicDir
 * @param {string} urlPath
 */
const resolveFixtureFile = (fixturesDir, publicDir, urlPath) => {
  if (urlPath.startsWith('/tools/visual/')) {
    return resolveStatic(fixturesDir, urlPath.slice('/tools/visual'.length))
  }
  if (urlPath.startsWith('/public/'))
    return resolveStatic(publicDir, urlPath.slice('/public'.length))
  return Promise.resolve(null)
}

/**
 * The policy every fixture page is served under. `sandbox allow-scripts`
 * without `allow-same-origin` gives the page an opaque origin even if a
 * frame forgets its sandbox attribute: it cannot reach the app's window,
 * storage or cookies, and `connect-src 'none'` keeps it off the network —
 * the model's test runs execute its scripts there (`'unsafe-eval'`: the
 * bench agent runs them with the Function constructor).
 */
export const FIXTURE_CSP = [
  'sandbox allow-scripts',
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** The script that answers the app's test runner inside a sealed fixture (public/fixture-agent.js). */
const FIXTURE_AGENT = '<script type="module" src="/public/fixture-agent.js"></script>\n'

/**
 * Serve a fixture page or a file it imports. Every response carries CORS
 * for any origin, without credentials, because a sealed fixture's opaque
 * origin needs it for module scripts and fonts; pages also get
 * FIXTURE_CSP and the bench agent.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {{ absolutePath: string, contentType: string }} file
 */
const sendFixtureFile = async (res, file) => {
  const shared = { 'content-type': file.contentType, 'access-control-allow-origin': '*' }
  if (!file.contentType.startsWith('text/html')) {
    res.writeHead(200, shared)
    return createReadStream(file.absolutePath).pipe(res)
  }
  const html = await readFile(file.absolutePath, 'utf8')
  res.writeHead(200, {
    ...shared,
    'content-security-policy': FIXTURE_CSP,
    'cache-control': 'no-store',
  })
  return res.end(html.replace('</head>', `${FIXTURE_AGENT}</head>`))
}

/**
 * Expand a leading tilde to the home directory.
 *
 * @param {string} raw user-supplied path
 * @returns {string}
 */
const expandTilde = (raw) =>
  raw === '~' || raw.startsWith('~/') ? join(homedir(), raw.slice(1)) : raw

/**
 * Create a directory at the path when needed, enforcing the workspace
 * contract (absolute, directory).
 *
 * @param {string} raw user-supplied path
 * @returns {Promise<{ status: number, path?: string, error?: string }>}
 */
const resolveWorkspaceDir = async (raw) => {
  const path = expandTilde(raw)
  if (!isAbsolute(path)) return { status: 400, error: 'path must be absolute or start with ~' }
  const existing = await stat(path).catch(() => null)
  if (existing !== null) {
    if (!existing.isDirectory()) return { status: 400, error: 'path exists and is not a directory' }
    return { status: 200, path }
  }
  try {
    await mkdir(path, { recursive: true })
  } catch {
    return { status: 400, error: 'cannot create directory' }
  }
  return { status: 201, path }
}

/**
 * Create the pi-serve HTTP server: static shell plus JSON API over a
 * sessions port.
 *
 * @param {{
 *   sessions: SessionsPort,
 *   publicDir: string,
 *   workspacesFile: string,
 *   defaultWorkspace: string,
 *   notify?: (name: string | null) => void,
 *   captures?: ReturnType<typeof import('./captures.mjs').createCaptureBroker>,
 *   fixturesDir?: string,
 *   files?: ReturnType<typeof import('./files.mjs').createFileStore>,
 *   installs?: { answer(id: string, install: boolean): boolean },
 *   voice?: VoicePort,
 *   quotaBook?: import('./quota-book.mjs').QuotaBook,
 *   retina?: { pick(ask: { session: string, text: string, photos: number, transcript: import('../public/conversation.js').WireMessage[], context: { tokens: number | null } | null, sees: boolean, uploads?: string[] }): Promise<{ text: string, images: WireImage[] } | null> },
 *   artifacts?: ReturnType<typeof import('./artifacts.mjs').createArtifactStore>,
 *   tls?: { key: string, cert: string },
 *   pairing?: Pairing,
 * }} deps `captures` relays app screenshots; `fixturesDir` serves the UI
 *   fixture pages (with the app files they import) that captures can show;
 *   `files` stores the documents the app uploads; `installs` takes the
 *   user's tap on an Install card; `voice` transcribes recordings and sets
 *   whisper.cpp up; `quotaBook` knows which plans are out of quota, so new
 *   chats start on one that is not; `retina` (src/retina.mjs) picks, before
 *   the turn, what a message about a watched video is shown of it;
 *   `artifacts` serves the interactive
 *   components the model writes under /view; `tls` is pi-serve's identity
 *   (src/identity.mjs) — given, the server speaks only https with it;
 *   `pairing` (src/pairing.mjs) — given, /api and /view answer only paired
 *   callers, and /api/pair is how the app pairs
 * @returns {import('node:http').Server}
 */
export const createServer = ({
  sessions,
  publicDir,
  workspacesFile,
  defaultWorkspace,
  notify,
  captures,
  fixturesDir,
  files,
  installs,
  voice,
  quotaBook = createQuotaBook(),
  retina,
  artifacts,
  tls,
  pairing,
}) => {
  /**
   * Put a session on a choice: its model, then its effort. A model the
   * session cannot use leaves it where it was.
   *
   * @param {SessionHandle} handle
   * @param {{ provider: string, model: string, thinking: string }} choice
   */
  const applyChoice = async (handle, choice) => {
    await handle.setModel(choice.model, choice.provider)
    await handle.setThinkingLevel(choice.thinking)
  }
  /**
   * A run for a live session, naming the chat when it is unnamed.
   *
   * @param {SessionHandle} handle
   */
  const runFor = (handle) => createRun(handle, { suggestTitle: sessions.suggestTitle, notify })
  /** @type {Map<string, ReturnType<typeof createRun>>} */
  const active = new Map()
  /** @type {Map<string, Promise<ReturnType<typeof createRun> | null>>} */
  const opening = new Map()
  /**
   * The live run for a session id, lazily re-opening it from disk when the
   * server does not hold it in memory — for example after a restart, so
   * clients re-attach instead of losing the session. Resolves undefined
   * when the sessions port cannot open the id.
   *
   * @param {string} raw possibly percent-encoded session id
   * @returns {Promise<ReturnType<typeof createRun> | undefined>}
   */
  const liveRun = async (raw) => {
    const id = decodeURIComponent(raw)
    const run = active.get(id)
    if (run !== undefined) return run
    const inFlight = opening.get(id)
    if (inFlight !== undefined) return (await inFlight) ?? undefined
    const pending = sessions
      .open(id)
      .then((handle) => {
        const created = runFor(handle)
        active.set(handle.id, created)
        return /** @type {ReturnType<typeof createRun>} */ (created)
      })
      .catch(() => null)
      .finally(() => {
        opening.delete(id)
      })
    opening.set(id, pending)
    return (await pending) ?? undefined
  }
  const handle = async (
    /** @type {import('node:http').IncomingMessage} */ req,
    /** @type {import('node:http').ServerResponse} */ res,
  ) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (/^\/(api|view)\//.test(url.pathname) && crossSite(req)) {
      return sendJson(res, 403, { error: 'cross-site' })
    }
    if (pairing !== undefined) {
      if (url.pathname === '/api/pair' || url.pathname === '/api/pair/code') {
        return answerPairing(pairing, req, res, url.pathname)
      }
      if (/^\/(api|view)\//.test(url.pathname) && !pairing.authorized(req)) {
        return sendJson(res, 401, { error: 'unpaired' })
      }
    }

    if (url.pathname === '/api/files' && req.method === 'PUT' && files !== undefined) {
      const saved = await files
        .save(req, url.searchParams.get('name') ?? '')
        .catch(() => ({ status: 400, error: 'the upload broke off' }))
      if ('error' in saved) {
        res.setHeader('connection', 'close')
        return sendJson(res, saved.status, { error: saved.error })
      }
      files.prepare(saved.file)
      const { id, name, kind, bytes } = saved.file
      return sendJson(res, 201, { id, name, kind, bytes, size: formatSize(bytes) })
    }

    if (url.pathname === '/api/voice' && req.method === 'GET' && voice !== undefined) {
      return sendJson(res, 200, {
        ...voice.status(),
        settingUp: voice.setup.running(),
        log: voice.setup.log(),
      })
    }

    if (url.pathname === '/api/voice/setup' && req.method === 'POST' && voice !== undefined) {
      void voice.setup.start()
      return sendJson(res, 202, { settingUp: true })
    }

    if (url.pathname === '/api/voice/audio' && req.method === 'POST' && voice !== undefined) {
      const chunk = await readBody(req)
      await voice.appendAudio(chunk, req.headers['x-voice-start'] === '1')
      res.writeHead(204)
      return res.end()
    }

    if (url.pathname === '/api/voice/transcribe' && req.method === 'POST' && voice !== undefined) {
      if (!voice.status().ready) {
        return sendJson(res, 409, { error: 'voice input is not set up yet' })
      }
      const chunk = Number(url.searchParams.get('chunk') ?? 0) || 0
      const found = await voice.transcribeChunk(chunk)
      if ('error' in found) return sendJson(res, 422, found)
      return sendJson(res, 200, found)
    }

    if (url.pathname === '/api/workspaces' && req.method === 'GET') {
      return sendJson(res, 200, {
        home: homedir(),
        defaultPath: defaultWorkspace,
        workspaces: loadWorkspaces(workspacesFile, defaultWorkspace),
      })
    }

    if (url.pathname === '/api/workspaces' && req.method === 'POST') {
      const body = await readJson(req)
      const raw = body !== null && typeof body === 'object' && 'path' in body ? body.path : null
      if (typeof raw !== 'string') return sendJson(res, 400, { error: 'path is required' })
      const result = await resolveWorkspaceDir(raw)
      if (result.error !== undefined || result.path === undefined) {
        return sendJson(res, result.status, { error: result.error ?? 'failed' })
      }
      writeWorkspacesFile(
        workspacesFile,
        addWorkspacePath(loadWorkspaces(workspacesFile, defaultWorkspace), result.path),
      )
      return sendJson(res, result.status, { path: result.path })
    }

    if (url.pathname === '/api/dirs' && req.method === 'GET') {
      const raw = url.searchParams.get('path')
      if (raw === null) return sendJson(res, 400, { error: 'path query parameter is required' })
      const path = expandTilde(raw)
      const info = await stat(path).catch(() => null)
      if (info === null || !info.isDirectory())
        return sendJson(res, 400, { error: 'not a directory' })
      const dirents = await readdir(path, { withFileTypes: true })
      const dirs = dirents
        .filter(
          (/** @type {import('node:fs').Dirent} */ d) => d.isDirectory() && !d.name.startsWith('.'),
        )
        .map((/** @type {import('node:fs').Dirent} */ d) => d.name)
        .sort()
      return sendJson(res, 200, { path, dirs })
    }

    if (url.pathname === '/api/sessions/titles' && req.method === 'POST') {
      const includeNamed = url.searchParams.get('all') === '1'
      const untitled = await sessions.namingCandidates({ includeNamed })
      const before = sessions.titleUsage()
      let named = 0
      for (const { id, firstMessage } of untitled) {
        if (firstMessage.trim() === '') continue
        const live = active.get(id)
        if (!includeNamed && live !== undefined && (await live.handle.name()) !== null) continue
        const title = await sessions.suggestTitle(firstMessage)
        if (title === null) continue
        if (live !== undefined) await live.handle.rename(title)
        else await sessions.renameStored(id, title)
        named += 1
      }
      const after = sessions.titleUsage()
      return sendJson(res, 200, {
        named,
        total: untitled.length,
        usage: {
          calls: after.calls - before.calls,
          input: after.input - before.input,
          output: after.output - before.output,
          total: after.total - before.total,
          cost: after.cost - before.cost,
        },
      })
    }

    if (url.pathname === '/api/sessions/search' && req.method === 'GET') {
      const query = url.searchParams.get('q')
      if (query === null) return sendJson(res, 400, { error: 'q query parameter is required' })
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 30))
      return sendJson(res, 200, { sessions: await sessions.search(query, limit) })
    }

    if (url.pathname === '/api/sessions/recent' && req.method === 'GET') {
      const limitParam = url.searchParams.get('limit')
      const limit = limitParam === null ? 30 : Math.max(1, Number(limitParam) || 30)
      return sendJson(res, 200, { sessions: await sessions.recent(limit) })
    }

    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      const cwd = url.searchParams.get('cwd')
      if (cwd === null) return sendJson(res, 400, { error: 'cwd query parameter is required' })
      return sendJson(res, 200, { sessions: await sessions.list(cwd) })
    }

    if (url.pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readJson(req)
      const cwd = body !== null && typeof body === 'object' && 'cwd' in body ? body.cwd : null
      if (typeof cwd !== 'string') return sendJson(res, 400, { error: 'cwd is required' })
      const id = typeof body === 'object' && body !== null && 'id' in body ? body.id : null
      if (typeof id === 'string' && active.has(id)) {
        const run = /** @type {ReturnType<typeof createRun>} */ (active.get(id))
        return sendJson(res, 201, {
          id,
          model: await run.handle.model(),
          thinking: await run.handle.thinkingLevel(),
        })
      }
      const handle = typeof id === 'string' ? await sessions.open(id) : await sessions.create(cwd)
      const model = typeof body === 'object' && body !== null && 'model' in body ? body.model : null
      const picked = typeof body === 'object' && body !== null ? choiceIn(body) : null
      if (typeof id !== 'string' && typeof model === 'string') {
        await handle.setModel(model).catch(() => {})
      } else if (typeof id !== 'string') {
        const choice = picked ?? defaultChoice(chatMode(cwd, defaultWorkspace))
        await applyChoice(handle, choice).catch(() => {})
      }
      active.set(handle.id, runFor(handle))
      return sendJson(res, 201, {
        id: handle.id,
        model: await handle.model(),
        thinking: await handle.thinkingLevel(),
      })
    }

    if (url.pathname === '/api/models/default' && req.method === 'GET') {
      return sendJson(res, 200, { model: await sessions.defaultModel() })
    }

    if (url.pathname === '/api/models/choices' && req.method === 'GET') {
      const cwd = url.searchParams.get('cwd')
      if (cwd === null) return sendJson(res, 400, { error: 'cwd query parameter is required' })
      const mode = chatMode(cwd, defaultWorkspace)
      return sendJson(res, 200, {
        mode,
        choices: CHOICES[mode],
        default: defaultChoice(mode),
        out: quotaBook.out(),
      })
    }

    if (url.pathname === '/api/models' && req.method === 'GET') {
      const provider = url.searchParams.get('provider')
      if (provider === null)
        return sendJson(res, 400, { error: 'provider query parameter is required' })
      return sendJson(res, 200, { models: await sessions.listModels(provider) })
    }

    if (url.pathname === '/api/trash' && req.method === 'GET') {
      return sendJson(res, 200, { sessions: await sessions.listTrash() })
    }

    const restoreRoute = url.pathname.match(/^\/api\/trash\/([^/]+)\/restore$/)
    if (restoreRoute !== null && req.method === 'POST') {
      const id = decodeURIComponent(restoreRoute[1] ?? '')
      if (!(await sessions.restore(id))) return sendJson(res, 404, { error: 'not in the trash' })
      return sendJson(res, 200, { ok: true })
    }

    const sessionRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)$/)
    if (sessionRoute !== null && req.method === 'DELETE') {
      const id = decodeURIComponent(sessionRoute[1] ?? '')
      await opening.get(id)
      if (active.get(id)?.isRunning() === true) {
        return sendJson(res, 409, { error: 'a run is in flight; stop it first' })
      }
      active.delete(id)
      if (!(await sessions.trash(id))) return sendJson(res, 404, { error: 'no such session' })
      return sendJson(res, 200, { ok: true })
    }

    const messages = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/)
    if (messages !== null && req.method === 'GET') {
      const run = await liveRun(messages[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      return sendJson(res, 200, { messages: await run.handle.transcript() })
    }

    if (messages !== null && req.method === 'POST') {
      const run = await liveRun(messages[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      const body = await readJson(req)
      const text = body !== null && typeof body === 'object' && 'text' in body ? body.text : null
      if (typeof text !== 'string') return sendJson(res, 400, { error: 'text is required' })
      const result = imagesOf(body)
      if (result.error !== null) return sendJson(res, 400, { error: result.error })
      const images = result.images
      const documents = await documentsOf(body, files, text)
      if (documents.error !== null) return sendJson(res, 400, { error: documents.error })
      const prompt = [...documents.blocks, text].join('\n\n')
      const model = images.length > 0 || retina !== undefined ? await run.handle.model() : null
      if (model !== null && images.length > 0 && !model.input.includes('image')) {
        return sendJson(res, 422, {
          error: `${model.name} cannot see photos; switch to a model that can`,
          model,
        })
      }
      // What the message is shown of the video it is about, picked before
      // the model reads it; a pick that fails costs the pictures, not the turn.
      const shown =
        retina === undefined || model === null
          ? null
          : await retina
              .pick({
                session: run.handle.id,
                text,
                photos: images.length,
                transcript: await run.handle.transcript(),
                context: (await run.handle.usage()).context,
                sees: model.input.includes('image'),
                uploads: documents.videos,
              })
              .catch(() => null)
      const full = shown === null ? prompt : `${prompt}\n\n${shown.text}`
      const attached = [...images, ...(shown?.images ?? [])].slice(0, MAX_PHOTOS)
      if (await run.start(full, attached)) return sendJson(res, 202, { ok: true })
      await run.queue(full, attached)
      return sendJson(res, 202, { ok: true, queued: true })
    }

    const bashRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/bash$/)
    if (bashRoute !== null && req.method === 'POST') {
      const run = await liveRun(bashRoute[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      const body = /** @type {{ command?: unknown, excluded?: unknown } | null} */ (
        await readJson(req)
      )
      const command = typeof body?.command === 'string' ? body.command.trim() : ''
      if (command === '') return sendJson(res, 400, { error: 'command is required' })
      await run.bash(command, body?.excluded === true)
      return sendJson(res, 202, { ok: true })
    }

    const modelRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/model$/)
    if (modelRoute !== null && req.method === 'POST') {
      const run = await liveRun(modelRoute[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      const body = await readJson(req)
      const id = body !== null && typeof body === 'object' && 'id' in body ? body.id : null
      if (typeof id !== 'string') return sendJson(res, 400, { error: 'id is required' })
      const fields = /** @type {{ provider?: unknown, thinking?: unknown }} */ (body)
      const provider = typeof fields.provider === 'string' ? fields.provider : undefined
      try {
        await run.handle.setModel(id, provider)
      } catch {
        return sendJson(res, 400, { error: `no such model: ${id}` })
      }
      if (typeof fields.thinking !== 'string') {
        return sendJson(res, 200, { model: await run.handle.model() })
      }
      const thinking = await run.handle.setThinkingLevel(fields.thinking)
      return sendJson(res, 200, { model: await run.handle.model(), thinking })
    }

    const thinkingRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/thinking$/)
    if (thinkingRoute !== null && req.method === 'POST') {
      const run = await liveRun(thinkingRoute[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      const body = await readJson(req)
      const level = body !== null && typeof body === 'object' && 'level' in body ? body.level : null
      if (typeof level !== 'string') return sendJson(res, 400, { error: 'level is required' })
      const model = await run.handle.model()
      if (model === null || !model.thinkingLevels.includes(level)) {
        return sendJson(res, 400, { error: `no such thinking level: ${level}` })
      }
      return sendJson(res, 200, { level: await run.handle.setThinkingLevel(level) })
    }

    const usageRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/usage$/)
    if (usageRoute !== null && req.method === 'GET') {
      const run = await liveRun(usageRoute[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      return sendJson(res, 200, await run.handle.usage())
    }

    const stream = url.pathname.match(/^\/api\/sessions\/([^/]+)\/stream$/)
    if (stream !== null && req.method === 'GET') {
      const run = await liveRun(stream[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      return run.attach(res)
    }

    const abort = url.pathname.match(/^\/api\/sessions\/([^/]+)\/abort$/)
    if (abort !== null && req.method === 'POST') {
      const run = await liveRun(abort[1] ?? '')
      if (run === undefined) return sendJson(res, 404, { error: 'no such session' })
      const restored = await run.handle.clearQueue()
      run.handle.abortBash()
      await run.handle.abort()
      return sendJson(res, 200, restored.length > 0 ? { ok: true, restored } : { ok: true })
    }

    if (url.pathname === '/api/captures/stream' && req.method === 'GET' && captures) {
      return captures.connect(res)
    }

    if (url.pathname === '/api/bench' && req.method === 'POST' && captures) {
      const plan = /** @type {{ page?: unknown, steps?: unknown } | null} */ (await readJson(req))
      if (
        typeof plan?.page !== 'string' ||
        !Array.isArray(plan?.steps) ||
        plan.steps.length === 0
      ) {
        return sendJson(res, 400, { error: 'a test run needs a page and at least one step' })
      }
      try {
        const { log, sheet } = await captures.bench({ page: plan.page, steps: plan.steps })
        return sendJson(res, 200, {
          log,
          sheet: sheet === null ? null : sheet.toString('base64'),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return sendJson(res, /not open/.test(message) ? 503 : 502, { error: message })
      }
    }

    const benchRoute = url.pathname.match(/^\/api\/bench\/([^/]+)\/(log|frames)$/)
    if (benchRoute !== null && req.method === 'POST' && captures) {
      const id = decodeURIComponent(benchRoute[1] ?? '')
      const body = await readBody(req)
      /** @returns {boolean} */
      const answer = () => {
        if (benchRoute[2] === 'frames')
          return captures.benchFrames(id, body.length > 0 ? body : null)
        const report = (() => {
          try {
            return JSON.parse(body.toString('utf8'))
          } catch {
            return null
          }
        })()
        return typeof report?.error === 'string'
          ? captures.fail(id, report.error)
          : captures.benchLog(id, report?.log ?? null)
      }
      return answer()
        ? sendJson(res, 200, { ok: true })
        : sendJson(res, 404, { error: 'no test run is waiting for that id' })
    }

    const installRoute = url.pathname.match(/^\/api\/installs\/([^/]+)$/)
    if (installRoute !== null && req.method === 'POST' && installs !== undefined) {
      const body = await readJson(req)
      const install = /** @type {{ install?: unknown } | null} */ (body)?.install
      if (typeof install !== 'boolean') {
        return sendJson(res, 400, { error: 'body must be { install: true | false }' })
      }
      return installs.answer(decodeURIComponent(installRoute[1] ?? ''), install)
        ? sendJson(res, 200, { ok: true })
        : sendJson(res, 404, { error: 'no install is waiting for that id' })
    }

    const captureRoute = url.pathname.match(/^\/api\/captures\/([^/]+)$/)
    if (captureRoute !== null && req.method === 'POST' && captures) {
      const id = decodeURIComponent(captureRoute[1] ?? '')
      const png = (req.headers['content-type'] ?? '').startsWith('image/png')
      const body = await readBody(req)
      const answered = png ? captures.deliver(id, body) : captures.fail(id, errorOf(body))
      return answered
        ? sendJson(res, 200, { ok: true })
        : sendJson(res, 404, { error: 'no capture is waiting for that id' })
    }

    if (url.pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: `no route for ${req.method} ${url.pathname}` })
    }

    const viewRoute = url.pathname.match(/^\/view\/([^/]+)$/)
    if (viewRoute !== null && artifacts !== undefined) {
      const found = await artifacts.find(decodeURIComponent(viewRoute[1] ?? ''))
      if (found === null) return sendJson(res, 404, { error: 'no such artifact' })
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': ARTIFACT_CSP,
        'cache-control': 'no-store',
      })
      return res.end(Buffer.from(artifactDocument(found), 'utf8'))
    }

    const fixtureFile =
      fixturesDir === undefined
        ? null
        : await resolveFixtureFile(fixturesDir, publicDir, url.pathname)
    if (fixtureFile !== null) return sendFixtureFile(res, fixtureFile)
    const file = await resolveStatic(publicDir, url.pathname)
    if (file === null) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('not found')
    }
    res.writeHead(200, { 'content-type': file.contentType })
    return createReadStream(file.absolutePath).pipe(res)
  }
  return tls === undefined ? createHttpServer(handle) : createHttpsServer(tls, handle)
}
