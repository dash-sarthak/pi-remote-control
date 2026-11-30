/**
 * The chat state machine: transcript, streaming turn, and picker data.
 * Pure — no DOM, no network. Rendering reads it; actions mutate and
 * return it.
 *
 * @typedef {{ name: string, running: boolean }} ToolCall
 * @typedef {{ role: 'user', text: string } | { role: 'assistant', text: string, thinking: string, tools: ToolCall[], open?: boolean }} Message
 * @typedef {{
 *   view: 'home' | 'chat',
 *   drawerOpen: boolean,
 *   recents: Array<{ id: string, title: string, modified: number, cwd?: string }>,
 *   workspaces: string[],
 *   defaultWorkspace: string | null,
 *   cwd: string | null,
 *   sessions: Array<{ id: string, title: string, modified: number }>,
 *   sessionId: string | null,
 *   status: 'idle' | 'streaming',
 *   error: string | null,
 *   draft: string,
 *   messages: Message[],
 *   browser: { open: boolean, path: string | null, dirs: string[] },
 * }} ChatState
 */

/**
 * The state before anything is loaded or chosen.
 * @returns {ChatState}
 */
export const initialState = () => ({
  view: 'home',
  drawerOpen: false,
  recents: [],
  workspaces: [],
  defaultWorkspace: null,
  cwd: null,
  sessions: [],
  sessionId: null,
  status: 'idle',
  error: null,
  draft: '',
  messages: [],
  browser: { open: false, path: null, dirs: [] },
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openDrawer = (state) => ({ ...state, drawerOpen: true })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeDrawer = (state) => ({ ...state, drawerOpen: false })

/**
 * @param {ChatState} state
 * @param {Array<{ id: string, title: string, modified: number, cwd?: string }>} recents
 * @returns {ChatState}
 */
export const setRecents = (state, recents) => ({ ...state, recents })

/**
 * @param {ChatState} state
 * @param {string[]} workspaces
 * @param {string} defaultWorkspace
 * @returns {ChatState}
 */
export const setWorkspaces = (state, workspaces, defaultWorkspace) => ({
  ...state,
  workspaces,
  defaultWorkspace,
})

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
export const chooseWorkspace = (state, cwd) => ({
  ...state,
  cwd,
  browser: { open: false, path: null, dirs: [] },
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openWorkspaceBrowser = (state) => ({
  ...state,
  browser: { open: true, path: null, dirs: [] },
})

/**
 * @param {ChatState} state
 * @param {{ path: string, dirs: string[] }} listing
 * @returns {ChatState}
 */
export const setWorkspaceBrowser = (state, listing) => ({
  ...state,
  browser: { open: true, path: listing.path, dirs: listing.dirs },
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeWorkspaceBrowser = (state) => ({
  ...state,
  browser: { open: false, path: null, dirs: [] },
})

/**
 * @param {string} path browsed directory
 * @param {string} child name to create or enter
 * @returns {string} path with the child joined by a single slash
 */
export const joinWorkspacePath = (path, child) => `${path.replace(/\/+$/, '')}/${child}`

/**
 * Enter the chat view with a fresh session.
 * @param {ChatState} state
 * @param {string} sessionId
 * @returns {ChatState}
 */
export const newSession = (state, sessionId) => ({
  ...state,
  view: 'chat',
  drawerOpen: false,
  sessionId,
  messages: [],
  error: null,
})

/**
 * Enter the chat view resuming a session with its transcript.
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {Array<{role: string, text: string, thinking?: string}>} transcript
 * @returns {ChatState}
 */
export const resumeSession = (state, sessionId, transcript) => ({
  ...state,
  view: 'chat',
  drawerOpen: false,
  sessionId,
  messages: transcript.map((row) =>
    row.role === 'user'
      ? { role: 'user', text: row.text }
      : {
          role: 'assistant',
          text: row.text,
          thinking: /** @type {{ thinking?: string }} */ (row).thinking ?? '',
          tools: [],
          open: false,
        },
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
  messages: [
    ...state.messages,
    { role: 'user', text },
    { role: 'assistant', text: '', thinking: '', tools: [], open: false },
  ],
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
 * @param {string} delta
 * @returns {ChatState}
 */
export const appendThinking = (state, delta) => {
  const reply = streamingReply(state)
  if (reply === null) return state
  return {
    ...state,
    messages: [
      ...state.messages.slice(0, -1),
      { ...reply, thinking: (reply.thinking ?? '') + delta },
    ],
  }
}

/**
 * Open or close the newest assistant message's thinking block.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const toggleActivity = (state) => toggleActivityAt(state, state.messages.length - 1)

/**
 * Open or close one message's thinking block.
 *
 * @param {ChatState} state
 * @param {number} index
 * @returns {ChatState}
 */
export const toggleActivityAt = (state, index) => {
  const message = state.messages[index]
  if (message === undefined || message.role !== 'assistant') return state
  return {
    ...state,
    messages: state.messages.map((m, i) => (i === index ? { ...message, open: !message.open } : m)),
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
 * Leave the chat view for home.
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const backToHome = (state) => ({
  ...state,
  view: 'home',
  drawerOpen: false,
  sessionId: null,
  messages: [],
  status: 'idle',
  error: null,
})
