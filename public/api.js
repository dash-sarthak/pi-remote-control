import { readSse } from './sse-reader.js'

let readOnly = false

/**
 * Put this page in the test bench's read-only mode: from then on every
 * request that would change something fails before it is sent, so an
 * agent's test run can open and scroll real chats but never alter them.
 */
export const enterBench = () => {
  readOnly = true
}

/**
 * @param {string} what the refused change, for the message
 * @throws {Error} in the test bench's read-only mode
 */
const refuseInBench = (what) => {
  if (readOnly) throw new Error(`the test screen is read-only: ${what} is refused`)
}

/**
 * @typedef {import('./conversation.js').WireMessage} WireMessage
 * @typedef {import('./conversation.js').WireEvent} WireEvent
 */

/**
 * Create a new session, or resume one when id is given.
 *
 * @param {string} cwd
 * @param {string | null} id
 * @returns {Promise<string>} the session id
 */
export const openSession = async (cwd, id = null) => {
  if (id === null) refuseInBench('creating a chat')
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(id === null ? { cwd } : { cwd, id }),
  })
  if (!res.ok) throw new Error(`open session: status ${res.status}`)
  return /** @type {{ id: string }} */ (await res.json()).id
}

/**
 * Create a new session, on `model` at `thinking` when given (an unknown
 * model or effort leaves the session on its defaults).
 *
 * @param {string} cwd
 * @param {string | null} model the id of the model picked before the session existed
 * @param {string | null} [thinking] the effort picked with it
 * @returns {Promise<{ id: string, model: import('./state.js').ModelInfo | null }>}
 */
export const createSession = async (cwd, model, thinking = null) => {
  refuseInBench('creating a chat')
  const request = {
    cwd,
    ...(model === null ? {} : { model }),
    ...(thinking === null ? {} : { thinking }),
  }
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (!res.ok) throw new Error(`create session: status ${res.status}`)
  const body = /** @type {{ id: string, model?: import('./state.js').ModelInfo | null }} */ (
    await res.json()
  )
  return { id: body.id, model: body.model ?? null }
}

/**
 * The model a new chat starts on, from pi's settings; null when unknown.
 *
 * @returns {Promise<import('./state.js').ModelInfo | null>}
 */
export const fetchDefaultModel = async () => {
  const res = await fetch('/api/models/default')
  if (!res.ok) throw new Error(`default model: status ${res.status}`)
  return /** @type {{ model: import('./state.js').ModelInfo | null }} */ (await res.json()).model
}

/**
 * @returns {Promise<{ home: string, defaultPath: string, workspaces: string[] }>}
 */
