import { applyEvent, fromWire, segmentPhotos, segments, transcriptPrint } from './conversation.js'
import { MAX_DOCUMENTS } from './documents.js'
import { CHOICES, choiceOf, defaultChoice } from './model-plan.js'
import { MAX_PHOTOS } from './photo-size.js'
import { idleVoice } from './voice.js'

/**
 * The app state machine: conversation, streaming status, drawer, composer
 * attachments, the session's model, and the composer's directory choice.
 * Pure — no DOM, no network. Rendering reads it; actions return a new state.
 *
 * @typedef {{ id: string, title: string, modified: number, cwd?: string }} Recent
 * @typedef {{ provider: string, id: string, name: string, input: string[], thinkingLevels: string[] }} ModelInfo
 * @typedef {{ id: string, title: string, modified: number, cwd: string, snippet: string }} SearchHit
 * @typedef {import('../src/server.mjs').TrashedChat} TrashedChat
 * @typedef {import('../src/server.mjs').ChatUsage} ChatUsage
 * @typedef {{ kind: 'recent', id: string, title: string, confirming: boolean }
 *   | { kind: 'chats', ids: string[] }
 *   | { kind: 'trashed', id: string, title: string }} ContextMenu
 * @typedef {{
 *   view: 'home' | 'chat',
 *   drawerOpen: boolean,
 *   menuOpen: boolean,
 *   recents: Recent[],
 *   recentsLoaded: boolean,
 *   drawerRecents: number,
 *   workspaces: string[],
 *   defaultWorkspace: string | null,
 *   home: string | null,
 *   cwd: string | null,
 *   sessionId: string | null,
 *   sessionCwd: string | null,
 *   sessionTitle: string | null,
 *   opening: boolean,
 *   status: 'idle' | 'streaming',
 *   queued: string[],
 *   error: string | null,
 *   turns: import('./conversation.js').Turn[],
 *   expanded: string[],
 *   picker: { open: boolean, exploring: boolean, naming: boolean, path: string | null, start: string | null, dirs: string[] },
 *   attachments: import('./conversation.js').WireImage[],
 *   documents: ComposerDocument[],
 *   photoJobs: PhotoJob[],
 *   sendWaiting: boolean,
 *   model: ModelInfo | null,
 *   thinking: string | null,
 *   pick: import('./model-plan.js').Choice | null,
 *   out: import('./model-plan.js').OutOfQuota,
 *   modelSheet: { open: boolean, applying: number | null },
 *   contextMenu: ContextMenu | null,
 *   textPick: import('./textpick.js').Pick | null,
 *   search: {
 *     open: boolean,
 *     query: string,
 *     results: SearchHit[],
 *     answered: string | null,
 *     picked: string[] | null,
 *   },
 *   trash: { open: boolean, chats: TrashedChat[] | null, picked: string[] | null },
 *   usage: ChatUsage | null,
 *   usageOpen: boolean,
 *   preview: PhotoPreview | null,
 *   viewer: ArtifactView | null,
 *   composer: { focused: boolean, empty: boolean, shell: 'shared' | 'private' | null },
 *   voice: import('./voice.js').VoiceState,
 * }} ChatState
 * @typedef {{ photos: import('./conversation.js').WireImage[], index: number }} PhotoPreview
 * @typedef {{ id: string, title: string, language: string }} ArtifactView the artifact the viewer has open
 * @typedef {{ key: string, url: string }} PhotoJob a picked photo still being shrunk; `url` shows the original meanwhile
 * @typedef {{ key: string, name: string, kind: string, size: string }} PickedDocument
 * @typedef {PickedDocument & { status: 'uploading' | 'ready', progress: number, id: string | null }} ComposerDocument
 *   `key` names one pick for the length of its upload; `id` is the stored file's, once uploaded
 */

const closedPicker = () => ({
  open: false,
  exploring: false,
  naming: false,
  path: null,
  start: null,
  dirs: [],
})
const closedModelSheet = () => ({ open: false, applying: null })

/** How many chats the drawer lists before the first "Show more". */
const DRAWER_RECENTS = 15

/** How many more chats each "Show more" lists. */
const DRAWER_PAGE = 10

/**
 * The state before anything is loaded or chosen.
 * @returns {ChatState}
 */
