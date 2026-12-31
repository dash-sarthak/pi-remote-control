import { BridgeClient, ChatBackend, MemoryStore } from './pirc/client/index.js'
import { mountConnectionNotice } from './connection-notice.js'
import { openLocalStore } from './local-store.js'
import { forgetPairing, LAST_CHAT_KEY, onReturn, paired, platform } from './platform.js'

/**
 * PiChat's server API, over the bridge. PiChat's own api.js spoke HTTP and
 * SSE to pi-serve on loopback; this one keeps every export PiChat's modules
 * import, with the same arguments and answers, and answers them through
 * `@pirc/client`'s ChatBackend: the WebSocket to the laptop's bridge, pi's
 * RPC events mapped to PiChat's wire on the phone. Nothing else in PiChat's
 * UI changes (assets/UPSTREAM.json lists what does).
 *
 * pi-serve features the bridge does not offer yet answer as an empty list
 * or reject with a reason PiChat shows in its error banner; apps/android's
 * README lists them.
 *
 * @typedef {import('./conversation.js').WireEvent} WireEvent
 * @typedef {import('./conversation.js').WireImage} WireImage
 */

/** @type {ChatBackend | null} */
let backend = null

/** Logs a line under the shell's logcat tag, for scripts and debugging. */
const log = (/** @type {string} */ line) => shellBridge.log(line)

/** @type {Promise<import('./local-store.js').LocalStore | MemoryStore> | null} */
let storage = null

/**
 * The phone's IndexedDB store, opened on first use. When IndexedDB cannot
 * open, chats are kept in memory instead: the app still works, it only
 * forgets them when it closes.
 */
const storageOf = () => {
  storage ??= openLocalStore(indexedDB).catch((/** @type {unknown} */ error) => {
    log(`storage unavailable, keeping chats in memory: ${String(error)}`)
    return new MemoryStore()
  })
  return storage
}

/**
 * The client's LocalStore over {@link storageOf}, usable at once while the
 * database opens.
 *
 * @type {import('./pirc/client/index.js').LocalStore}
 */
const phoneStore = {
  get: async (key) => (await storageOf()).get(key),
  put: async (key, value) => (await storageOf()).put(key, value),
  delete: async (key) => (await storageOf()).delete(key),
  keys: async (prefix) => (await storageOf()).keys(prefix),
}

/** Empties the phone's store, so another laptop's chats never show after re-pairing. */
const clearStorage = async () => {
  const opened = await storageOf()
  if ('clear' in opened) await opened.clear()
}

/**
 * Remembers the chat the page just opened, so a cold boot can reopen it
 * (shell.js restores it; going home forgets it there).
 *
 * @param {string} id the opened chat's id
 */
const rememberChat = (id) => {
  try {
    localStorage.setItem(LAST_CHAT_KEY, id)
  } catch {
    // No localStorage (the specs); the chat is just not remembered.
  }
}

/**
 * The backend over the stored pairing, made on first use. A revoked phone
 * forgets its pairing and reloads into the pairing screen.
 *
 * @returns {ChatBackend}
 * @throws {Error} before the phone is paired
 */
const backendOf = () => {
  if (backend !== null) return backend
  const pairing = paired()
  if (pairing === null) throw new Error('this phone is not paired with a laptop yet')
  const client = new BridgeClient({
    url: pairing.bridgeUrl,
    secret: pairing.secret,
    openSocket: platform.openSocket,
    fetch: platform.fetch,
  })
  let opened = false
  const notice = mountConnectionNotice(document)
  notice(client.state)
  client.onStateChange(notice)
  client.onStateChange((state) => {
    log(`connection ${state.status}${state.status === 'waiting' ? ` ${state.retryInMs} ms` : ''}`)
    if (state.status === 'open' && !opened) {
      opened = true
      log('paired ok')
    }
    if (state.status === 'unpaired') {
      log('unpaired: back to pairing')
      forgetPairing()
      clearStorage()
        .catch((/** @type {unknown} */ error) => log(`could not clear storage: ${String(error)}`))
        .finally(() => location.reload())
    }
  })
  onReturn(document, () => client.reconnectNow())
  backend = new ChatBackend({ client, store: phoneStore })
  return backend
}