export const fetchWorkspaces = async () => {
  const res = await fetch('/api/workspaces')
  if (!res.ok) throw new Error(`workspaces: status ${res.status}`)
  return /** @type {{ home: string, defaultPath: string, workspaces: string[] }} */ (
    await res.json()
  )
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
  refuseInBench('adding a directory')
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
 * @returns {Promise<WireMessage[]>}
 */
export const fetchTranscript = async (sessionId) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`)
  if (!res.ok) throw new Error(`transcript: status ${res.status}`)
  return /** @type {{ messages: WireMessage[] }} */ (await res.json()).messages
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
 * Start a prompt; the run continues server-side whether or not a client
 * is attached. Sent while a run is in flight, the prompt is queued for the
 * agent's next step instead.
 *
 * @param {string} sessionId
 * @param {string} text
 * @param {import('./conversation.js').WireImage[]} [images] base64 photo attachments
 * @param {Array<{ id: string, name: string }>} [documents] uploaded documents, as `uploadDocument` answered
 * @returns {Promise<{ queued: boolean }>} whether it joined a running reply
 * @throws {Error} when the session is unknown, its model cannot see photos, or a document is gone
 */
export const sendPrompt = async (sessionId, text, images = [], documents = []) => {
  refuseInBench('sending')
  /** @type {Record<string, unknown>} */
  const body = { text }
  if (images.length > 0) body.images = images
  if (documents.length > 0) body.documents = documents
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const body = /** @type {{ error?: string }} */ (await res.json().catch(() => ({})))
    throw new Error(body.error ?? `prompt failed: ${res.status}`)
  }
  const answer = /** @type {{ queued?: boolean }} */ (await res.json().catch(() => ({})))
  return { queued: answer.queued === true }
}

/**
 * Stream a document to pi-serve's store. XHR rather than fetch, because
 * only XHR reports upload progress.
 *
 * @param {Blob} file
 * @param {string} name the name it was picked under
 * @param {(fraction: number) => void} onProgress called with 0..1 as bytes go out
 * @param {AbortSignal} signal cancels the upload
 * @returns {Promise<{ id: string, name: string, kind: string, size: string }>}
 * @throws {Error} with the server's reason when the document is refused, or when cancelled
 */
export const uploadDocument = async (file, name, onProgress, signal) => {
  refuseInBench('uploading')
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', `/api/files?name=${encodeURIComponent(name)}`)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      const answer = /** @type {Record<string, unknown>} */ (
        (() => {
          try {
            return JSON.parse(xhr.responseText)
          } catch {
            return {}
          }
        })()
      )
      if (xhr.status === 201) {
        resolve(/** @type {{ id: string, name: string, kind: string, size: string }} */ (answer))
      } else {
        reject(new Error(String(answer.error ?? `upload failed: ${xhr.status}`)))
      }
    }
    xhr.onerror = () => reject(new Error(`${name} did not upload; check that pi-serve is running`))
    xhr.onabort = () => reject(new Error('cancelled'))
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(file)
  })
}

/**
 * List the chat models a provider offers, or every provider's when no
 * provider is named.
 *
 * @param {string} [provider]
 * @returns {Promise<import('./state.js').ModelInfo[]>}
 */
export const fetchModels = async (provider = '') => {
  const suffix = provider === '' ? '' : `?provider=${encodeURIComponent(provider)}`
  const res = await fetch(`/api/models${suffix}`)
  if (!res.ok) throw new Error(`models: status ${res.status}`)
  return /** @type {{ models: import('./state.js').ModelInfo[] }} */ (await res.json()).models
}

/**
 * Switch the model a session runs with.
 *
 * @param {string} sessionId
 * @param {string} modelId `provider/model-id` — a bare id resolves only in
 *   the session's current provider
 * @returns {Promise<import('./state.js').ModelInfo>} the adopted model
 * @throws {Error} when the session or model is unknown
 */
export const setSessionModel = async (sessionId, modelId) => {
  refuseInBench('changing the model')
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: modelId }),
  })
  const body = /** @type {{ model?: import('./state.js').ModelInfo, error?: string }} */ (
    await res.json().catch(() => ({}))
  )
  if (!res.ok || body.model === undefined)
    throw new Error(body.error ?? `model switch failed: ${res.status}`)
  return body.model
}

/**
 * Change a session's thinking level; answers the level pi applied.
 *
 * @param {string} sessionId
 * @param {string} level
 * @returns {Promise<string>}
 * @throws {Error} when the session or level is unknown
 */
export const setSessionThinking = async (sessionId, level) => {
  refuseInBench('changing the thinking level')
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/thinking`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ level }),
  })
  const body = /** @type {{ level?: string, error?: string }} */ (
    await res.json().catch(() => ({}))
  )
  if (!res.ok || body.level === undefined)
    throw new Error(body.error ?? `effort change failed: ${res.status}`)
  return body.level
}

/**
 * Attach to a session: a snapshot, the in-flight run replayed, then live
 * events until settled.
 *
 * @param {string} sessionId
 * @param {(event: WireEvent) => void} onEvent
 * @param {AbortSignal} signal
 * @returns {Promise<boolean>} true when the stream reached settled, false
 *   when it ended early (dropped connection)
 */
export const attachStream = async (sessionId, onEvent, signal) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/stream`, { signal })
  if (!res.ok || res.body === null) throw new Error(`attach failed: ${res.status}`)
  let settled = false
  for await (const frame of readSse(chunksOf(res.body))) {
    settled = frame.event === 'settled'
    onEvent({ ...frame.data, type: frame.event })
  }
  return settled
}

/**
 * Hold the app's request stream open, handing each screenshot request and
 * test run's kind and data to `onRequest`, until the stream ends or the
 * signal aborts.
 *
 * @param {(kind: 'capture' | 'bench', data: unknown) => void} onRequest
 * @param {AbortSignal} signal
 * @returns {Promise<void>}
 * @throws {Error} when the server refuses the stream
 */
export const listenForCaptures = async (onRequest, signal) => {
  const res = await fetch('/api/captures/stream', { signal })
  if (!res.ok || res.body === null) throw new Error(`captures: status ${res.status}`)
  for await (const frame of readSse(chunksOf(res.body))) {
    if (frame.event === 'capture' || frame.event === 'bench') onRequest(frame.event, frame.data)
  }
}

/**
 * Tell pi-serve why a screenshot could not be taken.
 *
 * @param {string} id the capture request's id
 * @param {string} message
 * @returns {Promise<void>}
 */
export const reportCaptureFailure = async (id, message) => {
  await fetch(`/api/captures/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ error: message }),
  }).catch(() => undefined)
}

