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
 * Create a new session on `choice`, or on the server's default when none
 * is given. Answers the model and effort it starts on.
 *
 * @param {string} cwd
 * @param {import('./model-plan.js').Choice | null} choice the choice in force on home
 * @returns {Promise<{ id: string, model: import('./state.js').ModelInfo | null, thinking: string | null }>}
 */
export const createSession = async (cwd, choice) => {
  refuseInBench('creating a chat')
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(choice === null ? { cwd } : { cwd, choice }),
  })
  if (!res.ok) throw new Error(`create session: status ${res.status}`)
  const body =
    /** @type {{ id: string, model?: import('./state.js').ModelInfo | null, thinking?: string }} */ (
      await res.json()
    )
  return { id: body.id, model: body.model ?? null, thinking: body.thinking ?? null }
}

/**
 * Whether the plan is out of quota, and until when (ms). The folder `cwd`
 * says which mode's ranking the choices go with.
 *
 * @param {string} cwd
 * @returns {Promise<import('./model-plan.js').OutOfQuota>}
 */
export const fetchOutOfQuota = async (cwd) => {
  const res = await fetch(`/api/models/choices?cwd=${encodeURIComponent(cwd)}`)
  if (!res.ok) throw new Error(`model choices: status ${res.status}`)
  return /** @type {{ out: import('./model-plan.js').OutOfQuota }} */ (await res.json()).out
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
 * Put a session on a choice: its model and effort together.
 *
 * @param {string} sessionId
 * @param {import('./model-plan.js').Choice | { provider: string, model: string, thinking: string }} choice
 * @returns {Promise<{ model: import('./state.js').ModelInfo, thinking: string }>} what the session adopted
 * @throws {Error} when the session or model is unknown
 */
export const setSessionChoice = async (sessionId, choice) => {
  refuseInBench('changing the model')
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: choice.provider,
      id: choice.model,
      thinking: choice.thinking,
    }),
  })
  const body =
    /** @type {{ model?: import('./state.js').ModelInfo, thinking?: string, error?: string }} */ (
      await res.json().catch(() => ({}))
    )
  if (!res.ok || body.model === undefined || body.thinking === undefined)
    throw new Error(body.error ?? `model switch failed: ${res.status}`)
  return { model: body.model, thinking: body.thinking }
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
 * Run a command of yours in a chat's folder; its output streams on the
 * chat's stream.
 *
 * @param {string} sessionId
 * @param {string} command
 * @param {boolean} excluded kept from the model (`!!`)
 * @returns {Promise<void>}
 * @throws when the server refuses the command
 */
export const runBash = async (sessionId, command, excluded) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/bash`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command, excluded }),
  })
  if (!res.ok) throw new Error(`command: status ${res.status}`)
}

/**
 * A chat's context-window use and spend, as pi reports them.
 *
 * @param {string} sessionId
 * @returns {Promise<import('./state.js').ChatUsage>}
 * @throws when the server answers with an error status
 */
export const fetchUsage = async (sessionId) => {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/usage`)
  if (!res.ok) throw new Error(`usage: status ${res.status}`)
  return /** @type {import('./state.js').ChatUsage} */ (await res.json())
}

/**
 * The whisper install's status and any setup progress.
 *
 * @returns {Promise<{ cli: boolean, model: boolean, ready: boolean, settingUp: boolean, log: string[] }>}
 */
export const fetchVoice = async () => {
  const res = await fetch('/api/voice')
  if (!res.ok) throw new Error(`voice: status ${res.status}`)
  return /** @type {{ cli: boolean, model: boolean, ready: boolean, settingUp: boolean, log: string[] }} */ (
    await res.json()
  )
}

/**
 * Start the whisper.cpp setup; the server answers at once and the
 * progress comes from polling `fetchVoice`.
 */
export const startVoiceSetup = async () => {
  const res = await fetch('/api/voice/setup', { method: 'POST' })
  if (!res.ok) throw new Error(`voice setup: status ${res.status}`)
}

/**
 * Turn the kept recording — or one window of it — into text. A live pass
 * names `from`, milliseconds into the recording, so the server decodes
 * only what is not committed yet, and answers with words timed from that
 * point. The recording itself never leaves the server: the shell streams
 * it there directly.
 *
 * @param {number} from window start in milliseconds; 0 transcribes it all
 * @returns {Promise<{ text: string, words?: import('./voice.js').WordTiming[] }>}
 *   the window's transcript and its timed words
 * @throws the server's reason when it could not transcribe
 */
export const transcribeVoice = async (from = 0) => {
  const query = from > 0 ? `?from=${from}` : ''
  const res = await fetch(`/api/voice/transcribe${query}`, { method: 'POST' })
  const found =
    /** @type {{ error?: string, text: string, words?: import('./voice.js').WordTiming[] }} */ (
      await res.json()
    )
  if (!res.ok) throw new Error(found.error ?? `status ${res.status}`)
  return found
}

/**
 * @typedef {{ ok: true } | { ok: false, reason: import('./pairing.js').PairRefusal }} PairStep
 */

/**
 * @returns {Promise<boolean>} whether pi-serve already trusts this app
 */
export const pairStatus = async () => {
  const res = await fetch('/api/pair')
  return /** @type {{ paired?: boolean }} */ (await res.json()).paired === true
}

/**
 * POST to a pairing endpoint and fold its answer into a step.
 *
 * @param {string} url
 * @param {string | undefined} body JSON, when the step carries one
 * @returns {Promise<PairStep>} refusals carry pi-serve's reason; a failed request is `offline`
 */
const pairStep = async (url, body) => {
  try {
    const res = await fetch(url, {
      method: 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body }),
    })
    if (res.ok) return { ok: true }
    const { error } = /** @type {{ error: import('./pairing.js').PairRefusal }} */ (
      await res.json()
    )
    return { ok: false, reason: error }
  } catch {
    return { ok: false, reason: 'offline' }
  }
}

/**
 * Ask pi-serve to post a fresh pairing code as a notification.
 *
 * @returns {Promise<PairStep>}
 */
export const requestPairCode = () => pairStep('/api/pair/code', undefined)

/**
 * Pair this app with the code the person typed; the app's secret rides in
 * its cookie, set by the shell.
 *
 * @param {string} code six digits
 * @returns {Promise<PairStep>}
 */
export const submitPairCode = (code) => pairStep('/api/pair', JSON.stringify({ code }))
