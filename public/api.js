import { readSse } from './sse-reader.js'

/**
 * @typedef {{ id: string, title: string, modified: number }} SessionSummary
 * @typedef {{ role: string, text: string }} TranscriptRow
 */

/**
 * @returns {Promise<string[]>}
 */
export const fetchProjects = async () => {
  const res = await fetch('/api/projects')
  return /** @type {{ projects: string[] }} */ (await res.json()).projects
}

/**
 * @param {string} cwd
 * @returns {Promise<SessionSummary[]>}
 */
export const fetchSessions = async (cwd) => {
  const res = await fetch(`/api/sessions?cwd=${encodeURIComponent(cwd)}`)
  if (!res.ok) throw new Error(`sessions: status ${res.status}`)
  return /** @type {{ sessions: SessionSummary[] }} */ (await res.json()).sessions
}

/**
 * Create a new session, or resume one when id is given.
 *
 * @param {string} cwd
 * @param {string | null} id
 * @returns {Promise<string>} the session id
 */
export const openSession = async (cwd, id = null) => {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(id === null ? { cwd } : { cwd, id }),
  })
  if (!res.ok) throw new Error(`open session: status ${res.status}`)
  return /** @type {{ id: string }} */ (await res.json()).id
}

/**
 * @returns {Promise<{ defaultPath: string, workspaces: string[] }>}
 */
export const fetchWorkspaces = async () => {
  const res = await fetch('/api/workspaces')
  if (!res.ok) throw new Error(`workspaces: status ${res.status}`)
  return /** @type {{ defaultPath: string, workspaces: string[] }} */ (await res.json())
}

/**
 * List non-hidden subdirectories of a path (~ is expanded server-side).
 *
 * @param {string} path
 * @returns {Promise<{ path: string, dirs: string[] }>}
 */
export const fetchDirs = async (path) => {
  const res = await fetch(`/api/dirs?path=${encodeURIComponent(path)}`)
  if (!res.ok)
    throw new Error(
      /** @type {{ error?: string }} */ (await res.json()).error ?? `status ${res.status}`,
    )
  return /** @type {{ path: string, dirs: string[] }} */ (await res.json())
}

/**
 * Create a workspace directory at the given path (~ is expanded server-side)
 * and remember it.
 *
 * @param {string} path
 * @returns {Promise<string>} the resolved absolute path
 */
export const createWorkspace = async (path) => {
  const res = await fetch('/api/workspaces', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  })
  if (!res.ok)
    throw new Error(
      /** @type {{ error?: string }} */ (await res.json()).error ?? `status ${res.status}`,
    )
  return /** @type {{ path: string }} */ (await res.json()).path
}

export const fetchRecent = async (limit = 30) => {
  const res = await fetch(`/api/sessions/recent?limit=${limit}`)
  if (!res.ok) throw new Error(`recents: status ${res.status}`)
  return /** @type {{ sessions: Array<{ id: string, title: string, modified: number, cwd?: string }> }} */ (
    await res.json()
  ).sessions
}

/**
 * @param {string} sessionId
 * @returns {Promise<TranscriptRow[]>}
 */
export const fetchTranscript = async (sessionId) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`)
  if (!res.ok) throw new Error(`transcript: status ${res.status}`)
  return /** @type {{ messages: TranscriptRow[] }} */ (await res.json()).messages
}

/**
 * Adapt a fetch body ReadableStream to the async-iterable contract the
 * SSE reader expects (the DOM lib does not declare the built-in iterator).
 *
 * @param {ReadableStream<Uint8Array>} stream
 * @returns {AsyncIterable<Uint8Array>}
 */
const chunksOf = (stream) => ({
  [Symbol.asyncIterator]: async function* () {
    const reader = stream.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value !== undefined) yield value
    }
  },
})

/**
 * Run a prompt, invoking onFrame for every streamed frame.
 *
 * @param {string} sessionId
 * @param {string} text
 * @param {(frame: { event: string, data: any }) => void} onFrame
 * @returns {Promise<void>} resolves after the stream ends
 */
export const streamPrompt = async (sessionId, text, onFrame) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  if (!res.ok || res.body === null) {
    throw new Error(`prompt failed: ${res.status}`)
  }
  for await (const frame of readSse(chunksOf(res.body))) onFrame(frame)
}

/**
 * @param {string} sessionId
 * @returns {Promise<void>}
 */
export const abortSession = async (sessionId) => {
  await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, { method: 'POST' })
}