/**
 * Hand pi-serve a test run's log, or why the run failed.
 *
 * @param {string} id the run's id
 * @param {{ log: unknown } | { error: string }} report
 * @returns {Promise<void>}
 */
export const reportBench = async (id, report) => {
  await fetch(`/api/bench/${encodeURIComponent(id)}/log`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
  }).catch(() => undefined)
}

/**
 * Stop a run. Messages still queued for it are dropped from the run and
 * handed back.
 *
 * @param {string} sessionId
 * @returns {Promise<string[]>} the queued messages the stop handed back
 */
export const abortSession = async (sessionId) => {
  refuseInBench('stopping a reply')
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
    method: 'POST',
  })
  const body = /** @type {{ restored?: unknown }} */ (await res.json().catch(() => ({})))
  return Array.isArray(body.restored) ? body.restored.map(String) : []
}

/**
 * The user's tap on an Install card: install, or not now.
 *
 * @param {string} toolCallId the install tool call the card belongs to
 * @param {boolean} install
 * @returns {Promise<boolean>} false when the install is no longer waiting
 */
export const answerInstall = async (toolCallId, install) => {
  refuseInBench('answering an install')
  const res = await fetch(`/api/installs/${encodeURIComponent(toolCallId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ install }),
  })
  return res.ok
}

/**
 * Delete a session: the server moves its file to the trash.
 *
 * @param {string} sessionId
 * @returns {Promise<void>}
 * @throws {Error} when the server refuses (409 while a run is in flight)
 */
export const deleteSession = async (sessionId) => {
  refuseInBench('deleting a chat')
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
  if (!res.ok) {
    const body = /** @type {{ error?: string }} */ (await res.json().catch(() => ({})))
    throw new Error(body.error ?? `delete: status ${res.status}`)
  }
}

/**
 * @returns {Promise<import('../src/server.mjs').TrashedChat[]>} deleted chats,
 *   most recently deleted first
 */
export const fetchTrash = async () => {
  const res = await fetch('/api/trash')
  if (!res.ok) throw new Error(`trash: status ${res.status}`)
  return /** @type {{ sessions: import('../src/server.mjs').TrashedChat[] }} */ (await res.json())
    .sessions
}

/**
 * Move a deleted chat back among the chats.
 *
 * @param {string} sessionId
 * @returns {Promise<void>}
 */
export const restoreSession = async (sessionId) => {
  refuseInBench('restoring a chat')
  const res = await fetch(`/api/trash/${encodeURIComponent(sessionId)}/restore`, {
    method: 'POST',
  })
  if (!res.ok) {
    const body = /** @type {{ error?: string }} */ (await res.json().catch(() => ({})))
    throw new Error(body.error ?? `restore: status ${res.status}`)
  }
}

/**
 * Fuzzy-search every chat's title and text on the server.
 *
 * @param {string} query
 * @param {AbortSignal} signal aborts a search a newer keystroke replaced
 * @returns {Promise<import('./state.js').SearchHit[]>}
 */
export const searchSessions = async (query, signal) => {
  const res = await fetch(`/api/sessions/search?q=${encodeURIComponent(query)}&limit=30`, {
    signal,
  })
  if (!res.ok) throw new Error(`search: status ${res.status}`)
  return /** @type {{ sessions: import('./state.js').SearchHit[] }} */ (await res.json()).sessions
}

/**
 * A chat's context-window use and spend, as pi reports them.
 *
 * @param {string} sessionId
 * @returns {Promise<import('./state.js').ChatUsage>}
 */
export const fetchUsage = async (sessionId) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/usage`)
  if (!res.ok) throw new Error(`usage: status ${res.status}`)
  return /** @type {import('./state.js').ChatUsage} */ (await res.json())
}