/**
 * @param {string} feature what the person tried, as a sentence subject
 * @returns {Error} why it cannot be done here
 */
const notOverTheBridge = (feature) => new Error(`${feature} is not available over the bridge yet`)

/**
 * Create a new session, or resume one when id is given.
 *
 * @param {string} cwd
 * @param {string | null} id
 * @returns {Promise<string>} the session id
 */
export const openSession = (cwd, id = null) => {
  if (id !== null) rememberChat(id)
  return backendOf().open(cwd, id)
}

/**
 * Create a new session on `choice`, or on pi's default when none is given
 * or pi lacks its model. Answers the model and effort it starts on.
 *
 * @param {string} cwd
 * @param {import('./model-plan.js').Choice | null} choice the choice in force on home
 * @returns {Promise<{ id: string, model: import('./state.js').ModelInfo | null, thinking: string | null }>}
 */
export const createSession = async (cwd, choice) => {
  const created = await backendOf().create(cwd, choice)
  rememberChat(created.id)
  return created
}

/**
 * Whether the plan is out of quota, and until when (ms). The bridge keeps
 * no quota book, so no provider is ever reported out.
 *
 * @param {string} _cwd
 * @returns {Promise<import('./model-plan.js').OutOfQuota>}
 */
export const fetchOutOfQuota = async (_cwd) => ({})

/**
 * The bridge's projects as the folders a chat can run in; the first is
 * where a new chat starts. PiChat's boot awaits this last and has nothing
 * to start a chat in without it, so it waits out an unreachable laptop
 * however long that lasts (the connection notice says why), failing only
 * once the connection has ended for good.
 *
 * @returns {Promise<{ home: string | null, defaultPath: string, workspaces: string[] }>}
 */
export const fetchWorkspaces = async () => {
  const found = await backendOf().waitForWorkspaces()
  return { ...found, workspaces: [...found.workspaces] }
}

/**
 * Folders are the bridge's allowlisted projects; browsing the laptop is not offered.
 *
 * @param {string} _path
 * @returns {Promise<{ path: string, dirs: string[] }>}
 */
export const fetchDirs = async (_path) => {
  throw notOverTheBridge('Browsing folders')
}

/**
 * New folders join the bridge's allowlist in its config, not from the phone.
 *
 * @param {string} _path
 * @returns {Promise<string>}
 */
export const createWorkspace = async (_path) => {
  throw notOverTheBridge('Adding a folder')
}

/**
 * Every project's chats, newest first.
 *
 * @param {number} [limit]
 * @returns {Promise<Array<{ id: string, title: string, modified: number, cwd?: string }>>}
 */
export const fetchRecent = async (limit = 30) => {
  const recents = await backendOf().recent(limit)
  log(`recents ${recents.length}`)
  return recents
}

/**
 * Start a prompt; mid-reply it is queued for the agent's next step.
 *
 * @param {string} sessionId
 * @param {string} text
 * @param {WireImage[]} [images] base64 photo attachments
 * @param {Array<{ id: string, name: string }>} [documents] uploaded documents; none can be, over the bridge
 * @returns {Promise<{ queued: boolean }>} whether it joined a running reply
 */
export const sendPrompt = async (sessionId, text, images = [], documents = []) => {
  if (documents.length > 0) throw notOverTheBridge('Attaching documents')
  return backendOf().prompt(sessionId, text, images)
}

/**
 * @param {Blob} _file
 * @param {string} name
 * @param {(fraction: number) => void} _onProgress
 * @param {AbortSignal} _signal
 * @returns {Promise<{ id: string, name: string, kind: string, size: string }>}
 */
export const uploadDocument = async (_file, name, _onProgress, _signal) => {
  throw notOverTheBridge(`Attaching ${name}`)
}

/**
 * Put a session on a choice: its model and effort together.
 *
 * @param {string} sessionId
 * @param {import('./model-plan.js').Choice | { provider: string, model: string, thinking: string }} choice
 * @returns {Promise<{ model: import('./state.js').ModelInfo, thinking: string }>} what the session adopted
 */
