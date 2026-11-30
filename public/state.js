/**
 * The chat state machine: transcript, streaming turn, and picker data.
 * Pure — no DOM, no network. Rendering reads it; actions mutate and
 * return it.
 *
 * @typedef {{ name: string, running: boolean }} ToolCall
 * @typedef {{ role: 'user', text: string } | { role: 'assistant', text: string, tools: ToolCall[] }} Message
 * @typedef {{
 *   view: 'sessions' | 'chat',
 *   projects: string[],
 *   cwd: string | null,
 *   sessions: Array<{ id: string, title: string, modified: number }>,
 *   sessionId: string | null,
 *   status: 'idle' | 'streaming',
 *   error: string | null,
 *   draft: string,
 *   messages: Message[],
 * }} ChatState
 */

/**
 * The state before anything is loaded or chosen.
 * @returns {ChatState}
 */
export const initialState = () => ({
  view: 'sessions',
  projects: [],
  cwd: null,
  sessions: [],
  sessionId: null,
  status: 'idle',
  error: null,
  draft: '',
  messages: [],
})

/**
 * @param {ChatState} state
 * @param {string[]} projects
 * @returns {ChatState}
 */
export const setProjects = (state, projects) => ({ ...state, projects })

/**
 * @param {ChatState} state
 * @param {Array<{ id: string, title: string, modified: number }>} sessions
 * @returns {ChatState}
 */
export const setSessions = (state, sessions) => ({ ...state, sessions })

/**
 * @param {ChatState} state
 * @param {string} cwd
 * @returns {ChatState}
 */
export const chooseProject = (state, cwd) => ({ ...state, cwd })

/**
 * Enter the chat view with a fresh session.
 * @param {ChatState} state
 * @param {string} sessionId
 * @returns {ChatState}
 */
export const newSession = (state, sessionId) => ({
  ...state,
  view: 'chat',
  sessionId,
  messages: [],
  error: null,
})

/**
 * Enter the chat view resuming a session with its transcript.
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {Array<{role: string, text: string}>} transcript
 * @returns {ChatState}
 */
export const resumeSession = (state, sessionId, transcript) => ({
  ...state,
  view: 'chat',
  sessionId,
  messages: transcript.map((row) =>
    row.role === 'user'
      ? { role: 'user', text: row.text }
      : { role: 'assistant', text: row.text, tools: [] },
  ),
  error: null,
})

/**
 * @param {ChatState} state
 * @param {string} draft
 * @returns {ChatState}
 */
export const setDraft = (state, draft) => ({ ...state, draft })

/**
 * Open a streaming turn: the user message plus an empty assistant reply.
 * @param {ChatState} state
 * @param {string} text
 * @returns {ChatState}
 */
export const beginTurn = (state, text) => ({
  ...state,
  status: 'streaming',
  draft: '',
  error: null,
  messages: [...state.messages, { role: 'user', text }, { role: 'assistant', text: '', tools: [] }],
})

/** @param {ChatState} state */
const streamingReply = (state) => {
  const last = state.messages.at(-1)
  return last !== undefined && last.role === 'assistant' ? last : null
}

/**
 * @param {ChatState} state
 * @param {string} delta
 * @returns {ChatState}
 */
export const appendDelta = (state, delta) => {
  const reply = streamingReply(state)
  if (reply === null) return state
  return {
    ...state,
    messages: [...state.messages.slice(0, -1), { ...reply, text: reply.text + delta }],
  }
}

/**
 * @param {ChatState} state
 * @param {string} name
 * @returns {ChatState}
 */
export const toolStart = (state, name) => {
  const reply = streamingReply(state)
  if (reply === null) return state
  return {
    ...state,
    messages: [
      ...state.messages.slice(0, -1),
      { ...reply, tools: [...reply.tools, { name, running: true }] },
    ],
  }
}

/**
 * @param {ChatState} state
 * @param {string} name
 * @returns {ChatState}
 */
export const toolEnd = (state, name) => {
  const reply = streamingReply(state)
  if (reply === null) return state
  return {
    ...state,
    messages: [
      ...state.messages.slice(0, -1),
      {
        ...reply,
        tools: reply.tools.map((tool) =>
          tool.name === name && tool.running ? { ...tool, running: false } : tool,
        ),
      },
    ],
  }
}

/**
 * Close the streaming turn.
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const settle = (state) => ({ ...state, status: 'idle' })

/**
 * Surface a failure and close the turn, keeping the transcript.
 * @param {ChatState} state
 * @param {string} message
 * @returns {ChatState}
 */
export const fail = (state, message) => ({ ...state, status: 'idle', error: message })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const clearError = (state) => ({ ...state, error: null })

/**
 * Leave the chat view for the session picker.
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const backToSessions = (state) => ({
  ...state,
  view: 'sessions',
  sessionId: null,
  messages: [],
  status: 'idle',
  error: null,
})
