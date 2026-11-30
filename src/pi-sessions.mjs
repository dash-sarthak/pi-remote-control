/**
 * @typedef {import('./server.mjs').SessionHandle} SessionHandle
 * @typedef {import('./server.mjs').SessionsPort} SessionsPort
 */

/**
 * @typedef {import('../public/conversation.js').WireMessage} WireMessage
 * @typedef {import('../public/conversation.js').WireBlock} WireBlock
 * @typedef {import('../public/conversation.js').WireEvent} WireEvent
 * @typedef {{ type?: unknown, text?: unknown, thinking?: unknown, id?: unknown, name?: unknown, arguments?: unknown }} PiBlock
 */

/**
 * @param {unknown} value
 * @returns {PiBlock[]}
 */
const blocksOf = (value) =>
  Array.isArray(value) ? value.filter((part) => part !== null && typeof part === 'object') : []

/**
 * @param {unknown} content a string, or an array of content blocks
 * @returns {string} the concatenated text blocks
 */
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : blocksOf(content)
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => String(part.text))
        .join('')

/**
 * @param {PiBlock} block
 * @returns {WireBlock | null}
 */
const wireBlock = (block) => {
  if (block.type === 'text') return { type: 'text', text: String(block.text ?? '') }
  if (block.type === 'thinking') return { type: 'thinking', text: String(block.thinking ?? '') }
  if (block.type === 'toolCall') {
    const args =
      block.arguments !== null && typeof block.arguments === 'object' ? block.arguments : {}
    return {
      type: 'toolCall',
      id: String(block.id ?? ''),
      name: String(block.name ?? ''),
      args: /** @type {Record<string, unknown>} */ (args),
    }
  }
  return null
}

/**
 * Prune a pi message to what the UI renders; roles the UI does not show
 * become null.
 *
 * @param {{ role?: unknown, content?: unknown, stopReason?: unknown, errorMessage?: unknown, toolCallId?: unknown, isError?: unknown, durationMs?: unknown }} message
 * @returns {WireMessage | null}
 */
export const wireMessage = (message) => {
  if (message.role === 'user') return { role: 'user', text: textOf(message.content) }
  if (message.role === 'assistant') {
    /** @type {WireMessage} */
    const out = {
      role: 'assistant',
      content: blocksOf(message.content).flatMap((block) => wireBlock(block) ?? []),
    }
    if (typeof message.stopReason === 'string') out.stopReason = message.stopReason
    if (typeof message.errorMessage === 'string') out.errorMessage = message.errorMessage
    return out
  }
  if (message.role === 'toolResult') {
    /** @type {WireMessage} */
    const out = {
      role: 'toolResult',
      toolCallId: String(message.toolCallId ?? ''),
      text: textOf(message.content),
      isError: message.isError === true,
    }
    if (typeof message.durationMs === 'number') out.durationMs = message.durationMs
    return out
  }
  return null
}

/** @type {Record<string, 'text' | 'thinking' | 'toolCall'>} */
const blockStarts = { text_start: 'text', thinking_start: 'thinking', toolcall_start: 'toolCall' }

/**
 * Map one pi event to the pitalk wire protocol, dropping everything the UI
 * does not render.
 *
 * @param {any} event a pi AgentSession event
 * @returns {WireEvent | null}
 */
export const wireEvent = (event) => {
  const role = event.message?.role
  if (event.type === 'message_start') return role === 'assistant' ? { type: 'message_start' } : null
  if (event.type === 'message_update') {
    const inner = event.assistantMessageEvent ?? {}
    const index = Number(inner.contentIndex ?? 0)
    const kind = blockStarts[inner.type]
    if (kind !== undefined) return { type: 'block_start', index, kind }
    if (inner.type === 'text_delta' || inner.type === 'thinking_delta') {
      return { type: 'block_delta', index, delta: String(inner.delta ?? '') }
    }
    return null
  }
  if (event.type === 'message_end') {
    return role === 'assistant'
      ? { type: 'message_end', message: wireMessage(event.message) }
      : null
  }
  if (event.type === 'tool_execution_start') {
    return {
      type: 'tool_start',
      id: event.toolCallId,
      name: event.toolName,
      args: event.args ?? {},
    }
  }
  if (event.type === 'tool_execution_update') {
    return {
      type: 'tool_update',
      id: event.toolCallId,
      output: textOf(event.partialResult?.content),
    }
  }
  if (event.type === 'tool_execution_end') {
    /** @type {WireEvent} */
    const out = {
      type: 'tool_end',
      id: event.toolCallId,
      output: textOf(event.result?.content),
      isError: event.isError === true,
    }
    if (typeof event.durationMs === 'number') out.durationMs = event.durationMs
    return out
  }
  if (event.type === 'agent_settled') return { type: 'settled' }
  return null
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
      const wired = wireEvent(event)
      if (wired !== null) listener(wired)
    })
  },
  prompt: (/** @type {string} */ text) => session.prompt(text),
  abort: () => session.abort(),
  transcript: () =>
    Promise.resolve(session.messages.flatMap((message) => wireMessage(message) ?? [])),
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
