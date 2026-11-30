import { applyEvent, fromWire } from './conversation.js'

/**
 * The app state machine: conversation, streaming status, drawer, and the
 * composer's directory choice. Pure — no DOM, no network. Rendering reads
 * it; actions return a new state.
 *
 * @typedef {{ id: string, title: string, modified: number, cwd?: string }} Recent
 * @typedef {{
 *   view: 'home' | 'chat',
 *   drawerOpen: boolean,
 *   menuOpen: boolean,
 *   recents: Recent[],
 *   workspaces: string[],
 *   defaultWorkspace: string | null,
 *   home: string | null,
 *   cwd: string | null,
 *   sessionId: string | null,
 *   sessionCwd: string | null,
 *   status: 'idle' | 'streaming',
 *   error: string | null,
 *   turns: import('./conversation.js').Turn[],
 *   expanded: string[],
 *   picker: { open: boolean, path: string | null, dirs: string[] },
 * }} ChatState
 */

const closedPicker = () => ({ open: false, path: null, dirs: [] })

/**
 * The state before anything is loaded or chosen.
 * @returns {ChatState}
 */
export const initialState = () => ({
  view: 'home',
  drawerOpen: false,
  menuOpen: false,
  recents: [],
  workspaces: [],
  defaultWorkspace: null,
  home: null,
  cwd: null,
  sessionId: null,
  sessionCwd: null,
  status: 'idle',
  error: null,
  turns: [],
  expanded: [],
  picker: closedPicker(),
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openDrawer = (state) => ({ ...state, drawerOpen: true, menuOpen: false })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeDrawer = (state) => ({ ...state, drawerOpen: false })

/**
 * @param {ChatState} state
 * @param {Recent[]} recents
 * @returns {ChatState}
 */
export const setRecents = (state, recents) => ({ ...state, recents })

/**
 * @param {ChatState} state
 * @param {string[]} workspaces remembered directories, default first
 * @param {string} defaultWorkspace the scratch directory
 * @param {string} home the user's home directory
 * @returns {ChatState}
 */
export const setWorkspaces = (state, workspaces, defaultWorkspace, home) => ({
  ...state,
  workspaces,
  defaultWorkspace,
  home,
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const toggleMenu = (state) => ({ ...state, menuOpen: !state.menuOpen })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeMenu = (state) => ({ ...state, menuOpen: false })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openPicker = (state) => ({
  ...state,
  menuOpen: false,
  picker: { open: true, path: null, dirs: [] },
})

/**
 * @param {ChatState} state
 * @param {{ path: string, dirs: string[] }} listing
 * @returns {ChatState}
 */
export const setPicker = (state, listing) => ({
  ...state,
  picker: { open: true, path: listing.path, dirs: listing.dirs },
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closePicker = (state) => ({ ...state, picker: closedPicker() })

/**
 * Choose the directory the next new session runs in.
 *
 * @param {ChatState} state
 * @param {string} path
 * @returns {ChatState}
 */
export const pickDirectory = (state, path) => ({ ...state, cwd: path, picker: closedPicker() })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const clearDirectory = (state) => ({ ...state, cwd: null })

/**
 * @param {string} path browsed directory
 * @param {string} child name to create or enter
 * @returns {string} path with the child joined by a single slash
 */
export const joinWorkspacePath = (path, child) => `${path.replace(/\/+$/, '')}/${child}`

/**
 * @param {string} path absolute path
 * @param {string | null} home
 * @returns {string} the path with a leading home directory shown as ~
 */
export const tildePath = (path, home) => {
  if (home === null) return path
  if (path === home) return '~'
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/**
 * The directory chip the composer shows: the picked directory before a
 * session starts (removable), the session's directory once it runs
 * (fixed), nothing for the default scratch directory.
 *
 * @param {ChatState} state
 * @returns {{ label: string, removable: boolean } | null}
 */
export const composerDirectory = (state) => {
  const inSession = state.view === 'chat'
  const path = inSession ? state.sessionCwd : state.cwd
  if (path === null || path === state.defaultWorkspace) return null
  return { label: tildePath(path, state.home), removable: !inSession }
}

/**
 * Enter the chat view with a fresh session.
 *
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {string} cwd
 * @returns {ChatState}
 */
export const newSession = (state, sessionId, cwd) => ({
  ...state,
  view: 'chat',
  drawerOpen: false,
  menuOpen: false,
  sessionId,
  sessionCwd: cwd,
  turns: [],
  expanded: [],
  error: null,
})

/**
 * Enter the chat view on a stored session.
 *
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {string} cwd
 * @param {import('./conversation.js').WireMessage[]} transcript
 * @returns {ChatState}
 */
export const resumeSession = (state, sessionId, cwd, transcript) => ({
  ...newSession(state, sessionId, cwd),
  turns: fromWire(transcript),
})

/**
 * Open a streaming turn with the user's message.
 *
 * @param {ChatState} state
 * @param {string} text
 * @returns {ChatState}
 */
export const beginTurn = (state, text) => ({
  ...state,
  status: 'streaming',
  menuOpen: false,
  error: null,
  turns: [...state.turns, { role: 'user', text }],
})

/**
 * Fold one streamed wire event into the state. A `snapshot` replaces the
 * conversation with the stored transcript and adopts the run status, so a
 * reattached stream rebuilds the whole run; `settled` closes the turn.
 *
 * @param {ChatState} state
 * @param {import('./conversation.js').WireEvent} event
 * @returns {ChatState}
 */
export const applyWire = (state, event) => {
  if (event.type === 'settled') return { ...state, status: 'idle' }
  if (event.type === 'snapshot') {
    const messages = /** @type {import('./conversation.js').WireMessage[]} */ (event.messages)
    return {
      ...state,
      status: event.running === true ? 'streaming' : 'idle',
      turns: fromWire(Array.isArray(messages) ? messages : []),
    }
  }
  return { ...state, turns: applyEvent(state.turns, event) }
}

/**
 * Open or close one expandable row.
 *
 * @param {ChatState} state
 * @param {string} key
 * @returns {ChatState}
 */
export const toggleExpanded = (state, key) => ({
  ...state,
  expanded: state.expanded.includes(key)
    ? state.expanded.filter((each) => each !== key)
    : [...state.expanded, key],
})

/**
 * Surface a failure and close the turn, keeping the transcript.
 *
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
 * Start over on home with the default directory.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const backToHome = (state) => ({
  ...state,
  view: 'home',
  drawerOpen: false,
  menuOpen: false,
  cwd: null,
  sessionId: null,
  sessionCwd: null,
  turns: [],
  expanded: [],
  status: 'idle',
  error: null,
})

/**
 * The header's title and subtitle: an invitation on home; in a chat, its
 * title (the recents entry, else the first message) over its directory,
 * or "Conversation" for the default directory.
 *
 * @param {ChatState} state
 * @returns {{ title: string, subtitle: string }}
 */
export const headerText = (state) => {
  if (state.view === 'home') {
    return { title: 'New chat', subtitle: 'Ask pi to read, run or change anything.' }
  }
  const recent = state.recents.find((entry) => entry.id === state.sessionId)
  const first = state.turns.find((turn) => turn.role === 'user')
  const title = recent?.title || (first?.role === 'user' ? first.text : '') || 'New chat'
  const directory = composerDirectory(state)
  return { title, subtitle: directory === null ? 'Conversation' : directory.label }
}