export const setSessionChoice = (sessionId, choice) =>
  backendOf().setChoice(sessionId, {
    provider: choice.provider,
    model: choice.model,
    thinking: choice.thinking,
  })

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
export const attachStream = (sessionId, onEvent, signal) =>
  backendOf().attach(
    sessionId,
    (event) => {
      if (event.type === 'snapshot' && Array.isArray(event.messages)) {
        log(`snapshot ${event.messages.length}`)
      }
      onEvent(/** @type {WireEvent} */ (event))
    },
    signal,
  )

/**
 * pi-serve asks the app for screenshots and test runs; the bridge never
 * does, so the stream just stays open until the signal aborts.
 *
 * @param {(kind: 'capture' | 'bench', data: unknown) => void} _onRequest
 * @param {AbortSignal} signal
 * @returns {Promise<void>}
 */
export const listenForCaptures = (_onRequest, signal) =>
  new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))

/**
 * @param {string} _id
 * @param {string} _message
 * @returns {Promise<void>}
 */
export const reportCaptureFailure = async (_id, _message) => {}

/**
 * @param {string} _id
 * @param {{ log: unknown } | { error: string }} _report
 * @returns {Promise<void>}
 */
export const reportBench = async (_id, _report) => {}

/**
 * Stop a run. Messages still queued for it are dropped from the run and
 * handed back.
 *
 * @param {string} sessionId
 * @returns {Promise<string[]>} the queued messages the stop handed back
 */
export const abortSession = (sessionId) => backendOf().abort(sessionId)

/**
 * Install cards come from a pi-serve tool the bridge's sessions do not run.
 *
 * @param {string} _toolCallId
 * @param {boolean} _install
 * @returns {Promise<boolean>} false: no install is waiting
 */
export const answerInstall = async (_toolCallId, _install) => false

/**
 * @param {string} _sessionId
 * @returns {Promise<void>}
 */
export const deleteSession = async (_sessionId) => {
  throw notOverTheBridge('Deleting a chat')
}

/**
 * @returns {Promise<import('./state.js').TrashedChat[]>} nothing: the bridge keeps no trash
 */
export const fetchTrash = async () => []

/**
 * @param {string} _sessionId
 * @returns {Promise<void>}
 */
export const restoreSession = async (_sessionId) => {
  throw notOverTheBridge('Restoring a chat')
}

/**
 * Chats whose title contains the query; the bridge has no full-text index.
 *
 * @param {string} query
 * @param {AbortSignal} signal aborts a search a newer keystroke replaced
 * @returns {Promise<import('./state.js').SearchHit[]>}
 */
export const searchSessions = async (query, signal) => {
  const hits = await backendOf().search(query)
  if (signal.aborted) throw new DOMException('aborted', 'AbortError')
  return hits
}

/**
 * Run a command of yours in the chat's folder on the laptop.
 *
 * @param {string} sessionId
 * @param {string} command
 * @param {boolean} excluded kept from the model (`!!`)
 * @returns {Promise<void>} once it has started; the stream carries it to its end
 */
export const runBash = (sessionId, command, excluded) =>
  backendOf().runBash(sessionId, command, excluded)

/**
 * A chat's context-window use and spend, as pi reports them.
 *
 * @param {string} sessionId
 * @returns {Promise<import('./state.js').ChatUsage>}
 */
export const fetchUsage = (sessionId) => backendOf().usage(sessionId)

/**
 * Dictation over the bridge is Phase 9: nothing is installed.
 *
 * @returns {Promise<{ cli: boolean, model: boolean, ready: boolean, settingUp: boolean, log: string[] }>}
 */
export const fetchVoice = async () => ({
  cli: false,
  model: false,
  ready: false,
  settingUp: false,
  log: [],
})

/** @returns {Promise<void>} */
export const startVoiceSetup = async () => {
  throw notOverTheBridge('Dictation')
}

/**
 * @param {number} [_chunk]
 * @returns {Promise<{ text: string, chunks: number }>}
 */
export const transcribeChunk = async (_chunk = 0) => {
  throw notOverTheBridge('Dictation')
}
