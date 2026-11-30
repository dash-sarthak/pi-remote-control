import { createReadStream } from 'node:fs'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { resolveStatic } from './static-files.mjs'
import { sseFrame } from './sse.mjs'
import { addWorkspacePath, loadWorkspaces, writeWorkspacesFile } from './workspaces.mjs'

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   modified: number,
 *   cwd?: string,
 * }} SessionSummary
 * @typedef {(event: {type: string, text?: string, name?: string}) => void} SessionListener
 * @typedef {{
 *   id: string,
 *   prompt(text: string): Promise<void>,
 *   abort(): Promise<void>,
 *   subscribe(listener: SessionListener): () => void,
 *   transcript(): Promise<Array<{role: string, text: string}>>,
 * }} SessionHandle
 * @typedef {{
 *   list(cwd: string): Promise<SessionSummary[]>,
 *   recent(limit: number): Promise<SessionSummary[]>,
 *   create(cwd: string): Promise<SessionHandle>,
 *   open(id: string): Promise<SessionHandle>,
 * }} SessionsPort
 */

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
 * Read and parse a JSON request body.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>} the parsed body, or null when it is not JSON.
 */
const readJson = async (req) => {
  const chunks = []
  for await (const chunk of req) chunks.push(/** @type {Buffer} */ (chunk))
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return null
  }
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
 * @param {{ sessions: SessionsPort, publicDir: string, workspacesFile: string, defaultWorkspace: string }} deps
 * @returns {import('node:http').Server}
 */
export const createServer = ({ sessions, publicDir, workspacesFile, defaultWorkspace }) => {
  const active = new Map()
  return createHttpServer(
    async (
      /** @type {import('node:http').IncomingMessage} */ req,
      /** @type {import('node:http').ServerResponse} */ res,
    ) => {
      const url = new URL(req.url ?? '/', 'http://localhost')

      if (url.pathname === '/api/workspaces' && req.method === 'GET') {
        return sendJson(res, 200, {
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
            (/** @type {import('node:fs').Dirent} */ d) =>
              d.isDirectory() && !d.name.startsWith('.'),
          )
          .map((/** @type {import('node:fs').Dirent} */ d) => d.name)
          .sort()
        return sendJson(res, 200, { path, dirs })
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
        const handle = typeof id === 'string' ? await sessions.open(id) : await sessions.create(cwd)
        active.set(handle.id, handle)
        return sendJson(res, 201, { id: handle.id })
      }

      const messages = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/)
      if (messages !== null && req.method === 'GET') {
        const handle = active.get(decodeURIComponent(messages[1] ?? ''))
        if (handle === undefined) return sendJson(res, 404, { error: 'no such session' })
        return sendJson(res, 200, { messages: await handle.transcript() })
      }

      if (messages !== null && req.method === 'POST') {
        const handle = active.get(decodeURIComponent(messages[1] ?? ''))
        if (handle === undefined) return sendJson(res, 404, { error: 'no such session' })
        const body = await readJson(req)
        const text = body !== null && typeof body === 'object' && 'text' in body ? body.text : null
        if (typeof text !== 'string') return sendJson(res, 400, { error: 'text is required' })
        return streamPrompt(handle, text, req, res)
      }

      const abort = url.pathname.match(/^\/api\/sessions\/([^/]+)\/abort$/)
      if (abort !== null && req.method === 'POST') {
        const handle = active.get(decodeURIComponent(abort[1] ?? ''))
        if (handle === undefined) return sendJson(res, 404, { error: 'no such session' })
        await handle.abort()
        return sendJson(res, 200, { ok: true })
      }

      if (url.pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: `no route for ${req.method} ${url.pathname}` })
      }

      const file = await resolveStatic(publicDir, url.pathname)
      if (file === null) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('not found')
      }
      res.writeHead(200, { 'content-type': file.contentType })
      return createReadStream(file.absolutePath).pipe(res)
    },
  )
}

/**
 * Run a prompt and stream its events to the client as SSE frames; the
 * response ends when the session settles.
 *
 * @param {SessionHandle} handle
 * @param {string} text
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
const streamPrompt = async (handle, text, req, res) => {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
  })
  const unsubscribe = handle.subscribe((event) => {
    if (event.type === 'delta') res.write(sseFrame('delta', { text: event.text ?? '' }))
    if (event.type === 'tool_start')
      res.write(sseFrame('tool', { phase: 'start', name: event.name ?? '' }))
    if (event.type === 'tool_end')
      res.write(sseFrame('tool', { phase: 'end', name: event.name ?? '' }))
    if (event.type === 'settled') {
      res.write(sseFrame('settled', {}))
      res.end()
    }
  })
  req.on('close', unsubscribe)
  try {
    await handle.prompt(text)
  } catch (error) {
    res.write(sseFrame('error', { message: String(error) }))
    res.end()
  }
}
