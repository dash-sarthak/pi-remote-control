/**
 * @typedef {import('./server.mjs').SessionHandle} SessionHandle
 * @typedef {import('./server.mjs').SessionsPort} SessionsPort
 */

/**
 * Map one pi event to the pitalk protocol, dropping everything the UI
 * does not render.
 *
 * @param {{ type: string, assistantMessageEvent?: { type: string, delta?: string }, toolName?: string, aborted?: boolean }} event
 * @returns {{ type: string, text?: string, name?: string } | null}
 */
const normalize = (event) => {
  if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
    return { type: 'delta', text: event.assistantMessageEvent.delta ?? '' }
  }
  if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'thinking_delta') {
    return { type: 'thinking', text: event.assistantMessageEvent.delta ?? '' }
  }
  if (event.type === 'tool_execution_start')
    return { type: 'tool_start', name: event.toolName ?? '' }
  if (event.type === 'tool_execution_end') return { type: 'tool_end', name: event.toolName ?? '' }
  if (event.type === 'agent_settled') return { type: 'settled' }
  return null
}

/**
 * Flatten a pi message into one role/text pair; non-renderable roles
 * become null. Text content may be a plain string or a block array —
 * only text and thinking blocks survive either way.
 *
 * @param {{ role: string, content: unknown }} message
 * @returns {{ row: { role: string, text: string, thinking?: string }, keep: boolean } | null}
 */
const toTranscriptRow = (message) => {
  if (message.role !== 'user' && message.role !== 'assistant') return null
  if (message.role === 'user') {
    const text = flattenText(message.content)
    return text === null ? null : { row: { role: 'user', text }, keep: true }
  }
  const blocks = Array.isArray(message.content) ? message.content : []
  const text = blocks
    .filter((part) => part !== null && typeof part === 'object' && part.type === 'text')
    .map((part) => /** @type {{text: string}} */ (part).text)
    .join('')
  const thinking = blocks
    .filter((part) => part !== null && typeof part === 'object' && part.type === 'thinking')
    .map((part) => /** @type {{thinking: string}} */ (part).thinking)
    .join('')
  const row = /** @type {{ role: string, text: string, thinking?: string }} */ ({
    role: 'assistant',
    text,
  })
  if (thinking !== '') row.thinking = thinking
  return { row, keep: text !== '' }
}

/**
 * @param {unknown} content a string or an array of content blocks
 * @returns {string | null} the concatenated text, or null for
 *   non-string non-array content
 */
const flattenText = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  return content
    .filter((part) => part !== null && typeof part === 'object' && part.type === 'text')
    .map((part) => /** @type {{text: string}} */ (part).text)
    .join('')
}

/**
 * Wrap a pi AgentSession in the pitalk session-handle contract.
 *
 * @param {{ sessionId: string, subscribe(fn: (e: unknown) => void): () => void, prompt(text: string): Promise<void>, abort(): Promise<void>, messages: Array<{ role: string, content: unknown }> }} session
 * @returns {SessionHandle}
 */
const wrapHandle = (session) => ({
  id: session.sessionId,
  subscribe(/** @type {import('./server.mjs').SessionListener} */ listener) {
    return session.subscribe((event) => {
      const normalized = normalize(/** @type {any} */ (event))
      if (normalized !== null) listener(normalized)
    })
  },
  prompt: (/** @type {string} */ text) => session.prompt(text),
  abort: () => session.abort(),
  transcript: () => {
    /** @type {Array<{role: string, text: string, thinking?: string}>} */
    const rows = []
    for (const message of session.messages) {
      const entry = toTranscriptRow(message)
      if (entry !== null && entry.keep) rows.push(entry.row)
    }
    return Promise.resolve(rows)
  },
})

/**
 * Build the sessions port backed by the installed pi SDK. The SDK module
 * is injected so the release directory is resolved by the caller and the
 * adapter stays testable without the package.
 *
 * @param {{ SessionManager: { create(cwd: string): Promise<{sessionId: string}>, list(cwd: string): Promise<Array<{id: string, name?: string, firstMessage: string, modified: Date, path: string, cwd?: string}>>, listAll(): Promise<Array<{id: string, path: string, name?: string, firstMessage: string, modified: Date, cwd?: string}>>, open(path: string): Promise<{sessionId: string}> }, createAgentSession(opts: { sessionManager: unknown }): Promise<{ session: unknown }> }} pi
 * @returns {SessionsPort}
 */
export const createPiSessions = (pi) => ({
  async list(/** @type {string} */ cwd) {
    const infos = await pi.SessionManager.list(cwd)
    return infos.map((info) => ({
      id: info.id,
      title: info.name ?? info.firstMessage,
      modified: info.modified.getTime(),
    }))
  },
  async create(/** @type {string} */ cwd) {
    const sessionManager = await pi.SessionManager.create(cwd)
    const { session } = await pi.createAgentSession({ sessionManager })
    return wrapHandle(/** @type {any} */ (session))
  },
  async open(/** @type {string} */ id) {
    const all = await pi.SessionManager.listAll()
    const info = all.find((entry) => entry.id === id)
    if (info === undefined) throw new Error(`no session with id ${id}`)
    const sessionManager = await pi.SessionManager.open(info.path)
    const { session } = await pi.createAgentSession({ sessionManager })
    return wrapHandle(/** @type {any} */ (session))
  },
  async recent(/** @type {number} */ limit) {
    const all = await pi.SessionManager.listAll()
    return all
      .slice()
      .sort((a, b) => b.modified.getTime() - a.modified.getTime())
      .slice(0, limit)
      .map((info) => ({
        id: info.id,
        title: info.name ?? info.firstMessage,
        modified: info.modified.getTime(),
        cwd: info.cwd ?? '',
      }))
  },
})