export const initialState = () => ({
  view: 'home',
  drawerOpen: false,
  menuOpen: false,
  recents: [],
  recentsLoaded: false,
  drawerRecents: DRAWER_RECENTS,
  workspaces: [],
  defaultWorkspace: null,
  home: null,
  cwd: null,
  sessionId: null,
  sessionCwd: null,
  sessionTitle: null,
  opening: false,
  status: 'idle',
  queued: [],
  error: null,
  turns: [],
  expanded: [],
  picker: closedPicker(),
  attachments: [],
  documents: [],
  photoJobs: [],
  sendWaiting: false,
  model: null,
  thinking: null,
  pick: null,
  out: {},
  modelSheet: closedModelSheet(),
  contextMenu: null,
  textPick: null,
  search: { open: false, query: '', results: [], answered: null, picked: null },
  trash: { open: false, chats: null, picked: null },
  usage: null,
  usageOpen: false,
  preview: null,
  viewer: null,
  composer: { focused: false, empty: true, shell: null },
  voice: idleVoice(),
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
export const setRecents = (state, recents) => ({ ...state, recents, recentsLoaded: true })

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
 * Open the directory sheet on its recent folders; with none saved it opens
 * straight into exploring.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openPicker = (state) => ({
  ...state,
  menuOpen: false,
  picker: { ...closedPicker(), open: true, exploring: recentFolders(state).length === 0 },
})

/**
 * Grow the directory sheet from its recent folders into the folder browser.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const explorePicker = (state) => ({
  ...state,
  picker: { ...closedPicker(), open: true, exploring: true },
})

/**
 * Show a browsed folder. The first listing sets where exploring started;
 * going up past it moves that start up with it, so Back always retraces
 * down to the highest folder visited before it returns to the recents.
 *
 * @param {ChatState} state
 * @param {{ path: string, dirs: string[] }} listing
 * @returns {ChatState}
 */
export const setPicker = (state, listing) => {
  const { start } = state.picker
  const above = start === null || start === listing.path || isInside(start, listing.path)
  return {
    ...state,
    picker: {
      open: true,
      exploring: true,
      naming: false,
      path: listing.path,
      start: above ? listing.path : start,
      dirs: listing.dirs,
    },
  }
}

/**
 * Open or close the new-folder field in the folder browser. While it is
 * open the folder list folds away, so the field sits right above the
 * keyboard.
 *
 * @param {ChatState} state
 * @param {boolean} naming
 * @returns {ChatState}
 */
export const setNaming = (state, naming) => ({
  ...state,
  picker: {
    ...state.picker,
    naming: naming && state.picker.exploring && state.picker.path !== null,
  },
})

/**
 * Whether `path` sits somewhere below `folder`.
 *
 * @param {string} path
 * @param {string} folder
 * @returns {boolean}
 */
const isInside = (path, folder) =>
  path.startsWith(folder === '/' ? '/' : `${folder}/`) && path !== folder

/**
 * The folder one level up from `path`, null at the root.
 *
 * @param {string} path
 * @returns {string | null}
 */
export const parentPath = (path) => {
  const clean = path.replace(/\/+$/, '')
  if (clean === '') return null
  const cut = clean.lastIndexOf('/')
  return cut <= 0 ? '/' : clean.slice(0, cut)
}

/**
 * Where Back takes the folder browser when the directory sheet is the
 * topmost overlay: one folder up while below where exploring started;
 * null when Back should leave the browser instead.
 *
 * @param {ChatState} state
 * @returns {string | null}
 */
export const pickerBackPath = (state) => {
  const { open, exploring, naming, path, start } = state.picker
  if (!open || !exploring || naming || path === null || start === null || !isInside(path, start)) {
    return null
  }
  if (
    state.viewer !== null ||
    state.preview !== null ||
    state.textPick !== null ||
    state.contextMenu !== null ||
    state.search.open ||
    state.trash.open ||
    state.usageOpen ||
    state.modelSheet.open
  ) {
    return null
  }
  return parentPath(path)
}

/**
 * Saved folders the directory sheet offers first, newest first, without
 * the default scratch folder.
 *
 * @param {ChatState} state
 * @returns {string[]}
 */
export const recentFolders = (state) =>
  state.workspaces.filter((path) => path !== state.defaultWorkspace)

/**
 * A folder as the directory sheet names it: its own name, and the folder it
 * sits in (home as `~`); home itself is `~` and the root `/`, with nothing
 * beside them.
 *
 * @param {string} path
 * @param {string | null} home
 * @returns {{ name: string, where: string }}
 */
export const folderLabel = (path, home) => {
  const clean = path.replace(/\/+$/, '') || '/'
  const homeClean = home === null ? null : home.replace(/\/+$/, '')
  if (clean === homeClean) return { name: '~', where: '' }
  if (clean === '/') return { name: '/', where: '' }
  const parent = parentPath(clean) ?? '/'
  return { name: clean.slice(clean.lastIndexOf('/') + 1), where: tildePath(parent, homeClean) }
}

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
 * The directory the header shows under the title: the open chat's
 * folder, or the folder a new chat will use once it is picked; null for
 * the default scratch directory.
 *
 * @param {ChatState} state
 * @returns {string | null}
 */
export const chatDirectory = (state) => {
  const path = state.view === 'chat' ? state.sessionCwd : state.cwd
  if (path === null || path === state.defaultWorkspace) return null
  return tildePath(path, state.home)
}

/**
 * The drawer's share of the recents: as many as "Show more" has opened up,
 * and whether more exist.
 *
 * @param {ChatState} state
 * @returns {{ shown: Recent[], more: boolean }}
 */
export const visibleRecents = (state) => ({
  shown: state.recents.slice(0, state.drawerRecents),
  more: state.recents.length > state.drawerRecents,
})

/**
 * "Show more" in the drawer: list the next page of chats.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const showMoreRecents = (state) => ({
  ...state,
  drawerRecents: state.drawerRecents + DRAWER_PAGE,
})

/**
 * How many recents to fetch: a page beyond what the drawer shows, so
 * `visibleRecents` knows whether more exist, and never fewer than the
 * search sheet's empty-query list wants.
 *
 * @param {ChatState} state
 * @returns {number}
 */
export const recentsToLoad = (state) => Math.max(40, state.drawerRecents + DRAWER_PAGE)

/**
 * @param {ChatState} state
 * @param {boolean} focused whether the composer's text field has focus
 * @returns {ChatState}
 */
export const setComposerFocus = (state, focused) => ({
  ...state,
  composer: { ...state.composer, focused },
})

/**
 * Take the composer's draft: whether it is empty, and whether it is a
 * shell command — `!` shares its output with pi, `!!` keeps it private.
 *
 * @param {ChatState} state
 * @param {string} text the composer's current draft
 * @returns {ChatState}
 */
export const setDraft = (state, text) => {
  const trimmed = text.trimStart()
  /** @type {ChatState['composer']['shell']} */
  const shell = trimmed.startsWith('!!') ? 'private' : trimmed.startsWith('!') ? 'shared' : null
  return { ...state, composer: { ...state.composer, empty: text.trim() === '', shell } }
}

/**
 * A command of yours is running: the chat streams until it settles; the
 * command's own row arrives with its first event.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const beginShell = (state) => ({
  ...state,
  status: 'streaming',
  menuOpen: false,
  error: null,
})

/**
 * How the composer lays out: one compact row at rest, two rows (text over
 * the + / model / send bar) while the user is engaged — focused, or
 * holding a draft or photos. Dictation never changes it: the waveform
 * takes the row the composer already has.
 *
 * @param {ChatState} state
 * @returns {'compact' | 'expanded'}
 */
export const composerMode = (state) =>
  !state.composer.focused &&
  state.composer.empty &&
  state.attachments.length === 0 &&
  state.photoJobs.length === 0 &&
  state.documents.length === 0
    ? 'compact'
    : 'expanded'

/**
 * Attach a photo to the composer draft; at most MAX_PHOTOS.
 *
 * @param {ChatState} state
 * @param {import('./conversation.js').WireImage} image
 * @returns {ChatState}
 */
export const addAttachment = (state, image) =>
  state.attachments.length + state.photoJobs.length >= MAX_PHOTOS
    ? state
    : { ...state, attachments: [...state.attachments, image] }

/**
 * Drop one photo from the composer draft.
 *
 * @param {ChatState} state
 * @param {import('./conversation.js').WireImage} image
 * @returns {ChatState}
 */
export const removeAttachment = (state, image) => ({
  ...state,
  attachments: state.attachments.filter((each) => each !== image),
})

/**
 * Show a picked photo in the composer at once while it is shrunk in the
 * background; processing photos count toward MAX_PHOTOS.
 *
 * @param {ChatState} state
 * @param {PhotoJob} job
 * @returns {ChatState}
 */
export const startPhoto = (state, job) =>
  state.attachments.length + state.photoJobs.length >= MAX_PHOTOS
    ? state
    : { ...state, photoJobs: [...state.photoJobs, job] }

/**
 * A photo finished processing: it becomes an attachment, unless it was
 * removed meanwhile or could not be read (`image` null). Photos finish in
 * the order picked, so attachments keep that order.
 *
 * @param {ChatState} state
 * @param {string} key
 * @param {import('./conversation.js').WireImage | null} image
 * @returns {ChatState}
 */
export const finishPhoto = (state, key, image) => {
  if (!state.photoJobs.some((job) => job.key === key)) return state
  const rest = cancelPhoto(state, key)
  return image === null ? rest : { ...rest, attachments: [...rest.attachments, image] }
}

/**
 * Remove a photo that is still processing.
 *
 * @param {ChatState} state
 * @param {string} key
 * @returns {ChatState}
 */
export const cancelPhoto = (state, key) => ({
  ...state,
  photoJobs: state.photoJobs.filter((job) => job.key !== key),
})

/**
 * @param {ChatState} state
 * @returns {boolean} whether any picked photo is still processing
 */
export const photosPending = (state) => state.photoJobs.length > 0

/**
 * Mark whether a tapped send is waiting for photos and uploads to finish.
 *
 * @param {ChatState} state
 * @param {boolean} waiting
 * @returns {ChatState}
 */
export const waitForWork = (state, waiting) => ({ ...state, sendWaiting: waiting })

/**
 * Attach a picked document to the composer while it uploads; at most
 * MAX_DOCUMENTS.
 *
 * @param {ChatState} state
 * @param {PickedDocument} picked
 * @returns {ChatState}
 */
export const addDocument = (state, picked) =>
  state.documents.length >= MAX_DOCUMENTS
    ? state
    : {
        ...state,
        documents: [...state.documents, { ...picked, status: 'uploading', progress: 0, id: null }],
      }

/**
 * @param {ChatState} state
 * @param {string} key
 * @param {(document: ComposerDocument) => ComposerDocument} change
 * @returns {ChatState}
 */
const changeDocument = (state, key, change) => ({
  ...state,
  documents: state.documents.map((each) => (each.key === key ? change(each) : each)),
})

/**
 * How much of a document has uploaded, from 0 to 1.
 *
 * @param {ChatState} state
 * @param {string} key
 * @param {number} fraction
 * @returns {ChatState}
 */
export const documentProgress = (state, key, fraction) =>
  changeDocument(state, key, (each) => ({ ...each, progress: fraction }))

/**
 * A document finished uploading and is stored under `id`.
 *
 * @param {ChatState} state
 * @param {string} key
 * @param {string} id
 * @returns {ChatState}
 */
export const documentUploaded = (state, key, id) =>
  changeDocument(state, key, (each) => ({ ...each, status: 'ready', progress: 1, id }))

/**
 * Remove a document from the composer, whether removed by the user or
 * failed to upload.
 *
 * @param {ChatState} state
 * @param {string} key
 * @returns {ChatState}
 */
export const dropDocument = (state, key) => ({
  ...state,
  documents: state.documents.filter((each) => each.key !== key),
})

/**
 * @param {ChatState} state
 * @returns {boolean} whether any attached document is still uploading
 */
export const uploadsPending = (state) => state.documents.some((each) => each.status === 'uploading')

/**
 * The uploaded documents as the server takes them with a prompt.
 *
 * @param {ChatState} state
 * @returns {Array<{ id: string, name: string }>}
 */
export const sendableDocuments = (state) =>
  state.documents.flatMap((each) => (each.id === null ? [] : [{ id: each.id, name: each.name }]))

/**
 * Whether attached photos cannot be sent because the session's model has
 * no image input; with no model known, nothing is blocked.
 *
 * @param {ChatState} state
 * @returns {boolean}
 */
export const photosBlocked = (state) => {
  const model = state.model
  return model !== null && state.attachments.length > 0 && !model.input.includes('image')
}

/**
 * Enter the chat view with a fresh session.
 *
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {string} cwd
 * @param {ModelInfo} [model] the model the server reports for the session
 * @returns {ChatState}
 */
export const newSession = (state, sessionId, cwd, model) => ({
  ...state,
  view: 'chat',
  drawerOpen: false,
  menuOpen: false,
  sessionId,
  sessionCwd: cwd,
  sessionTitle: null,
  opening: false,
  queued: [],
  usage: sessionId === state.sessionId ? state.usage : null,
  usageOpen: false,
  preview: null,
  viewer: null,
  textPick: null,
  turns: [],
  expanded: [],
  error: null,
  model: model ?? null,
  thinking: null,
})

/**
 * Enter the chat view on a stored session. With no transcript yet the chat
 * is `opening`: it shows that it is loading until its first snapshot
 * (Pi RC: the transcript comes over the network, not from loopback).
 *
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {string} cwd
 * @param {import('./conversation.js').WireMessage[]} transcript
 * @returns {ChatState}
 */
export const resumeSession = (state, sessionId, cwd, transcript) => ({
  ...newSession(state, sessionId, cwd),
  opening: transcript.length === 0,
  turns: fromWire(transcript),
})

/**
 * Show the first message of a chat at once, streaming, while the laptop
 * makes the chat (Pi RC: making it is a network round trip); the
 * composer's photos move onto the message as in {@link beginTurn}.
 *
 * @param {ChatState} state home, with the folder picked
 * @param {string} cwd the folder the chat starts in
 * @param {string} text
 * @returns {ChatState}
 */
export const startChat = (state, cwd, text) =>
  beginTurn(
    { ...newSession(state, null, cwd, state.model ?? undefined), thinking: state.thinking },
    text,
  )

/**
 * Adopt the chat the laptop made for the message {@link startChat} shows,
 * keeping the message and its run on screen. A page that left the new
 * chat meanwhile is left as it is.
 *
 * @param {ChatState} state
 * @param {string} sessionId
 * @param {string} cwd
 * @param {ModelInfo | null} model the model the chat runs on, if known
 * @param {string | null} thinking its effort, if known
 * @returns {ChatState}
 */
export const adoptChat = (state, sessionId, cwd, model, thinking) =>
  state.view !== 'chat' || state.sessionId !== null || state.sessionCwd !== cwd
    ? state
    : {
        ...state,
        sessionId,
        model: model ?? state.model,
        thinking: thinking ?? state.thinking,
      }

/**
 * Open a streaming turn with the user's message, moving any composer
 * photos onto it and clearing the draft.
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
  turns: [...state.turns, turnWithPhotos(text, state.attachments, state.documents)],
  attachments: [],
  documents: [],
})

/**
 * Hand the composer's message to the running reply: the draft's photos go
 * with it and the reply keeps streaming; the message shows in the
 * transcript once the agent picks it up.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const queueTurn = (state) => ({
  ...state,
  menuOpen: false,
  error: null,
  attachments: [],
  documents: [],
})

/**
 * What the send button does: Stop only while a reply streams and the
 * composer is empty; otherwise it sends, which mid-reply queues the
 * message for the agent's next step. While the mic records it never
 * stops: the mic is the one Stop then, and send still sends the dictation.
 *
 * @param {ChatState} state
 * @returns {'send' | 'stop'}
 */
export const sendButtonMode = (state) =>
  state.status === 'streaming' &&
  state.voice.phase !== 'recording' &&
  state.composer.empty &&
  state.attachments.length === 0 &&
  state.photoJobs.length === 0 &&
  state.documents.length === 0
    ? 'stop'
    : 'send'

/**
 * The composer text after a stop hands back the messages still queued:
 * the draft, then each message, blank-line separated.
 *
 * @param {string} draft
 * @param {string[]} restored
 * @returns {string}
 */
export const restoredDraft = (draft, restored) =>
  [draft, ...restored].filter((part) => part.trim() !== '').join('\n\n')

/**
 * A user turn for text, carrying photos and document cards only when
 * there are any.
 *
 * @param {string} text
 * @param {import('./conversation.js').WireImage[]} photos
 * @param {ComposerDocument[]} documents
 * @returns {import('./conversation.js').UserTurn}
 */
const turnWithPhotos = (text, photos, documents) => {
  /** @type {import('./conversation.js').UserTurn} */
  const turn = { role: 'user', text }
  if (photos.length > 0) turn.images = photos
  if (documents.length > 0) {
    turn.documents = documents.map(({ name, kind, size }) => ({ name, kind, size }))
  }
  return turn
}

/**
 * Fold one streamed wire event into the state. A `snapshot` replaces the
 * conversation with the stored transcript and adopts the run status, so a
 * reattached stream rebuilds the whole run; `settled` closes the turn;
 * `title` (and a snapshot's title) names the open chat.
 *
 * @param {ChatState} state
 * @param {import('./conversation.js').WireEvent} event
 * @returns {ChatState}
 */
export const applyWire = (state, event) => {
  if (event.type === 'settled') return { ...state, status: 'idle', queued: [] }
  if (event.type === 'queue' && Array.isArray(event.messages)) {
    return { ...state, queued: event.messages.map(String) }
  }
  // A run the page did not start (one begun on the laptop, watched here)
  // still reads as live from its first assistant message, so its activity
  // row shows the live label and dots instead of a settled summary
  // (owner decision 2026-12-19); PiChat's page only ever watched runs it
  // had started itself.
  if (event.type === 'message_start' && state.status !== 'streaming') {
    return { ...state, status: 'streaming', turns: applyEvent(state.turns, event) }
  }
  if (event.type === 'title' && typeof event.title === 'string') {
    return named(state, event.title)
  }
  if (event.type === 'thinking' && typeof event.level === 'string') {
    return { ...state, thinking: event.level }
  }
  if (event.type === 'model') {
    return { ...state, model: modelFrom(event.model) ?? state.model }
  }
  if (event.type === 'snapshot') {
    const messages = /** @type {import('./conversation.js').WireMessage[]} */ (event.messages)
    return {
      ...state,
      opening: false,
      status: event.running === true ? 'streaming' : 'idle',
      queued: [],
      turns: fromWire(Array.isArray(messages) ? messages : []),
      model: modelFrom(event.model) ?? state.model,
      sessionTitle: typeof event.title === 'string' ? event.title : state.sessionTitle,
      thinking: typeof event.thinking === 'string' ? event.thinking : state.thinking,
    }
  }
  return { ...state, turns: applyEvent(state.turns, event) }
}

/**
 * Adopt the name the server gave the open chat, in the header and in its
 * recents entry.
 *
 * @param {ChatState} state
 * @param {string} title
 * @returns {ChatState}
 */
const named = (state, title) => ({
  ...state,
  sessionTitle: title,
  recents: state.recents.map((recent) =>
    recent.id === state.sessionId ? { ...recent, title } : recent,
  ),
})

/**
 * The wire model info of an event payload, or null when absent or null.
 *
 * @param {unknown} value
 * @returns {ModelInfo | null}
 */
const modelFrom = (value) => {
  if (value === null || typeof value !== 'object') return null
  const model =
    /** @type {{ provider?: unknown, id?: unknown, name?: unknown, input?: unknown, thinkingLevels?: unknown }} */ (
      value
    )
  if (typeof model.id !== 'string' || model.id === '') return null
  return {
    provider: typeof model.provider === 'string' ? model.provider : '',
    id: model.id,
    name: typeof model.name === 'string' ? model.name : model.id,
    input: Array.isArray(model.input) ? model.input.map((each) => String(each)) : [],
    thinkingLevels: Array.isArray(model.thinkingLevels)
      ? model.thinkingLevels.map((each) => String(each))
      : [],
  }
}

/**
 * Open the model sheet, empty until the list arrives.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openModels = (state) => ({
  ...state,
  menuOpen: false,
  modelSheet: { open: true, applying: null },
})

/**
 * Mark the tapped choice as being applied while the chat adopts it (Pi RC:
 * the laptop answers over the network); adopting or closing clears it.
 *
 * @param {ChatState} state
 * @param {number} index the choice's place in the sheet
 * @returns {ChatState}
 */
export const applyingChoice = (state, index) => ({
  ...state,
  modelSheet: { ...state.modelSheet, applying: index },
})

/**
 * Adopt a chosen model and close the sheet.
 *
 * @param {ChatState} state
 * @param {ModelInfo} model
 * @returns {ChatState}
 */
export const chooseModel = (state, model) => ({
  ...state,
  model,
  modelSheet: closedModelSheet(),
})

/**
 * Adopt the thinking level the session confirmed, keeping the sheet open.
 *
 * @param {ChatState} state
 * @param {string} level the level pi applied (already clamped)
 * @returns {ChatState}
 */
export const chooseThinking = (state, level) => ({ ...state, thinking: level })

/**
 * Pick the choice a new chat starts on, before it exists, and close the
 * sheet.
 *
 * @param {ChatState} state
 * @param {import('./model-plan.js').Choice} choice
 * @returns {ChatState}
 */
export const pickChoice = (state, choice) => ({
  ...state,
  pick: choice,
  modelSheet: closedModelSheet(),
})

/**
 * Adopt which plans the server last found out of quota, and until when.
 *
 * @param {ChatState} state
 * @param {import('./model-plan.js').OutOfQuota} out
 * @returns {ChatState}
 */
export const setOut = (state, out) => ({ ...state, out })

/**
 * The mode whose ranking applies: the open chat's folder, else the folder
 * picked on home, else the default one (conversations).
 *
 * @param {ChatState} state
 * @returns {import('./model-plan.js').ChatMode}
 */
export const choiceMode = (state) => {
  const cwd = state.sessionCwd ?? state.cwd ?? state.defaultWorkspace
  const bare = (/** @type {string | null} */ path) => (path ?? '').replace(/\/+$/, '')
  return cwd === null || bare(cwd) === bare(state.defaultWorkspace) ? 'conversation' : 'project'
}

/**
 * The ranked choice in force: in a chat, the one its model and effort
 * match (null when they match none); on home, the one picked, else the
 * mode's first. The first stays so while the plan is out of quota, since
 * every choice draws on that one quota.
 *
 * @param {ChatState} state
 * @returns {import('./model-plan.js').Choice | null}
 */
export const currentChoice = (state) => {
  const mode = choiceMode(state)
  if (state.sessionId !== null) return choiceOf(mode, state.model, state.thinking ?? '')
  return state.pick ?? defaultChoice(mode)
}

/**
 * The model chip's words: the choice in force, else the chat's model name
 * and effort.
 *
 * @param {ChatState} state
 * @returns {string}
 */
export const chipLabel = (state) => {
  const choice = currentChoice(state)
  if (choice !== null) return choice.label
  if (state.model === null) return ''
  const level = state.thinking ?? ''
  return level === ''
    ? state.model.name
    : `${state.model.name} · ${level.charAt(0).toUpperCase()}${level.slice(1)}`
}

/** The choices of the mode whose ranking applies, its best first. */
export const choicesFor = (/** @type {ChatState} */ state) => CHOICES[choiceMode(state)]

/**
 * Close the model sheet without choosing.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeModels = (state) => ({
  ...state,
  modelSheet: { ...state.modelSheet, open: false, applying: null },
})

/**
 * Open the long-press menu of a recent chat in the drawer.
 *
 * @param {ChatState} state
 * @param {Recent} recent
 * @returns {ChatState}
 */
export const openRecentMenu = (state, recent) => ({
  ...state,
  contextMenu: { kind: 'recent', id: recent.id, title: recent.title, confirming: false },
})

/**
 * A chat that can be long-pressed: a drawer recent or, failing that, a
 * search result.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {Recent | undefined}
 */
export const findChat = (state, id) =>
  state.recents.find((recent) => recent.id === id) ??
  state.search.results.find((hit) => hit.id === id)

/**
 * The chat whose long-press menu is open, shown pressed until the menu
 * closes; null when no chat's menu is open.
 *
 * @param {ChatState} state
 * @returns {string | null}
 */
export const heldChat = (state) =>
  state.contextMenu?.kind === 'recent' ? state.contextMenu.id : null

/**
 * Ask for confirmation before deleting the recent the menu is open on.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const confirmDelete = (state) =>
  state.contextMenu?.kind === 'recent'
    ? { ...state, contextMenu: { ...state.contextMenu, confirming: true } }
    : state

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeContextMenu = (state) => ({ ...state, contextMenu: null })

/**
 * Start picking text in the chat on the word under the finger, closing any
 * menu.
 *
 * @param {ChatState} state
 * @param {import('./textpick.js').Pick} pick
 * @returns {ChatState}
 */
export const startTextPick = (state, pick) => ({
  ...state,
  menuOpen: false,
  contextMenu: null,
  textPick: pick,
})

/**
 * @param {ChatState} state
 * @param {import('./textpick.js').Pick} pick
 * @returns {ChatState} unchanged when nothing is being picked
 */
export const setTextPick = (state, pick) =>
  state.textPick === null ? state : { ...state, textPick: pick }

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const endTextPick = (state) => ({ ...state, textPick: null })

/**
 * Drop a deleted session from recents and search results and close the
 * menu; when it was the open session, return home.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {ChatState}
 */
export const forgetSession = (state, id) => {
  const next = {
    ...state,
    contextMenu: null,
    recents: state.recents.filter((recent) => recent.id !== id),
    search: { ...state.search, results: state.search.results.filter((hit) => hit.id !== id) },
  }
  return state.sessionId === id ? backToHome(next) : next
}

/**
 * Drop several deleted sessions, as `forgetSession` does for each, and stop
 * picking.
 *
 * @param {ChatState} state
 * @param {string[]} ids
 * @returns {ChatState}
 */
export const forgetSessions = (state, ids) => {
  const next = ids.reduce(forgetSession, state)
  return { ...next, contextMenu: null, search: { ...next.search, picked: null } }
}

/**
 * Start picking chats in search, from the menu of one, which starts picked.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {ChatState}
 */
export const pickChat = (state, id) => ({
  ...state,
  contextMenu: null,
  search: { ...state.search, picked: [id] },
})

/**
 * Pick or unpick a chat; unpicking the last one stops picking.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {ChatState}
 */
export const togglePicked = (state, id) => {
  const picked = state.search.picked ?? []
  const next = picked.includes(id) ? picked.filter((each) => each !== id) : [...picked, id]
  return { ...state, search: { ...state.search, picked: next.length === 0 ? null : next } }
}

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const endPicking = (state) => ({ ...state, search: { ...state.search, picked: null } })

/**
 * Ask before deleting the picked chats; nothing picked, nothing asked.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const confirmDeletePicked = (state) =>
  state.search.picked === null
    ? state
    : { ...state, contextMenu: { kind: 'chats', ids: state.search.picked } }

/**
 * Open the chat search page, empty, in place of the drawer or the trash page.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openSearch = (state) => ({
  ...state,
  drawerOpen: false,
  menuOpen: false,
  trash: { ...state.trash, open: false, picked: null },
  search: { open: true, query: '', results: [], answered: null, picked: null },
})

/**
 * Take a new query. Results of the previous query stay until the new ones
 * arrive, so typing never flickers; an empty query clears them.
 *
 * @param {ChatState} state
 * @param {string} query
 * @returns {ChatState}
 */
export const setSearchQuery = (state, query) => ({
  ...state,
  search: { ...state.search, query, results: query.trim() === '' ? [] : state.search.results },
})

/**
 * Adopt search results, but only those answering the current query; a
 * slower response to an older query is dropped. `answered` records the
 * query the shown results belong to.
 *
 * @param {ChatState} state
 * @param {string} query the query the results answer
 * @param {SearchHit[]} results
 * @returns {ChatState}
 */
export const setSearchResults = (state, query, results) =>
  query === state.search.query
    ? { ...state, search: { ...state.search, results, answered: query } }
    : state

/**
 * Close the search sheet; its contents stay for the closing animation.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeSearch = (state) => ({ ...state, search: { ...state.search, open: false } })

/**
 * Open the trash page in place of the drawer or the search page. The last list it showed
 * stays until a fresh one arrives (`null` before the first load).
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openTrash = (state) => ({
  ...state,
  drawerOpen: false,
  menuOpen: false,
  search: { ...state.search, open: false },
  trash: { ...state.trash, open: true, picked: null },
})

/**
 * @param {ChatState} state
 * @param {TrashedChat[]} chats deleted chats, most recently deleted first
 * @returns {ChatState}
 */
export const setTrash = (state, chats) => ({ ...state, trash: { ...state.trash, chats } })

/**
 * Close the trash sheet; its list stays for the closing animation.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeTrash = (state) => ({ ...state, trash: { ...state.trash, open: false } })

/**
 * @param {ChatState} state
 * @returns {'chat' | 'sessions' | 'trash'} the bottom tab on its pill: the
 *   page that is open (sessions is the search page), else the chat
 */
export const activeTab = (state) => {
  if (state.trash.open) return 'trash'
  if (state.search.open) return 'sessions'
  return 'chat'
}

/**
 * Whether a sideways swipe must not switch tabs: anything open over the
 * tab pages (photo preview, text being picked, a menu or sheet, the
 * drawer, the + menu or picker) or picking chats in a list owns the touch.
 *
 * @param {ChatState} state
 * @returns {boolean}
 */
export const tabSwipeBlocked = (state) =>
  state.viewer !== null ||
  state.preview !== null ||
  state.textPick !== null ||
  state.contextMenu !== null ||
  state.drawerOpen ||
  state.usageOpen ||
  state.modelSheet.open ||
  state.picker.open ||
  state.menuOpen ||
  state.search.picked !== null ||
  state.trash.picked !== null

/**
 * The chat tab: back to the chat from search or the trash.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const toChatTab = (state) => closeTrash(closeSearch(state))

/**
 * @param {ChatState} state
 * @returns {boolean} whether the bottom tabs show: not while the keyboard
 *   is up for the chat box, nor while text is being picked
 */
export const showsTabs = (state) => !state.composer.focused && state.textPick === null

/**
 * Open the restore menu of a deleted chat; unchanged when it is not listed.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {ChatState}
 */
export const openTrashedMenu = (state, id) => {
  const chat = state.trash.chats?.find((each) => each.id === id)
  return chat === undefined
    ? state
    : { ...state, contextMenu: { kind: 'trashed', id, title: chat.title } }
}

/**
 * Drop restored chats from the trash list, close the menu, stop picking.
 *
 * @param {ChatState} state
 * @param {string[]} ids
 * @returns {ChatState}
 */
export const forgetTrashed = (state, ids) => ({
  ...state,
  contextMenu: null,
  trash: {
    ...state.trash,
    picked: null,
    chats: state.trash.chats?.filter((chat) => !ids.includes(chat.id)) ?? null,
  },
})

/**
 * Start picking deleted chats, from the menu of one, which starts picked.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {ChatState}
 */
export const pickTrashed = (state, id) => ({
  ...state,
  contextMenu: null,
  trash: { ...state.trash, picked: [id] },
})

/**
 * Pick or unpick a deleted chat; unpicking the last one stops picking.
 *
 * @param {ChatState} state
 * @param {string} id
 * @returns {ChatState}
 */
export const toggleTrashedPick = (state, id) => {
  const picked = state.trash.picked ?? []
  const next = picked.includes(id) ? picked.filter((each) => each !== id) : [...picked, id]
  return { ...state, trash: { ...state.trash, picked: next.length === 0 ? null : next } }
}

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const endTrashPicking = (state) => ({ ...state, trash: { ...state.trash, picked: null } })

/**
 * Adopt a chat's usage, unless another chat opened while it was fetched.
 *
 * @param {ChatState} state
 * @param {string} sessionId the chat the usage belongs to
 * @param {ChatUsage} usage
 * @returns {ChatState}
 */
export const setUsage = (state, sessionId, usage) =>
  sessionId === state.sessionId ? { ...state, usage } : state

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openUsage = (state) => ({ ...state, usageOpen: true, menuOpen: false })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeUsage = (state) => ({ ...state, usageOpen: false })

/**
 * Show a set of photos full screen, starting at one of them.
 *
 * @param {ChatState} state
 * @param {import('./conversation.js').WireImage[]} photos
 * @param {number} index
 * @returns {ChatState}
 */
export const openPreview = (state, photos, index) => ({ ...state, preview: { photos, index } })

/**
 * Page the preview to another photo of its set; the same state when the
 * preview is closed or the index is outside the set.
 *
 * @param {ChatState} state
 * @param {number} index
 * @returns {ChatState}
 */
export const showPreviewPhoto = (state, index) =>
  state.preview === null || index < 0 || index >= state.preview.photos.length
    ? state
    : { ...state, preview: { ...state.preview, index } }

/**
 * Preview the photos of a transcript row (a sent message's, or those its
 * tools handed back), starting at the one tapped; the same state when that
 * row has no such photo.
 *
 * @param {ChatState} state
 * @param {number} index the row's position in `segments(state.turns)`
 * @param {number} photo the photo's index within the message
 * @returns {ChatState}
 */
export const openMessagePhoto = (state, index, photo) => {
  const segment = segments(state.turns)[index]
  const photos = segment === undefined ? [] : segmentPhotos(segment)
  return photo >= 0 && photo < photos.length ? openPreview(state, photos, photo) : state
}

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closePreview = (state) => ({ ...state, preview: null })

/**
 * Open the viewer on an artifact the model made; it sits over everything.
 *
 * @param {ChatState} state
 * @param {ArtifactView} artifact
 * @returns {ChatState}
 */
export const openArtifact = (state, artifact) => ({ ...state, viewer: artifact })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeViewer = (state) => ({ ...state, viewer: null })

/**
 * Close the topmost open overlay, as Android's Back does: photo preview, text being picked,
 * context menu, picking in search, search, picking in the trash, trash, usage, model sheet, directory picker, + menu,
 * then the drawer. The directory picker first closes its new-folder field, then leaves its folder
 * browser for the recent folders, when
 * it has any (going up through folders happens before this, via `pickerBackPath`).
 * Returns the same state object when nothing is open.
 *
/**
 * Merge what the server said about whisper into the voice state.
 *
 * @param {ChatState} state
 * @param {Partial<import('./voice.js').VoiceState>} patch
 * @returns {ChatState}
 */
export const setVoice = (state, patch) => ({ ...state, voice: { ...state.voice, ...patch } })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const openVoiceSheet = (state) => setVoice(state, { open: true })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const closeVoiceSheet = (state) => setVoice(state, { open: false })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const beginRecording = (state) => setVoice(state, { phase: 'recording', error: null })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const beginTranscribing = (state) => setVoice(state, { phase: 'transcribing' })

/**
 * Back to idle; a non-null error stays on screen until the next tap.
 *
 * @param {ChatState} state
 * @param {string | null} error
 * @returns {ChatState}
 */
export const finishVoice = (state, error) => setVoice(state, { phase: 'idle', error })

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const dismissTop = (state) => {
  if (state.viewer !== null) return closeViewer(state)
  if (state.preview !== null) return closePreview(state)
  if (state.textPick !== null) return endTextPick(state)
  if (state.contextMenu !== null) return closeContextMenu(state)
  if (state.search.picked !== null) return endPicking(state)
  if (state.search.open) return closeSearch(state)
  if (state.trash.picked !== null) return endTrashPicking(state)
  if (state.trash.open) return closeTrash(state)
  if (state.usageOpen) return closeUsage(state)
  if (state.modelSheet.open) return closeModels(state)
  if (state.voice.open) return closeVoiceSheet(state)
  if (state.picker.open && state.picker.naming) return setNaming(state, false)
  if (state.picker.open && state.picker.exploring && recentFolders(state).length > 0) {
    return { ...state, picker: { ...closedPicker(), open: true } }
  }
  if (state.picker.open) return closePicker(state)
  if (state.menuOpen) return closeMenu(state)
  if (state.drawerOpen) return closeDrawer(state)
  return state
}

/**
 * Whether any overlay sits above the drawer in the stack: the photo preview, text being picked,
 * context menu, picking in search, search, picking in the trash, trash, usage, model sheet,
 * directory picker or the + menu. The drawer swipe defers to all of them.
 *
 * @param {ChatState} state
 * @returns {boolean}
 */
export const overlayAboveDrawer = (state) =>
  state.viewer !== null ||
  state.preview !== null ||
  state.textPick !== null ||
  state.contextMenu !== null ||
  state.search.picked !== null ||
  state.search.open ||
  state.trash.picked !== null ||
  state.trash.open ||
  state.usageOpen ||
  state.modelSheet.open ||
  state.voice.open ||
  state.picker.open ||
  state.menuOpen

/**
 * What the transcript's nodes are built from, to tell whether a render
 * must rebuild them: what the rows visibly show (`transcriptPrint`), not
 * the turns themselves — thinking and tool output streaming into a closed
 * activity row change nothing on screen and must not rebuild it.
 *
 * @typedef {{ print: string[], status: ChatState['status'], sessionId: ChatState['sessionId'],
 *   opening: boolean, queued: ChatState['queued'], closing: string }} TranscriptInputs
 * @param {ChatState} state
 * @param {string} closing the disclosure keys still animating out, raw (no
 *   session prefix), joined — their content stays shown and their rows print
 *   a closing marker so the rebuild remakes them
 * @returns {TranscriptInputs}
 */
export const transcriptInputs = (state, closing) => {
  const shownClosing = new Set(closing.split(','))
  const shown = (/** @type {string} */ key) => state.expanded.includes(key) || shownClosing.has(key)
  const laid = segments(state.turns)
  const liveIndex = state.status === 'streaming' ? laid.length - 1 : -1
  return {
    print: transcriptPrint(laid, shown, shownClosing, liveIndex),
    status: state.status,
    sessionId: state.sessionId,
    opening: state.opening,
    queued: state.queued,
    closing,
  }
}

/**
 * Whether the transcript built from `previous` still shows `next`. Rebuilding
 * an unchanged transcript re-creates its photos, which lay out at no height
 * until they decode: the scroll clamps up, and a touch that began on a
 * replaced node is lost to the page.
 *
 * @param {TranscriptInputs | null} previous null before the first build
 * @param {TranscriptInputs} next
 * @returns {boolean}
 */
export const sameTranscript = (previous, next) =>
  previous !== null &&
  previous.status === next.status &&
  previous.sessionId === next.sessionId &&
  previous.opening === next.opening &&
  previous.queued === next.queued &&
  previous.closing === next.closing &&
  previous.print.length === next.print.length &&
  previous.print.every((row, i) => row === next.print[i])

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
export const fail = (state, message) => ({
  ...state,
  status: 'idle',
  opening: false,
  error: message,
})

/**
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const clearError = (state) => ({ ...state, error: null })

/**
 * Start over on home with the default directory and model.
 *
 * @param {ChatState} state
 * @returns {ChatState}
 */
export const backToHome = (state) => ({
  ...state,
  view: 'home',
  opening: false,
  drawerOpen: false,
  menuOpen: false,
  cwd: null,
  sessionId: null,
  sessionCwd: null,
  sessionTitle: null,
  thinking: null,
  usage: null,
  usageOpen: false,
  preview: null,
  viewer: null,
  textPick: null,
  turns: [],
  expanded: [],
  status: 'idle',
  queued: [],
  error: null,
  model: null,
  pick: null,
})

/**
 * The header's title and subtitle: the open page's name while search or
 * the trash is open; otherwise New chat on home, over the picked
 * directory when it is not the default (else no subtitle); in a chat, its
 * name (from the server, else the recents entry, else the first message)
 * over its directory,
 * or "Conversation" for the default directory.
 *
 * @param {ChatState} state
 * @returns {{ title: string, subtitle: string }}
 */
export const headerText = (state) => {
  if (state.trash.open) return { title: 'Trash', subtitle: '' }
  if (state.search.open) return { title: 'Sessions', subtitle: '' }
  if (state.view === 'home') {
    const picked = chatDirectory(state)
    return {
      title: 'New chat',
      subtitle: picked ?? '',
    }
  }
  const recent = state.recents.find((entry) => entry.id === state.sessionId)
  const first = state.turns.find((turn) => turn.role === 'user')
  const title =
    state.sessionTitle || recent?.title || (first?.role === 'user' ? first.text : '') || 'New chat'
  const directory = chatDirectory(state)
  return { title, subtitle: directory === null ? 'Conversation' : directory }
}
