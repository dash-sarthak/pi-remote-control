import {
  abortSession,
  answerInstall,
  attachStream,
  createSession,
  createWorkspace,
  deleteSession,
  enterBench,
  fetchTrash,
  restoreSession,
  fetchOutOfQuota,
  fetchDirs,
  fetchRecent,
  fetchUsage,
  fetchVoice,
  fetchWorkspaces,
  openSession,
  searchSessions,
  sendPrompt,
  runBash,
  setSessionChoice,
  startVoiceSetup,
  transcribeChunk,
  uploadDocument,
} from './api.js'
import { pairIfNeeded } from './pairing-view.js'
import { greetingHolder } from './greeting.js'
import { createDrawerDrag } from './drawerdrag.js'
import { createFrameBatch } from './frame.js'
import { createPacer } from './pacing.js'
import { swipeDirection, tabAfter } from './tabswipe.js'
import { createClipboard } from './clipboard.js'
import { createHaptics } from './haptics.js'
import { fieldToRelease } from './keyboard.js'
import { createLongPress } from './longpress.js'
import { createPhotoGesture } from './photogesture.js'
import { createSheetDrag } from './sheetdrag.js'
import {
  PICKABLE,
  buildTextMap,
  caretRect,
  lineOffset,
  offsetFromPoint,
  pickedMarkdown,
} from './textmap.js'
import { asQuote, boundaryOf, jumpTo, moveBy, pickedText, swapEnds, wordAt } from './textpick.js'
import { createTrackpad } from './trackpad.js'
import { commandCopy, parseShell, segments } from './conversation.js'
import { startCaptures } from './capture.js'
import { buildSkeleton, renderApp } from './render.js'
import {
  isPinnedToBottom,
  keepPinned,
  pinnedAfterRender,
  seesStreaming,
  showsJumpButton,
} from './scroll.js'
import {
  applyWire,
  backToHome,
  beginTurn,
  beginShell,
  queueTurn,
  restoredDraft,
  sendButtonMode,
  chooseModel,
  chooseThinking,
  currentChoice,
  clearError,
  closeContextMenu,
  closeDrawer,
  closeMenu,
  closeModels,
  closePreview,
  closeViewer,
  closeSearch,
  forgetTrashed,
  pickTrashed,
  toggleTrashedPick,
  endTrashPicking,
  confirmDelete,
  dismissTop,
  setNaming,
  explorePicker,
  parentPath,
  pickerBackPath,
  fail,
  confirmDeletePicked,
  endPicking,
  findChat,
  forgetSession,
  forgetSessions,
  pickChat,
  togglePicked,
  initialState,
  joinWorkspacePath,
  newSession,
  openDrawer,
  startTextPick,
  setTextPick,
  endTextPick,
  openMessagePhoto,
  openPreview,
  openArtifact,
  openModels,
  pickChoice,
  choicesFor,
  openPicker,
  openRecentMenu,
  openSearch,
  openTrash,
  openUsage,
  setUsage,
  toChatTab,
  activeTab,
  tabSwipeBlocked,
  overlayAboveDrawer,
  openTrashedMenu,
  setTrash,
  photosBlocked,
  pickDirectory,
  removeAttachment,
  resumeSession,
  setComposerFocus,
  setDraft,
  setVoice,
  openVoiceSheet,
  beginRecording,
  beginTranscribing,
  finishVoice,
  setOut,
  setPicker,
  setRecents,
  showMoreRecents,
  recentsToLoad,
  setSearchQuery,
  setSearchResults,
  showPreviewPhoto,
  setWorkspaces,
  toggleExpanded,
  toggleMenu,
  addDocument,
  cancelPhoto,
  documentProgress,
  documentUploaded,
  dropDocument,
  finishPhoto,
  photosPending,
  sendableDocuments,
  startPhoto,
  uploadsPending,
  waitForWork,
} from './state.js'
import {
  micTap,
  voiceHaptic,
  barHeight,
  decodeProgress,
  peakLevel,
  guessChunks,
  tapeBars,
  tidyTranscript,
  voiceError,
  voiceFromStatus,
  loudness,
  soundsLikeSpeech,
  splitSentences,
  speechTimedOut,
  spokenQuotes,
  withTranscript,
} from './voice.js'
import { checkDocument, formatSize } from './documents.js'
import { shrinkPhoto } from './photo-shrink.js'

/**
 * @typedef {import('./state.js').ChatState} ChatState
 * @typedef {{ kind: 'segment', index: number } | { kind: 'photo', index: number, photo: number }
 *   | { kind: 'recent', id: string } | { kind: 'trashed', id: string }
 *   | { kind: 'thought', segment: number, step: number }
 *   | { kind: 'command', segment: number, step: number | null }} PressTarget
 *   `command`: a shell card — `step` names it inside an activity row, null for a command of the user's own
 */

/**
 * Visual mode's trackpad steps, slowest first: the finger's speed (px/ms)
 * picks how far a step goes and how much travel it takes. Slow travel
 * steps by character for precision.
 *
 * @type {import('./trackpad.js').Tier[]}
 */
const PICK_TIERS = [
  { size: 'char', px: 9, below: 0.12 },
  { size: 'word', px: 14, below: 0.5 },
  { size: 'sentence', px: 22, below: 1.2 },
  { size: 'paragraph', px: 30, below: Infinity },
]

/** How long a hold takes to arm Visual mode: a little longer than other long presses, so it reads as meant. */
const PICK_PRESS_MS = 400

/** How long a hold takes on photos, chats and trashed chats. */
const PRESS_MS = 450

/** The blocks a streaming reply grows by: the last one is where its text is coming in. */
const STREAMING_BLOCK = 'p, li, pre, h1, h2, h3, h4, h5, h6, blockquote, tr, .msg-text'

/** How far a finger slides up or down on the visual mode trackpad per line. */
const PICK_LINE_PX = 22

const boot = async () => {
  const root = /** @type {HTMLElement | null} */ (document.querySelector('#app'))
  if (root === null) return
  const inBench = new URLSearchParams(location.search).has('bench')
  if (inBench) enterBench()
  else await pairIfNeeded(root)

  let state = initialState()
  const refs = buildSkeleton(root)
  let pinned = true
  /**
   * Whether the chat should snap to its bottom as it grows: when the user
   * was at the bottom, unless visual mode is on, where the view follows
   * the pick's moving end instead.
   */
  const followsBottom = () => pinned && state.textPick === null
  let glidingUntil = 0
  let holding = false
  let settleTimer = 0
  let lastScrollAt = 0
  /** The viewer hides the status bar while its chrome is hidden; never leak it past close. */
  const leavePhoto = () => {
    if (!refs.preview.classList.contains('bare')) return
    refs.preview.classList.remove('bare')
    immersive(false)
  }
  let previewWasOpen = false
  /**
   * Freeze the head's status-bar inset at open: hiding the bar on tap must
   * not slide the chrome while it fades. Settled once per open, never per frame.
   */
  const freezeHeadInset = () => {
    const head = /** @type {HTMLElement | null} */ (refs.preview.querySelector('.preview-head'))
    if (head !== null) head.style.paddingTop = getComputedStyle(head).paddingTop
  }
  const syncJump = () => {
    refs.jumpButton.classList.toggle('shown', showsJumpButton(refs.transcript))
  }
  const nextGreeting = greetingHolder()
  /**
   * A finger is on the transcript: while one is down, or a pick is in
   * progress, the transcript must not rebuild under it.
   */
  let transcriptHeld = false

  const batch = createFrameBatch(
    (next) => {
      renderApp(refs, next, {
        pinned: pinned && next.textPick === null,
        holding,
        greeting: nextGreeting(next.view === 'home', new Date()),
        now: Date.now(),
        frozen: transcriptHeld || next.textPick !== null,
      })
      fitPendingField()
      fitComposerClearance()
      observeRows()
      pinned = pinnedAfterRender(refs.transcript, pinned, holding)
      if (next.preview === null) leavePhoto()
      else if (!previewWasOpen) freezeHeadInset()
      previewWasOpen = next.preview !== null
      syncJump()
    },
    (task) => requestAnimationFrame(task),
  )

  /**
   * Fold a new state — or a function of the current one — into the app.
   * Updaters keep late responses from rolling the state back: the fold
   * sees the state as it is at apply time, not as it was when the fetch
   * began, so a late response cannot roll the state back.
   *
   * @param {ChatState | ((state: ChatState) => ChatState)} next
   */
  const apply = (next) => {
    state = batch.push(next)
  }

  /**
   * Set when the field must be fitted by the next render: a field the
   * render is about to show measures no height while it is hidden.
   */
  let fitAfterRender = false

  /** Size the field to its text, up to its cap; a hidden field keeps its size. */
  const fitTextarea = () => {
    if (refs.textarea.getClientRects().length === 0) return
    refs.textarea.style.height = 'auto'
    refs.textarea.style.height = `${Math.min(refs.textarea.scrollHeight, 160)}px`
  }

  /** Fit the field a render has just shown, when one asked for it. */
  const fitPendingField = () => {
    if (!fitAfterRender) return
    fitAfterRender = false
    fitTextarea()
  }

  const refreshRecents = async () => {
    try {
      const recents = await fetchRecent(recentsToLoad(state))
      apply((current) => setRecents(current, recents))
    } catch (error) {
      apply((current) => fail(current, `recents: ${String(error)}`))
    }
  }

  const haptic = createHaptics({
    shell: /** @type {{ PiChatShell?: { haptic?: (kind: string) => void } }} */ (
      /** @type {unknown} */ (window)
    ).PiChatShell,
    vibrate: (ms) => navigator.vibrate?.(ms) ?? false,
  })
  const copyText = createClipboard({
    shell: /** @type {{ PiChatShell?: { copy?: (text: string) => void } }} */ (
      /** @type {unknown} */ (window)
    ).PiChatShell,
    writeText: (text) => navigator.clipboard.writeText(text),
  })

  /** @type {AbortController | null} */
  let attachment = null

  /**
   * Fold one streamed event into the state. An error becomes the chat's
   * failure banner; everything else is pi's wire vocabulary.
   *
   * @param {import('./conversation.js').WireEvent} event
   */
  const deliverStreamEvent = (event) => {
    apply(event.type === 'error' ? fail(state, String(event.message)) : applyWire(state, event))
  }

  /**
   * Deltas wait their turn in the pacer — a burst from upstream releases
   * as a steady flow — while structural events flush the queue first.
   */
  const pacer = createPacer({ deliver: deliverStreamEvent })

  const detach = () => {
    pacer.drop()
    attachment?.abort()
    attachment = null
  }

  /**
   * Fetch a chat's usage into the state; a failed fetch leaves it as it was.
   *
   * @param {string} id
   */
  const refreshUsage = async (id) => {
    try {
      const usage = await fetchUsage(id)
      apply((current) => setUsage(current, id, usage))
    } catch {
      return
    }
  }

  /**
   * Follow a session until its run settles, reconnecting while the page is
   * visible if the stream drops. Only the newest attachment applies events.
   *
   * @param {string} id
   */
  const attach = async (id) => {
    detach()
    const controller = new AbortController()
    attachment = controller
    refreshUsage(id)
    while (attachment === controller && state.sessionId === id) {
      pacer.drop()
      try {
        const settled = await attachStream(
          id,
          (event) => {
            if (attachment !== controller) return
            pacer.push(event)
          },
          controller.signal,
        )
        if (settled) break
      } catch (error) {
        if (controller.signal.aborted) return
        apply(fail(state, String(error)))
      }
      if (document.visibilityState !== 'visible') {
        attachment = null
        return
      }
      await new Promise((resume) => setTimeout(resume, 1000))
    }
    if (attachment === controller) {
      attachment = null
      refreshRecents()
      refreshUsage(id)
    }
  }

  /**
   * The chat a send goes to: the open one, or a new one in the picked
   * folder when on home.
   *
   * @returns {Promise<string | null>} its id, or null with no folder to start in
   */
  const chatForSend = async () => {
    if (state.sessionId !== null) return state.sessionId
    const cwd = state.cwd ?? state.defaultWorkspace
    if (cwd === null) return null
    const created = await createSession(cwd, currentChoice(state))
    apply((current) => {
      const opened = newSession(current, created.id, cwd, created.model ?? undefined)
      return created.thinking === null ? opened : chooseThinking(opened, created.thinking)
    })
    return created.id
  }

  /**
   * Run a command of yours in the chat's folder. On an idle chat it streams
   * as a run of its own; during a reply it joins the reply's stream.
   *
   * @param {{ command: string, excluded: boolean }} shell
   */
  const sendShell = async (shell) => {
    haptic('confirm')
    try {
      const id = await chatForSend()
      if (id === null) return
      const joining = state.status === 'streaming'
      if (!joining) apply(beginShell(state))
      pinned = true
      refs.transcript.scrollTop = refs.transcript.scrollHeight
      await runBash(id, shell.command, shell.excluded)
      if (!joining) attach(id)
    } catch (error) {
      apply((current) => fail(current, String(error)))
    }
  }

  /** @param {string} text */
  const send = async (text) => {
    if (text.trim() === '' || state.sendWaiting) return
    const shell = parseShell(text)
    if (shell !== null) return sendShell(shell)
    if (photosPending(state) || uploadsPending(state)) {
      apply(waitForWork(state, true))
      while (pendingWork.size > 0) await Promise.allSettled([...pendingWork])
      apply((current) => waitForWork(current, false))
    }
    const photos = state.attachments
    const documents = sendableDocuments(state)
    if (photosBlocked(state)) {
      apply(fail(state, `${state.model?.name} cannot see photos; switch models first`))
      return
    }
    haptic('confirm')
    if (state.status === 'streaming' && state.sessionId !== null) {
      const id = state.sessionId
      apply(queueTurn(state))
      try {
        const { queued } = await sendPrompt(id, text, photos, documents)
        if (!queued && state.sessionId === id) {
          apply(beginTurn(state, text))
          attach(id)
        }
      } catch (error) {
        apply((current) => fail(current, String(error)))
      }
      return
    }
    try {
      const id = await chatForSend()
      if (id === null) return
      apply(beginTurn(state, text))
      pinned = true
      refs.transcript.scrollTop = refs.transcript.scrollHeight
      await sendPrompt(id, text, photos, documents)
      attach(id)
    } catch (error) {
      apply((current) => fail(current, String(error)))
    }
  }

  /** Work a send must wait for: photos being shrunk and documents uploading. */
  const pendingWork = new Set()
  /**
   * @template T
   * @param {Promise<T>} job
   * @returns {Promise<T>}
   */
  const track = (job) => {
    pendingWork.add(job)
    job.finally(() => pendingWork.delete(job)).catch(() => {})
    return job
  }

  /**
   * One background worker shrinks photos in pick order, off the main thread;
   * if it cannot start, photos are shrunk on the page instead.
   */
  /** @type {Worker | null} */
  let photoWorker = null
  /** @type {Map<string, { file: Blob, done: (image: import('./conversation.js').WireImage | null) => void }>} */
  const photoWaiting = new Map()
  try {
    photoWorker = new Worker(new URL('./photo-worker.js', import.meta.url), { type: 'module' })
    photoWorker.addEventListener('message', (event) => {
      const { key, image } = event.data
      photoWaiting.get(key)?.done(image)
      photoWaiting.delete(key)
    })
    photoWorker.addEventListener('error', () => {
      photoWorker = null
      for (const [key, { file, done }] of photoWaiting) {
        photoWaiting.delete(key)
        shrinkPhoto(file).then(done, () => done(null))
      }
    })
  } catch {
    photoWorker = null
  }

  /**
   * @param {string} key
   * @param {Blob} file
   * @returns {Promise<import('./conversation.js').WireImage | null>}
   */
  const processPhoto = (key, file) =>
    new Promise((done) => {
      if (photoWorker === null) {
        shrinkPhoto(file).then(done, () => done(null))
        return
      }
      photoWaiting.set(key, { file, done })
      photoWorker.postMessage({ key, file })
    })

  let picks = 0
  /** @type {Map<string, AbortController>} */
  const uploads = new Map()

  /**
   * Check a picked document on the phone, then stream it to pi-serve while
   * its card shows progress; refusals and failures go to the banner.
   *
   * @param {File} file
   */
  const attachDocument = async (file) => {
    const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer())
    const checked = checkDocument({ name: file.name, size: file.size, head })
    if ('error' in checked) {
      apply((current) => fail(current, checked.error))
      return
    }
    const key = `document-${++picks}`
    apply((current) =>
      addDocument(current, {
        key,
        name: file.name,
        kind: checked.kind,
        size: formatSize(file.size),
      }),
    )
    if (!state.documents.some((each) => each.key === key)) {
      apply((current) => fail(current, 'At most four documents go with one message.'))
      return
    }
    const controller = new AbortController()
    uploads.set(key, controller)
    try {
      const stored = await track(
        uploadDocument(
          file,
          file.name,
          (fraction) => apply((current) => documentProgress(current, key, fraction)),
          controller.signal,
        ),
      )
      apply((current) => documentUploaded(current, key, stored.id))
    } catch (error) {
      if (controller.signal.aborted) return
      apply((current) => fail(dropDocument(current, key), String(error).replace(/^Error: /, '')))
    } finally {
      uploads.delete(key)
    }
  }

  /** @param {string} path */
  const browse = async (path) => {
    try {
      const listing = await fetchDirs(path)
      apply((current) =>
        current.picker.open && current.picker.exploring ? setPicker(current, listing) : current,
      )
    } catch (error) {
      apply((current) => fail(current, String(error)))
    }
  }

  refs.menu.addEventListener('click', () => {
    apply(openDrawer(state))
    refreshRecents()
  })
  refs.scrim.addEventListener('click', () => apply(closeDrawer(state)))
  const goHome = () => {
    detach()
    apply(backToHome(state))
  }
  refs.drawerNew.addEventListener('click', goHome)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.sessionId !== null && attachment === null) {
      attach(state.sessionId)
    }
  })
  refs.banner.querySelector('.dismiss')?.addEventListener('click', () => apply(clearError(state)))

  /**
   * Open a stored chat (from the drawer or search) and follow it.
   *
   * @param {string} id
   * @param {string} cwd
   */
  const openStored = async (id, cwd) => {
    try {
      await openSession(cwd, id)
      detach()
      pinned = true
      apply(closeSearch(resumeSession(state, id, cwd, [])))
      attach(id)
    } catch (error) {
      apply(fail(state, String(error)))
    }
  }

  refs.recentsList.addEventListener('click', (event) => {
    if (!press.takeClick()) return
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item !== null)
      openStored(item.getAttribute('data-id') ?? '', item.getAttribute('data-cwd') ?? '')
  })

  // the bench drives setup through here, not through touches; navigation
  // only — a bench page stays read-only
  if (inBench) {
    ;/** @type {any} */ (window).__bench = {
      /**
       * @param {string} idOrTitle a recent chat's id or exact title
       * @returns {string}
       */
      openChat: (idOrTitle) => {
        const recent = state.recents.find(
          (each) => each.id === idOrTitle || each.title === idOrTitle,
        )
        if (recent === undefined) throw new Error(`no chat "${idOrTitle}" among the recents`)
        openStored(recent.id, recent.cwd ?? '')
        return `opening "${recent.title}"`
      },
      /**
       * @returns {string}
       */
      home: () => {
        apply(backToHome(state))
        return 'home'
      },
      /**
       * @param {boolean} open
       * @returns {string}
       */
      drawer: (open) => {
        apply(open ? openDrawer(state) : closeDrawer(state))
        return open ? 'drawer open' : 'drawer closed'
      },
    }
  }

  /** @type {AbortController | null} */
  let searching = null
  const openSearchSheet = () => {
    refs.searchInput.value = ''
    apply(openSearch(state))
    refreshRecents()
  }
  refs.drawerSearch.addEventListener('click', openSearchSheet)
  refs.drawerMore.addEventListener('click', () => {
    apply(showMoreRecents(state))
    refreshRecents()
  })
  refs.searchInput.addEventListener('input', async () => {
    const query = refs.searchInput.value
    searching?.abort()
    searching = null
    apply(setSearchQuery(state, query))
    if (query.trim() === '') return
    const controller = new AbortController()
    searching = controller
    try {
      const results = await searchSessions(query, controller.signal)
      apply((current) => setSearchResults(current, query, results))
    } catch (error) {
      if (!controller.signal.aborted) apply((current) => fail(current, `search: ${String(error)}`))
    }
  })
  refs.searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (state.search.picked !== null) return
    const first = refs.searchResults.querySelector('[data-id]')
    if (first !== null)
      openStored(first.getAttribute('data-id') ?? '', first.getAttribute('data-cwd') ?? '')
  })
  refs.searchResults.addEventListener('click', (event) => {
    if (!press.takeClick()) return
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null) return
    const id = item.getAttribute('data-id') ?? ''
    if (state.search.picked !== null) return apply(togglePicked(state, id))
    openStored(id, item.getAttribute('data-cwd') ?? '')
  })

  refs.usageButton.addEventListener('click', () => {
    if (state.sessionId === null) return
    apply(openUsage(state))
    refreshUsage(state.sessionId)
  })

  /** Open the trash and fill it from the server. */
  const openTrashSheet = async () => {
    apply(openTrash(state))
    try {
      const chats = await fetchTrash()
      apply((current) => setTrash(current, chats))
    } catch (error) {
      apply((current) => fail(current, `trash: ${String(error)}`))
    }
  }
  refs.drawerTrash.addEventListener('click', openTrashSheet)
  /**
   * Open a bottom tab's page, from its button or a swipe; the open tab
   * stays as it is.
   *
   * @param {import('./tabswipe.js').Tab} tab
   */
  const goToTab = (tab) => {
    if (tab === activeTab(state)) return
    if (tab === 'chat') apply(toChatTab(state))
    else if (tab === 'sessions') openSearchSheet()
    else openTrashSheet()
  }
  refs.tabChat.addEventListener('click', () => goToTab('chat'))
  refs.tabSearch.addEventListener('click', () => goToTab('sessions'))
  refs.tabTrash.addEventListener('click', () => goToTab('trash'))
  refs.trashList.addEventListener('click', (event) => {
    if (!press.takeClick()) return
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null) return
    const id = item.getAttribute('data-id') ?? ''
    apply(state.trash.picked !== null ? toggleTrashedPick(state, id) : openTrashedMenu(state, id))
  })
  refs.trashPickClose.addEventListener('click', () => apply(endTrashPicking(state)))
  refs.trashPickRestore.addEventListener('click', () => {
    if (state.trash.picked !== null) restoreChats(state.trash.picked)
  })
  refs.pickClose.addEventListener('click', () => apply(endPicking(state)))
  refs.pickDelete.addEventListener('click', () => apply(confirmDeletePicked(state)))

  refs.composer.addEventListener('submit', (event) => {
    event.preventDefault()
    if (state.voice.phase === 'recording') {
      stopRecording()
      return
    }
    const text = refs.textarea.value
    if (text.trim() === '') return
    refs.textarea.value = ''
    fitTextarea()
    apply(setDraft(state, ''))
    send(text)
  })
  refs.textarea.addEventListener('input', () => {
    fitTextarea()
    apply(setDraft(state, refs.textarea.value))
  })
  refs.textarea.addEventListener('focus', () => apply(setComposerFocus(state, true)))
  refs.textarea.addEventListener('blur', () => apply(setComposerFocus(state, false)))
  let pageHeight = window.innerHeight
  window.addEventListener('resize', () => {
    const before = pageHeight
    pageHeight = window.innerHeight
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    fieldToRelease(before, pageHeight, active, [refs.textarea, refs.searchInput])?.blur()
  })
  refs.sendButton.addEventListener('pointerdown', (event) => {
    if (document.activeElement === refs.textarea) event.preventDefault()
  })
  refs.sendButton.addEventListener('click', (event) => {
    if (sendButtonMode(state) !== 'stop' || state.sessionId === null) return
    event.preventDefault()
    abortSession(state.sessionId).then((restored) => {
      if (restored.length === 0) return
      refs.textarea.value = restoredDraft(refs.textarea.value, restored)
      fitTextarea()
      apply(setDraft(state, refs.textarea.value))
    })
  })

  /**
   * When the current recording began, in wall-clock milliseconds: the
   * recording's length the window planner needs, without reading the
   * audio itself.
   */
  let lastSpeechMs = 0

  /** Fold the server's whisper status into the state; a failed fetch changes nothing. */
  const refreshVoice = async () => {
    try {
      const reply = await fetchVoice()
      apply((current) => setVoice(current, voiceFromStatus(current.voice, reply)))
    } catch {
      return
    }
  }

  /** Poll the setup's progress until the server says it stopped. */
  const followSetup = async () => {
    await refreshVoice()
    if (state.voice.settingUp) setTimeout(() => void followSetup(), 1000)
  }

  /**
   * The dictated region of the draft, and the point in the draft where
   * the transcript folds in. Chunks decode one after another at stop.
   */
  let dictatedAt = 0
  let dictationPass = 0
  /** Everything decoded so far, tidied when it folds into the draft. */
  let dictatedText = ''
  /** How many of the decoded sentences are already on the page. */
  let shownSentences = 0
  /** The fade-beat the next sentence takes, so a chunk staggers in. */
  let sentenceBeat = 0
  /** True from stop until the words fold into the draft. */
  let finalizing = false
  let finalError = /** @type {string | null} */ (null)
  let revealTimer = /** @type {ReturnType<typeof setTimeout> | null} */ (null)
  /** Where the dictated words go inside the transcript layer, between the draft's two halves. */
  let dictationSlot = /** @type {HTMLElement | null} */ (null)
  /** Every bar's loudness since the mic tap, oldest first. */
  let tapeLevels = /** @type {number[]} */ ([])
  /** The mic's readings since the last bar was laid. */
  let tapeReadings = /** @type {number[]} */ ([])
  /** How many bars the decode's tape has, measured at stop. */
  let tapeCount = 0
  /** How many bars the decode has lit; it only grows. */
  let litBars = 0
  let tapeTimer = /** @type {ReturnType<typeof setInterval> | null} */ (null)
  let tapeFrame = /** @type {number | null} */ (null)
  /** When the tape began to scroll, on the document timeline. */
  let tapeStartMs = 0
  /** The waveform's width and the next bar's place in the recording, from the first tick. */
  let tapeWidth = 0
  let nextBar = 0
  let recordStartMs = 0
  let recordedMs = 0
  /** The decode so far: the chunk total once chunk 0 says it, and the last answer's time. */
  let decodeChunks = /** @type {number | null} */ (null)
  let answeredChunks = 0
  let lastAnswerMs = 0

  /** A bar per this much recording; the mic is read four times a bar. */
  const TAPE_SAMPLE_MS = 100
  const TAPE_READ_MS = 25
  /** A bar's width, and the distance from one bar to the next (Claude's 3 and 5.4). */
  const TAPE_BAR_PX = 3
  const TAPE_PITCH_PX = 5.5
  /** How long a new bar takes to rise, and an old one to sink as it leaves. */
  const TAPE_GROW_MS = 120
  const TAPE_SHRINK_MS = 240
  /** The scroll's length: an hour, far past any dictation the silence stop allows. */
  const TAPE_SCROLL_MS = 3_600_000
  /** How long the full tape holds before the words fold into the draft. */
  const MERGE_BEAT_MS = 600

  /** The strip of bars, pinned to the waveform's right edge. */
  const tape = () => /** @type {HTMLElement} */ (refs.waveform.firstElementChild)

  /**
   * Make one bar: its loudness sets its height (once — so its caps stay
   * round) and whether it is quiet; it sits `x` from the strip's origin.
   *
   * @param {number} level 0..1
   * @param {number} x pixels from the strip's origin
   * @returns {HTMLElement}
   */
  const makeBar = (level, x) => {
    const bar = document.createElement('i')
    bar.style.height = `${barHeight(level)}px`
    bar.style.translate = `${x}px -50%`
    bar.classList.toggle('quiet', !soundsLikeSpeech(level))
    return bar
  }

  /**
   * Lay the bar for recording moment `index` on the scrolling strip. It
   * rises as it enters on the right, rides the scroll and sinks as it
   * leaves on the left, then goes. Its life is pinned to the strip's
   * clock, so a bar laid late still stands where the scroll put it.
   *
   * @param {number} index the bar's place, 0 at the mic tap
   * @param {number} level 0..1
   */
  const layBar = (index, level) => {
    const bar = makeBar(level, index * TAPE_PITCH_PX - TAPE_BAR_PX)
    tape().querySelector('.head')?.classList.remove('head')
    bar.classList.add('head')
    tape().append(bar)
    const life = Math.max(
      ((tapeWidth - TAPE_BAR_PX) / TAPE_PITCH_PX + 1) * TAPE_SAMPLE_MS,
      TAPE_GROW_MS + TAPE_SHRINK_MS,
    )
    const ride = bar.animate(
      [
        { scale: '1 0.2', offset: 0 },
        { scale: '1 1', offset: TAPE_GROW_MS / life },
        { scale: '1 1', offset: 1 - TAPE_SHRINK_MS / life },
        { scale: '1 0.3', offset: 1 },
      ],
      { duration: life, fill: 'both' },
    )
    ride.startTime = tapeStartMs + index * TAPE_SAMPLE_MS
    ride.finished.then(
      () => bar.remove(),
      () => {},
    )
  }

  /**
   * Start the tape: the strip scrolls left on the compositor, a bar's
   * pitch per sample, and the waveform fills with silent dots that were
   * already riding it, so it opens full.
   */
  const startTape = () => {
    const strip = tape()
    strip.getAnimations({ subtree: true }).forEach((running) => running.cancel())
    strip.replaceChildren()
    tapeWidth = refs.waveform.clientWidth
    tapeStartMs = document.timeline.currentTime === null ? 0 : Number(document.timeline.currentTime)
    const scroll = strip.animate(
      [
        { transform: 'translateX(0)' },
        { transform: `translateX(${(-TAPE_SCROLL_MS / TAPE_SAMPLE_MS) * TAPE_PITCH_PX}px)` },
      ],
      { duration: TAPE_SCROLL_MS, easing: 'linear' },
    )
    scroll.startTime = tapeStartMs
    const before = Math.ceil(tapeWidth / TAPE_PITCH_PX)
    for (let index = -before; index < 0; index++) layBar(index, 0)
    nextBar = 0
  }

  /**
   * One read of the mic while recording: the reading counts toward the
   * next bar, speech keeps the recording alive, and each bar falls due a
   * sample apart on the strip's clock.
   */
  const tapeTick = () => {
    if (tapeWidth === 0) {
      if (refs.waveform.clientWidth === 0) return
      startTape()
    }
    const level = loudness(shellMic?.micLevel?.() ?? 0)
    if (soundsLikeSpeech(level)) lastSpeechMs = Date.now()
    if (speechTimedOut(lastSpeechMs, Date.now())) {
      stopRecording()
      return
    }
    tapeReadings.push(level)
    const now = document.timeline.currentTime === null ? 0 : Number(document.timeline.currentTime)
    const due = Math.floor((now - tapeStartMs) / TAPE_SAMPLE_MS)
    while (nextBar <= due) {
      const peak = peakLevel(tapeReadings)
      tapeReadings = []
      tapeLevels.push(peak)
      layBar(nextBar, peak)
      nextBar += 1
    }
  }

  /**
   * Light the bars, left to right, up to this much of the recording.
   *
   * @param {number} progress 0..1
   */
  const lightTape = (progress) => {
    const bars = tape().children
    const lit = Math.min(tapeCount, Math.round(progress * tapeCount))
    for (let at = litBars; at < lit; at++) bars[at]?.classList.add('lit')
    litBars = Math.max(litBars, lit)
  }

  /**
   * One frame of the decode: the tape fills as far as the chunks have
   * come, creeping on through the chunk in flight.
   *
   * @param {number} now the frame's time
   */
  const decodeFrame = (now) => {
    tapeFrame = requestAnimationFrame(decodeFrame)
    lightTape(
      decodeProgress({
        recordedMs,
        chunks: decodeChunks ?? guessChunks(recordedMs),
        answered: answeredChunks,
        sinceAnswerMs: now - lastAnswerMs,
      }),
    )
  }

  /** Stop the mic reads and the decode's frames, whichever phase runs. */
  const stopTapeFrames = () => {
    if (tapeTimer !== null) clearInterval(tapeTimer)
    tapeTimer = null
    if (tapeFrame !== null) cancelAnimationFrame(tapeFrame)
    tapeFrame = null
  }

  /**
   * At stop: the scroll ends and the whole recording rises in its place,
   * left to right, one bar per stretch of it, ready to light as it
   * decodes.
   */
  const settleTape = () => {
    const strip = tape()
    strip.getAnimations({ subtree: true }).forEach((running) => running.cancel())
    const width = refs.waveform.clientWidth
    tapeCount = Math.max(1, Math.floor((width - TAPE_BAR_PX) / TAPE_PITCH_PX) + 1)
    const bars = tapeBars(tapeLevels, tapeCount).map((level, at) =>
      makeBar(level, -TAPE_BAR_PX - (tapeCount - 1 - at) * TAPE_PITCH_PX),
    )
    strip.replaceChildren(...bars)
    bars.forEach((bar, at) =>
      bar.animate([{ scale: '1 0.2' }, { scale: '1 1' }], {
        duration: 220,
        delay: at * 4,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
        fill: 'backwards',
      }),
    )
    litBars = 0
  }

  /** Pin the caption over the field's exact box, wherever the page put it now. */
  const pinLayer = () => {
    const field = refs.textarea.getBoundingClientRect()
    const layer = refs.dictationText
    layer.style.top = `${field.top}px`
    layer.style.left = `${field.left}px`
    layer.style.width = `${field.width}px`
    layer.style.height = `${field.height}px`
  }

  /**
   * Lay the draft into the transcript layer with an empty slot at the
   * reveal point: the layer takes the field's exact size from the mic
   * tap and never grows, so the page holds still while the sentences
   * fade in where they will land. The tape says the decode is running.
   */
  const openDictationLayer = () => {
    const draft = refs.textarea.value
    const head = draft.slice(0, dictatedAt)
    const tail = draft.slice(dictatedAt)
    const slot = document.createElement('span')
    dictationSlot = slot
    refs.dictationText.replaceChildren()
    if (head !== '') refs.dictationText.append(/\s$/.test(head) ? head : `${head} `)
    refs.dictationText.append(slot)
    const rest = tail.replace(/^\s+/, '')
    if (rest !== '') refs.dictationText.append(` ${rest}`)
    refs.dictationText.hidden = false
    pinLayer()
  }

  /**
   * Fade one finished sentence in where it will land, a beat after the
   * one before it, and keep the newest words in view — the layer clips,
   * so the read position rides its end.
   *
   * @param {string} sentence the finished sentence
   * @param {number} beat its place in the run, for the stagger
   */
  const showSentence = (sentence, beat) => {
    const slot = dictationSlot
    if (slot === null) return
    const block = document.createElement('span')
    block.className = 'dictation-sentence'
    block.style.animationDelay = `${Math.min(beat * 90, 450)}ms`
    block.textContent = `${sentence} `
    slot.append(block)
    const layer = refs.dictationText
    pinLayer()
    layer.scrollTop = layer.scrollHeight
  }

  /** Halt the chunks, the waveform and the reveal, and void any answer in flight. */
  const haltDictation = () => {
    stopTapeFrames()
    if (revealTimer !== null) clearTimeout(revealTimer)
    revealTimer = null
    dictationPass += 1
  }

  /** Give the field back and drop the transcript layer. */
  const closeDictationLayer = () => {
    dictationSlot = null
    dictatedText = ''
    shownSentences = 0
    sentenceBeat = 0
    finalizing = false
    refs.textarea.hidden = false
    refs.dictationText.hidden = true
    refs.dictationText.style.height = ''
    refs.dictationText.replaceChildren()
    fitAfterRender = true
  }

  /**
   * Fold the dictated words into the draft at the dictation point and
   * hand the field back, scrolled and sized as the layer stood — then
   * send it if send was what stopped the dictation.
   */
  const mergeDictation = () => {
    revealTimer = null
    const dictated = spokenQuotes(tidyTranscript(dictatedText)).text
    const next = withTranscript(refs.textarea.value, dictatedAt, dictatedAt, dictated)
    const draft = dictated === '' ? refs.textarea.value : next.draft
    refs.textarea.value = draft
    closeDictationLayer()
    if (dictated !== '') {
      refs.textarea.selectionStart = refs.textarea.selectionEnd = next.cursor
      refs.textarea.scrollTop = refs.textarea.scrollHeight
    }
    const error = finalError
    finalError = null
    apply((current) => setDraft(finishVoice(current, error), draft))
    feelVoice(dictated === '' ? 'nothing' : 'landed')
  }

  /**
   * Play what this moment of a dictation feels like, if anything.
   *
   * @param {Parameters<typeof voiceHaptic>[0]} moment
   */
  const feelVoice = (moment) => {
    const kind = voiceHaptic(moment)
    if (kind !== null) haptic(kind)
  }

  /**
   * Decode the recording in chunks, one after another, and hand each
   * chunk's words to the layer as it lands. `pass` voids a run a later
   * tap replaced.
   *
   * @param {number} pass the dictation's run number, voided by stop
   */
  const runChunks = async (pass) => {
    for (let chunk = 0; ; chunk++) {
      let reply
      try {
        reply = await transcribeChunk(chunk)
      } catch (error) {
        if (pass !== dictationPass) return
        finalError = error instanceof Error ? error.message : String(error)
        break
      }
      if (pass !== dictationPass) return
      decodeChunks = reply.chunks
      answeredChunks = chunk + 1
      lastAnswerMs = performance.now()
      dictatedText = dictatedText === '' ? reply.text : `${dictatedText} ${reply.text}`
      if (dictationSlot === null) openDictationLayer()
      const { done } = splitSentences(dictatedText)
      for (const sentence of done.slice(shownSentences)) showSentence(sentence, sentenceBeat++)
      shownSentences = done.length
      if (chunk + 1 >= reply.chunks) break
    }
    if (pass !== dictationPass) return
    stopTapeFrames()
    lightTape(1)
    const { rest } = splitSentences(dictatedText)
    if (rest !== '') showSentence(rest, sentenceBeat++)
    revealTimer = setTimeout(mergeDictation, MERGE_BEAT_MS)
  }

  /** Record through the shell's mic; the tape scrolls with its loudness. */
  const startRecording = () => {
    const refused = shellMic?.micStart === undefined ? 'missing' : shellMic.micStart()
    if (refused !== null && refused !== undefined && refused !== '') {
      apply((current) => finishVoice(current, voiceError(refused)))
      return
    }
    dictatedAt = refs.textarea.selectionStart
    dictatedText = ''
    shownSentences = 0
    sentenceBeat = 0
    finalizing = false
    finalError = null
    lastSpeechMs = Date.now()
    apply((current) => beginRecording(current))
    feelVoice('start')
    tape()
      .getAnimations({ subtree: true })
      .forEach((running) => running.cancel())
    tape().replaceChildren()
    tapeWidth = 0
    tapeLevels = []
    tapeReadings = []
    recordStartMs = performance.now()
    tapeTimer = setInterval(tapeTick, TAPE_READ_MS)
  }

  /**
   * Stop the shell's mic, then decode what it kept: the tape settles into
   * the whole recording and lights up as the chunks answer, the layer
   * shows each finished sentence as it lands, and the transcript folds
   * into the draft once the last one is in.
   */
  const stopRecording = () => {
    if (finalizing) return
    finalizing = true
    haltDictation()
    shellMicStop()
    feelVoice('stop')
    recordedMs = performance.now() - recordStartMs
    decodeChunks = null
    answeredChunks = 0
    lastAnswerMs = performance.now()
    settleTape()
    apply((current) => beginTranscribing(current))
    openDictationLayer()
    tapeFrame = requestAnimationFrame(decodeFrame)
    void runChunks(dictationPass)
  }

  /** Throw the recording away: the mic stops and the draft is as it was before. */
  const discardRecording = () => {
    haltDictation()
    shellMicStop()
    finalError = null
    closeDictationLayer()
    apply((current) => finishVoice(current, null))
  }

  /** The shell's mic bridge: null when the installed shell predates dictation. */
  const shellWindow =
    /** @type {{ PiChatShell?: { micStart?: () => string | null, micStop?: () => void, micLevel?: () => number } } | undefined} */ (
      /** @type {unknown} */ (window)
    )
  const shellMic = shellWindow?.PiChatShell

  /** Stop the shell's mic, swallowing an old shell's missing bridge. */
  const shellMicStop = () => shellMic?.micStop?.()

  refs.mic.addEventListener('click', () => {
    const action = micTap(state.voice)
    if (action === 'open-setup') {
      apply(openVoiceSheet(state))
      void refreshVoice()
      return
    }
    if (action === 'start') startRecording()
    if (action === 'stop') stopRecording()
  })

  refs.dictationCancel.addEventListener('click', discardRecording)

  refs.voiceSetup.addEventListener('click', async () => {
    try {
      await startVoiceSetup()
      void followSetup()
    } catch (error) {
      apply((current) => fail(current, `voice setup: ${String(error)}`))
    }
  })

  refs.plus.addEventListener('click', () => apply(toggleMenu(state)))
  refs.menuPhoto.addEventListener('click', () => {
    apply(closeMenu(state))
    refs.photoInput.click()
  })
  refs.photoInput.addEventListener('change', () => {
    const files = [...(refs.photoInput.files ?? [])]
    refs.photoInput.value = ''
    for (const file of files) {
      const key = `photo-${++picks}`
      const url = URL.createObjectURL(file)
      apply((current) => startPhoto(current, { key, url }))
      if (!state.photoJobs.some((job) => job.key === key)) {
        URL.revokeObjectURL(url)
        continue
      }
      track(processPhoto(key, file)).then((image) => {
        apply((current) => finishPhoto(current, key, image))
        URL.revokeObjectURL(url)
      })
    }
  })
  refs.menuDocument.addEventListener('click', () => {
    apply(closeMenu(state))
    refs.documentInput.click()
  })
  refs.documentInput.addEventListener('change', () => {
    const files = [...(refs.documentInput.files ?? [])]
    refs.documentInput.value = ''
    for (const file of files) attachDocument(file)
  })
  refs.photoRow.addEventListener('click', (event) => {
    const shown = /** @type {HTMLElement} */ (event.target).closest('[data-attachment]')
    if (shown !== null) {
      apply(openPreview(state, state.attachments, Number(shown.getAttribute('data-attachment'))))
      return
    }
    const job = /** @type {HTMLElement} */ (event.target).closest('[data-remove-job]')
    if (job !== null) {
      apply(cancelPhoto(state, job.getAttribute('data-remove-job') ?? ''))
      return
    }
    const picked = /** @type {HTMLElement} */ (event.target).closest('[data-remove-document]')
    if (picked !== null) {
      const key = picked.getAttribute('data-remove-document') ?? ''
      uploads.get(key)?.abort()
      apply(dropDocument(state, key))
      return
    }
    const chip = /** @type {HTMLElement} */ (event.target).closest('[data-remove]')
    if (chip === null) return
    const index = Number(chip.getAttribute('data-remove'))
    const image = state.attachments[index]
    if (image !== undefined) apply(removeAttachment(state, image))
  })
  refs.modelChip.addEventListener('click', async () => {
    apply(openModels(state))
    const cwd = state.sessionCwd ?? state.cwd ?? state.defaultWorkspace
    if (cwd === null) return
    fetchOutOfQuota(cwd).then(
      (out) => apply((current) => setOut(current, out)),
      (error) => console.warn('plan quota unavailable', error),
    )
  })
  refs.modelList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-choice]')
    if (item === null) return
    const choice = choicesFor(state)[Number(item.getAttribute('data-choice'))]
    if (choice === undefined) return
    if (state.sessionId === null) {
      apply(pickChoice(state, choice))
      return
    }
    try {
      const adopted = await setSessionChoice(state.sessionId, choice)
      apply((current) => chooseThinking(chooseModel(current, adopted.model), adopted.thinking))
    } catch (error) {
      apply((current) => fail(closeModels(current), `model: ${String(error)}`))
    }
  })
  refs.menuDirectory.addEventListener('click', async () => {
    apply(openPicker(state))
    if (state.picker.exploring) await browse(state.cwd ?? '~')
  })
  document.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target)
    if (target.classList.contains('sheet')) apply(dismissTop(state))
  })

  refs.pickerExplore.addEventListener('click', async () => {
    apply(explorePicker(state))
    await browse(state.cwd ?? '~')
  })
  refs.pickerUp.addEventListener('click', () => {
    const up = state.picker.path === null ? null : parentPath(state.picker.path)
    if (up !== null) browse(up)
  })
  refs.pickerList.addEventListener('click', (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-dir]')
    if (item === null || state.picker.path === null) return
    browse(joinWorkspacePath(state.picker.path, item.getAttribute('data-dir') ?? ''))
  })
  refs.pickerSaved.addEventListener('click', (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-path]')
    if (item !== null) apply(pickDirectory(state, item.getAttribute('data-path') ?? ''))
  })
  refs.pickerUse.addEventListener('click', async () => {
    const path = state.picker.path
    if (path === null) return
    try {
      const resolved = await createWorkspace(path)
      const { home, workspaces, defaultPath } = await fetchWorkspaces()
      apply((current) =>
        pickDirectory(setWorkspaces(current, workspaces, defaultPath, home), resolved),
      )
    } catch (error) {
      apply((current) => fail(current, `directory: ${String(error)}`))
    }
  })
  const createFolder = async () => {
    const name = refs.newFolderInput.value.trim()
    if (name === '' || state.picker.path === null) return
    try {
      const created = await createWorkspace(joinWorkspacePath(state.picker.path, name))
      refs.newFolderInput.value = ''
      await browse(created)
    } catch (error) {
      apply(fail(state, `folder: ${String(error)}`))
    }
  }
  refs.createFolder.addEventListener('click', createFolder)
  refs.newFolderInput.addEventListener('keydown', (event) => {
    // the field sits inside the composer's form: Enter must not send the message
    if (event.key !== 'Enter') return
    event.preventDefault()
    createFolder()
  })
  refs.newFolderButton.addEventListener('click', () => {
    apply(setNaming(state, !state.picker.naming))
    if (state.picker.naming) refs.newFolderInput.focus()
  })
  refs.cancelFolder.addEventListener('click', () => {
    refs.newFolderInput.value = ''
    apply(setNaming(state, false))
  })

  refs.transcript.addEventListener('click', (event) => {
    if (!press.takeClick()) return
    const photo = photoTargetOf(event.target)
    if (photo !== null) {
      apply(openMessagePhoto(state, photo.index, photo.photo))
      return
    }
    const artifact = /** @type {HTMLElement} */ (event.target).closest('[data-artifact]')
    if (artifact !== null) {
      apply(
        openArtifact(state, {
          id: artifact.getAttribute('data-artifact') ?? '',
          title: artifact.getAttribute('data-artifact-title') ?? 'Artifact',
          language: artifact.getAttribute('data-artifact-lang') ?? '',
        }),
      )
      return
    }
    const tapped = /** @type {HTMLElement} */ (event.target).closest('[data-install]')
    if (tapped !== null) {
      tapped.closest('.install-card')?.classList.add('answered')
      answerInstall(
        tapped.getAttribute('data-install') ?? '',
        tapped.getAttribute('data-answer') === 'yes',
      ).then(
        (waiting) => {
          if (!waiting) apply(fail(state, 'that install is no longer waiting for an answer'))
        },
        () => apply(fail(state, 'install: the server did not answer')),
      )
      return
    }
    const copy = /** @type {HTMLElement} */ (event.target).closest('[data-copy]')
    if (copy !== null) {
      copyText(copy.getAttribute('data-copy') ?? '').then(
        () => {
          copy.classList.add('copied')
          setTimeout(() => copy.classList.remove('copied'), 1500)
        },
        () => apply(fail(state, 'copy failed: clipboard unavailable')),
      )
      return
    }
    const toggle = /** @type {HTMLElement} */ (event.target).closest('[data-toggle]')
    if (toggle !== null) apply(toggleExpanded(state, toggle.getAttribute('data-toggle') ?? ''))
  })
  refs.transcript.addEventListener('scroll', () => {
    lastScrollAt = Date.now()
    pinned = Date.now() < glidingUntil || isPinnedToBottom(refs.transcript)
    syncJump()
  })

  /** Glide to the newest message and stay with it. */
  const glideToBottom = () => {
    pinned = true
    glidingUntil = Date.now() + 600
    refs.transcript.scrollTo({ top: refs.transcript.scrollHeight, behavior: 'smooth' })
  }
  /**
   * Whether the reply still streaming in shows on screen: its last block
   * of text (or an open thought's) between the header and the chat box.
   *
   * @returns {boolean}
   */
  const streamingInView = () => {
    if (state.status !== 'streaming') return false
    const row = [...refs.transcript.querySelectorAll('.message, .activity-wrap')].at(-1)
    if (row === undefined) return false
    const growing = [...row.querySelectorAll(STREAMING_BLOCK)].at(-1) ?? row
    return seesStreaming(growing.getBoundingClientRect(), {
      top: refs.header.getBoundingClientRect().bottom,
      bottom: refs.composer.getBoundingClientRect().top,
    })
  }
  // While the reader's finger is on the transcript — dragging, or a fling
  // still settling — nothing may scroll it programmatically: the hand owns
  // the scroll until it is off and the momentum has died. If it comes to
  // rest with the reply still streaming in on screen, the chat follows it.
  const releaseHold = () => {
    if (settleTimer !== 0) return
    settleTimer = window.setInterval(() => {
      if (Date.now() - lastScrollAt < 300) return
      clearInterval(settleTimer)
      settleTimer = 0
      holding = false
      if (!pinned && state.textPick === null && streamingInView()) glideToBottom()
      else refs.transcript.scrollTop = keepPinned(refs.transcript, followsBottom(), holding)
      syncJump()
    }, 100)
  }
  refs.transcript.addEventListener(
    'touchstart',
    () => {
      clearInterval(settleTimer)
      settleTimer = 0
      holding = true
      transcriptHeld = true
    },
    { passive: true },
  )
  refs.transcript.addEventListener(
    'touchend',
    (event) => {
      transcriptHeld = event.touches.length > 0
      if (transcriptHeld) return
      releaseHold()
      // flush what the freeze held back
      apply(state)
    },
    { passive: true },
  )
  refs.transcript.addEventListener(
    'touchcancel',
    (event) => {
      transcriptHeld = event.touches.length > 0
      releaseHold()
      apply(state)
    },
    { passive: true },
  )
  refs.jumpButton.addEventListener('click', () => {
    haptic('press')
    glideToBottom()
  })
  /**
   * The sent photo under a touch, with its message row.
   *
   * @param {EventTarget | null} target
   * @returns {{ kind: 'photo', index: number, photo: number } | null}
   */
  const photoTargetOf = (target) => {
    if (!(target instanceof Element)) return null
    const photo = target.closest('.transcript [data-photo]')
    const row = photo?.closest('[data-segment]')
    if (photo === null || row === null || row === undefined) return null
    return {
      kind: 'photo',
      index: Number(row.getAttribute('data-segment')),
      photo: Number(photo.getAttribute('data-photo')),
    }
  }

  /**
   * The long-press target under a touch: a sent photo, a message row in the transcript or
   * a chat in the drawer or the search sheet; null elsewhere.
   *
   * @param {EventTarget | null} target
   * @returns {PressTarget | null}
   */
  const pressTargetOf = (target) => {
    if (!(target instanceof Element)) return null
    const photo = photoTargetOf(target)
    if (photo !== null) return photo
    const thought = target.closest('.transcript .thinking-text')
    if (thought !== null) {
      const key = thought.closest('[data-toggle]')?.getAttribute('data-toggle') ?? ''
      const match = /^a(\d+):(\d+)$/.exec(key)
      if (match === null) return null
      return { kind: 'thought', segment: Number(match[1]), step: Number(match[2]) }
    }
    const card = target.closest('.transcript .shell-run')
    if (card !== null) {
      // the command's own line carries its key: `c<row>:<step>` inside an activity row, `s<row>` for the user's own
      const row = card.closest('[data-segment]')
      if (row === null) return null
      const key = card.querySelector('.shell-command')?.getAttribute('data-toggle') ?? ''
      const step = /^c\d+:(\d+)$/.exec(key)
      return {
        kind: 'command',
        segment: Number(row.getAttribute('data-segment')),
        step: step === null ? null : Number(step[1]),
      }
    }
    const message = target.closest('.transcript [data-segment]')
    if (message !== null) {
      return { kind: 'segment', index: Number(message.getAttribute('data-segment')) }
    }
    const trashed = target.closest('.trash-results [data-id]')
    if (trashed !== null) return { kind: 'trashed', id: trashed.getAttribute('data-id') ?? '' }
    const recent = target.closest('.recents [data-id], .search-results [data-id]')
    if (recent !== null) return { kind: 'recent', id: recent.getAttribute('data-id') ?? '' }
    return null
  }

  /** Where the finger went down for the current long press. */
  let pressPoint = { x: 0, y: 0 }

  /** A long press fired on message text, waiting for its drag to start picking. */
  /** @type {{ x: number, y: number } | null} */
  let armedPick = null

  /**
   * Start picking on the word under a point of the chat.
   *
   * @param {number} x
   * @param {number} y
   * @returns {boolean} false when no message text is there
   */
  const startPickAt = (x, y) => {
    const map = buildTextMap(refs.transcript)
    const offset = offsetFromPoint(map, x, y)
    const pick = offset === null ? null : wordAt(map.text, offset)
    if (pick === null) return false
    apply(startTextPick(state, pick))
    // once the strip is laid out, lift the picked word clear of it
    requestAnimationFrame(() =>
      requestAnimationFrame(() => revealPickEnd(buildTextMap(refs.transcript), pick)),
    )
    return true
  }

  /**
   * Scroll the chat just enough to keep the moving end a line clear of the
   * header and the selection strip.
   *
   * @param {import('./textmap.js').TextMap} map
   * @param {import('./textpick.js').Pick} pick
   */
  const revealPickEnd = (map, pick) => {
    const rect = caretRect(map, pick.moving === 'end' ? pick.to : pick.from, pick.moving)
    if (rect === null) return
    const top = refs.header.getBoundingClientRect().bottom + rect.height
    const bottom = refs.pickStrip.getBoundingClientRect().top - rect.height
    if (rect.bottom > bottom) refs.transcript.scrollTop += rect.bottom - bottom
    else if (rect.top < top) refs.transcript.scrollTop -= top - rect.top
  }

  /** @type {Record<import('./textpick.js').Boundary, number>} */
  const firmness = { char: 0, word: 1, sentence: 2, paragraph: 3 }
  /**
   * @param {import('./textpick.js').Boundary | null} a
   * @param {import('./textpick.js').Boundary | null} b
   * @returns {import('./textpick.js').Boundary | null}
   */
  const firmer = (a, b) => (a === null ? b : b === null || firmness[a] >= firmness[b] ? a : b)

  /**
   * Move the pick's moving end by whole lines, keeping its column.
   *
   * @param {import('./textmap.js').TextMap} map
   * @param {import('./textpick.js').Pick} start
   * @param {number} lines down positive
   * @returns {{ pick: import('./textpick.js').Pick, crossed: import('./textpick.js').Boundary | null }}
   */
  const moveLines = (map, start, lines) => {
    let pick = start
    /** @type {import('./textpick.js').Boundary | null} */
    let crossed = null
    for (let step = 0; step < Math.abs(lines); step++) {
      const at = pick.moving === 'end' ? pick.to : pick.from
      const caret = caretRect(map, at, pick.moving)
      if (caret === null) break
      const column = pick.moving === 'end' ? caret.right : caret.left
      const target = lineOffset(map, at, lines > 0 ? 1 : -1, column)
      if (target === null) break
      const next = jumpTo(map.text, pick, target)
      const landed = next.moving === 'end' ? next.to : next.from
      if (landed === at && next.moving === pick.moving) break
      crossed = firmer(crossed, boundaryOf(map.text, at, landed))
      pick = next
    }
    return { pick, crossed }
  }

  const trackpad = createTrackpad({ tiers: PICK_TIERS, linePx: PICK_LINE_PX })
  /** @type {import('./textmap.js').TextMap | null} the chat's text for the slide in progress */
  let slideMap = null
  /**
   * The pick before each step of the slide in progress, oldest first: the
   * trackpad retraces steps by handing back how many to undo.
   *
   * @type {import('./textpick.js').Pick[]}
   */
  let slidePicks = []
  /**
   * In visual mode the whole chat is the trackpad: a drag anywhere moves
   * the pick's moving end (a tap still jumps, through the click handler).
   * A slide begins at the touch's start, or mid-touch when a long press
   * has just started picking, so press-and-drag is one gesture. Native
   * scrolling is held off; the view follows the end instead.
   *
   * @param {Touch} touch
   * @param {number} at the event's timestamp
   */
  const beginSlide = (touch, at) => {
    slideMap = buildTextMap(refs.transcript)
    slidePicks = []
    trackpad.begin(touch.clientX, touch.clientY, at)
  }
  /**
   * Undo the slide's latest steps, back to the pick before them.
   *
   * @param {import('./textmap.js').TextMap} map
   * @param {import('./textpick.js').Pick} pick the pick now
   * @param {number} steps
   * @returns {{ pick: import('./textpick.js').Pick, crossed: import('./textpick.js').Boundary | null }}
   */
  const retrace = (map, pick, steps) => {
    const kept = Math.max(0, slidePicks.length - steps)
    const earlier = slidePicks[kept] ?? pick
    slidePicks.length = kept
    const from = pick.moving === 'end' ? pick.to : pick.from
    const to = earlier.moving === 'end' ? earlier.to : earlier.from
    return { pick: earlier, crossed: from === to ? null : boundaryOf(map.text, from, to) }
  }
  /**
   * Move the pick along with a sliding touch, on the transcript or on
   * the pick strip.
   *
   * @param {Touch} touch
   * @param {number} at the event's timestamp
   * @returns {boolean} whether the touch moved the pick (a drag, not a tap)
   */
  const slideMove = (touch, at) => {
    if (slideMap === null) beginSlide(touch, at)
    const map = /** @type {import('./textmap.js').TextMap} */ (slideMap)
    const picking = state.textPick
    if (picking === null) return false
    const motion = trackpad.move(touch.clientX, touch.clientY, at)
    let { pick, crossed } = retrace(map, picking, motion.back)
    for (let line = 0; line < Math.abs(motion.lines); line++) {
      slidePicks.push(pick)
      const next = moveLines(map, pick, Math.sign(motion.lines))
      pick = next.pick
      crossed = firmer(crossed, next.crossed)
    }
    for (let step = 0; step < Math.abs(motion.steps); step++) {
      slidePicks.push(pick)
      const next = moveBy(map.text, pick, Math.sign(motion.steps), motion.size)
      pick = next.pick
      crossed = firmer(crossed, next.crossed)
    }
    showSlide(map, pick, crossed)
    return motion.back > 0 || motion.steps !== 0 || motion.lines !== 0
  }
  refs.transcript.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0]
      if (touch === undefined || state.textPick === null || event.touches.length > 1) return
      beginSlide(touch, event.timeStamp)
    },
    { passive: true },
  )
  refs.transcript.addEventListener(
    'touchmove',
    (event) => {
      const touch = event.touches[0]
      if (touch === undefined || event.touches.length > 1) return
      if (state.textPick === null) {
        // a pick armed by a long press starts as the finger moves
        const armed = armedPick
        if (armed === null) return
        armedPick = null
        if (!startPickAt(armed.x, armed.y)) return
      }
      event.preventDefault()
      slideMove(touch, event.timeStamp)
    },
    { passive: false },
  )
  /**
   * Show where a slide moved the pick, with the haptic for the firmest boundary it crossed.
   *
   * @param {import('./textmap.js').TextMap} map
   * @param {import('./textpick.js').Pick} pick
   * @param {import('./textpick.js').Boundary | null} crossed null when the end did not move
   */
  const showSlide = (map, pick, crossed) => {
    if (crossed === null) return
    haptic(crossed)
    apply(setTextPick(state, pick))
    revealPickEnd(map, pick)
  }
  /** @param {Event} event */
  const endSlide = (event) => {
    const back = trackpad.end(event.timeStamp)
    if (slideMap !== null && state.textPick !== null && back > 0) {
      const { pick, crossed } = retrace(slideMap, state.textPick, back)
      showSlide(slideMap, pick, crossed)
    }
    slideMap = null
    slidePicks = []
  }
  refs.transcript.addEventListener('touchend', endSlide)
  refs.transcript.addEventListener('touchcancel', endSlide)

  /** Whether the strip touch in progress has dragged: its lift is no tap. */
  let stripMoved = false
  // The pick strip is a trackpad too: a drag on it moves the pick's moving
  // end, exactly like a drag on the transcript; taps still hit the buttons.
  refs.pickStrip.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0]
      if (touch === undefined || state.textPick === null || event.touches.length > 1) return
      stripMoved = false
      beginSlide(touch, event.timeStamp)
    },
    { passive: true },
  )
  refs.pickStrip.addEventListener(
    'touchmove',
    (event) => {
      const touch = event.touches[0]
      if (touch === undefined || state.textPick === null) return
      event.preventDefault()
      if (slideMove(touch, event.timeStamp)) stripMoved = true
    },
    { passive: false },
  )
  refs.pickStrip.addEventListener('touchend', endSlide)
  refs.pickStrip.addEventListener('touchcancel', endSlide)
  refs.pickStrip.addEventListener(
    'click',
    (event) => {
      if (!stripMoved) return
      stripMoved = false
      event.preventDefault()
      event.stopPropagation()
    },
    true,
  )

  refs.pickSwap.addEventListener('click', () => {
    if (state.textPick === null) return
    haptic('word')
    apply(setTextPick(state, swapEnds(buildTextMap(refs.transcript).text, state.textPick)))
  })
  /**
   * Copy text and stop picking.
   *
   * @param {string} text
   */
  const copyAndFinish = async (text) => {
    haptic('confirm')
    apply(endTextPick(state))
    try {
      await copyText(text)
    } catch {
      apply(fail(state, 'copy failed: clipboard unavailable'))
    }
  }
  /**
   * The picked text as it copies: markdown when the pick reaches over a
   * code block, photo, table or document, plain text otherwise.
   *
   * @param {import('./textpick.js').Pick} pick
   * @param {{ refer?: boolean }} [placing] `refer`, for Ask pi: photos and
   *   documents as references to where they were sent in this chat
   * @returns {string}
   */
  const pickedCopy = (pick, placing) => {
    const map = buildTextMap(refs.transcript)
    return pickedMarkdown(map, pick.from, pick.to, placing) ?? pickedText(map.text, pick)
  }
  refs.pickCopy.addEventListener('click', () => {
    if (state.textPick === null) return
    copyAndFinish(pickedCopy(state.textPick))
  })
  refs.pickAsk.addEventListener('click', () => {
    if (state.textPick === null) return
    const quote = asQuote(pickedCopy(state.textPick, { refer: true }))
    const draft = refs.textarea.value
    refs.textarea.value = draft.trim() === '' ? quote : `${draft.trimEnd()}\n\n${quote}`
    haptic('confirm')
    apply(endTextPick(state))
    // the render that uncovers the composer waits for the next frame; a hidden field takes no focus
    refs.composer.classList.remove('covered')
    refs.textarea.dispatchEvent(new Event('input', { bubbles: true }))
    refs.textarea.focus()
    refs.textarea.setSelectionRange(refs.textarea.value.length, refs.textarea.value.length)
  })
  // While picking, a clean tap in the chat moves the end to the tapped word,
  // and one off the text ends picking; the lift of a slide, of a long press
  // or of a resting finger is no tap. Nothing under the tap (links,
  // buttons, disclosures) acts.
  refs.transcript.addEventListener(
    'click',
    (event) => {
      const picking = state.textPick
      if (picking === null) return
      event.preventDefault()
      event.stopPropagation()
      if (!press.takeClick() || !trackpad.tapped()) return
      const map = buildTextMap(refs.transcript)
      const onText = event.target instanceof Element && event.target.closest(PICKABLE) !== null
      const offset = onText ? offsetFromPoint(map, event.clientX, event.clientY) : null
      if (offset === null) return apply(endTextPick(state))
      haptic('word')
      apply(setTextPick(state, jumpTo(map.text, picking, offset)))
    },
    true,
  )

  /** Whether a long press fired during the touch in progress: its drag is never the drawer's. */
  let pressedThisTouch = false
  const press = createLongPress({
    slop: 10,
    delayOf: (/** @type {PressTarget} */ target) =>
      target.kind === 'segment' ? PICK_PRESS_MS : PRESS_MS,
    schedule: (task, ms) => window.setTimeout(task, ms),
    cancel: (id) => window.clearTimeout(id),
    onPress: (/** @type {PressTarget} */ target) => {
      pressedThisTouch = true
      if (target.kind === 'trashed') {
        const next =
          state.trash.picked !== null
            ? toggleTrashedPick(state, target.id)
            : openTrashedMenu(state, target.id)
        if (next === state) return
        haptic('press')
        return apply(next)
      }
      if (target.kind === 'thought') {
        const segment = segments(state.turns)[target.segment]
        const step = segment?.kind === 'activity' ? segment.steps[target.step] : undefined
        if (step === undefined || step.type !== 'thinking') return
        haptic('confirm')
        copyText(step.text).then(
          () => {},
          () => apply(fail(state, 'copy failed: clipboard unavailable')),
        )
        return
      }
      if (target.kind === 'command') {
        const segment = segments(state.turns)[target.segment]
        if (segment === undefined) return
        const text = commandCopy(segment, target.step)
        if (text === null) return
        haptic('confirm')
        copyText(text).then(
          () => {},
          () => apply(fail(state, 'copy failed: clipboard unavailable')),
        )
        return
      }
      if (target.kind === 'segment') {
        // a static hold only arms picking; the drag that follows starts it
        if (state.textPick === null) {
          armedPick = { ...pressPoint }
          haptic('press')
        }
        return
      }
      const recent = target.kind === 'recent' ? findChat(state, target.id) : undefined
      const next =
        target.kind === 'photo'
          ? openMessagePhoto(state, target.index, target.photo)
          : recent === undefined
            ? state
            : state.search.picked !== null
              ? togglePicked(state, recent.id)
              : openRecentMenu(state, recent)
      if (next === state) return
      haptic('press')
      apply(next)
    },
  })
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!event.isPrimary || event.button !== 0) return
      pressedThisTouch = false
      pressPoint = { x: event.clientX, y: event.clientY }
      press.down(pressTargetOf(event.target), event.clientX, event.clientY)
    },
    { capture: true },
  )
  document.addEventListener('pointermove', (event) => press.move(event.clientX, event.clientY), {
    passive: true,
  })
  document.addEventListener('pointerup', () => {
    press.up()
    armedPick = null
  })
  document.addEventListener('pointercancel', () => {
    press.up()
    armedPick = null
  })
  document.addEventListener('contextmenu', (event) => {
    if (pressTargetOf(event.target) !== null) event.preventDefault()
  })

  const drawerDrag = createDrawerDrag()
  /** @type {'closed' | 'open' | null} */
  let drawerDragFrom = null
  /** @type {{ width: number } | null} */
  let drawerHeld = null
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let drawerLetGo

  /**
   * Whether a touch on `target` may drag the drawer, and from which state: not while an overlay
   * sits above the drawer, not in the text field being typed in, and not on content scrolled
   * sideways, which a rightward drag scrolls back first.
   *
   * @param {EventTarget | null} target
   * @returns {'closed' | 'open' | null}
   */
  const drawerDragOn = (target) => {
    if (overlayAboveDrawer(state)) return null
    if (state.drawerOpen) return 'open'
    if (!(target instanceof Element)) return 'closed'
    if (target === document.activeElement && target.matches('textarea, input')) return null
    for (
      let node = /** @type {Element | null} */ (target);
      node !== null;
      node = node.parentElement
    ) {
      if (node.scrollLeft > 0) return null
    }
    return 'closed'
  }

  /**
   * Takes the drawer and scrim from their animations into the finger's hands, opening a closed
   * drawer first so it is on screen to measure and to follow the finger in.
   *
   * @returns {{ width: number }}
   */
  const holdDrawer = () => {
    clearTimeout(drawerLetGo)
    for (const pane of [refs.drawerPane, refs.scrim]) {
      pane.classList.add('held')
      pane.style.transition = 'none'
    }
    if (!state.drawerOpen) {
      apply(openDrawer(state))
      refreshRecents()
      refs.drawerPane.hidden = false
      refs.scrim.hidden = false
    }
    return { width: refs.drawerPane.offsetWidth }
  }

  /**
   * @param {number} shown px of the drawer's width on screen
   * @param {number} width the drawer's full width
   */
  const placeDrawer = (shown, width) => {
    refs.drawerPane.style.transform = `translateX(${shown - width}px)`
    refs.scrim.style.opacity = String(shown / width)
  }

  /** @type {Event | null} */
  let drawerEventSeen = null
  /**
   * Runs a drawer handler once per event. Handlers sit on the document and on the element the
   * touch began on: a render may take that element out of the page mid-touch, and its later
   * events then reach only the element itself.
   *
   * @param {(event: TouchEvent) => void} handler
   * @returns {(event: TouchEvent) => void}
   */
  const oncePerEvent = (handler) => (event) => {
    if (event === drawerEventSeen) return
    drawerEventSeen = event
    handler(event)
  }

  const moveDrawer = oncePerEvent((event) => {
    const touch = event.touches[0]
    if (touch === undefined) return
    const travel = drawerDrag.move(touch.clientX, touch.clientY, event.timeStamp)
    if (travel === null) return
    if (drawerHeld === null && (pressedThisTouch || state.textPick !== null)) return
    if (event.cancelable) event.preventDefault()
    drawerHeld ??= holdDrawer()
    const { width } = drawerHeld
    const moved = Math.min(travel, width)
    placeDrawer(drawerDragFrom === 'closed' ? moved : width - moved, width)
  })

  const releaseDrawer = oncePerEvent((event) => {
    if (event.touches.length > 0) return
    const held = drawerHeld
    drawerHeld = null
    const outcome = drawerDrag.end(held?.width ?? 0, event.timeStamp)
    if (held === null) return
    if (outcome === 'open') {
      const settle = 'var(--dur-enter) var(--ease-enter)'
      refs.drawerPane.style.transition = `transform ${settle}`
      refs.scrim.style.transition = `opacity ${settle}`
      refs.drawerPane.style.transform = ''
      refs.scrim.style.opacity = ''
      return
    }
    apply(closeDrawer(state))
    drawerLetGo = setTimeout(() => {
      for (const pane of [refs.drawerPane, refs.scrim]) {
        pane.style.transition = ''
        pane.style.transform = ''
        pane.style.opacity = ''
      }
    }, 400)
  })

  /** @type {EventTarget | null} */
  let touchTarget = null
  document.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0]
      if (touch === undefined || drawerHeld !== null) return
      if (event.target !== touchTarget && event.target !== null) {
        touchTarget?.removeEventListener('touchmove', /** @type {EventListener} */ (moveDrawer))
        touchTarget?.removeEventListener('touchend', /** @type {EventListener} */ (releaseDrawer))
        touchTarget?.removeEventListener(
          'touchcancel',
          /** @type {EventListener} */ (releaseDrawer),
        )
        touchTarget = event.target
        touchTarget.addEventListener('touchmove', /** @type {EventListener} */ (moveDrawer), {
          passive: false,
        })
        touchTarget.addEventListener('touchend', /** @type {EventListener} */ (releaseDrawer))
        touchTarget.addEventListener('touchcancel', /** @type {EventListener} */ (releaseDrawer))
      }
      drawerDragFrom = event.touches.length === 1 ? drawerDragOn(event.target) : null
      drawerDrag.begin(touch.clientX, touch.clientY, event.timeStamp, drawerDragFrom)
    },
    { passive: true, capture: true },
  )
  document.addEventListener('touchmove', moveDrawer, { passive: false })
  document.addEventListener('touchend', releaseDrawer)
  document.addEventListener('touchcancel', releaseDrawer)

  /**
   * Whether a touch on `target` lands in something that scrolls sideways
   * (a code block, a table, command output): its sideways strokes scroll
   * it, never switch tabs.
   *
   * @param {EventTarget | null} target
   * @returns {boolean}
   */
  const scrollsSideways = (target) => {
    for (
      let node = target instanceof Element ? target : null;
      node !== null;
      node = node.parentElement
    ) {
      const overflow = getComputedStyle(node).overflowX
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollWidth > node.clientWidth) {
        return true
      }
    }
    return false
  }

  /** @type {{ x: number, y: number, t: number } | null} */
  let swipeStart = null
  document.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0]
      const typing = event.target instanceof Element && event.target.matches('textarea, input')
      swipeStart =
        event.touches.length === 1 &&
        touch !== undefined &&
        !typing &&
        !tabSwipeBlocked(state) &&
        !scrollsSideways(event.target)
          ? { x: touch.clientX, y: touch.clientY, t: event.timeStamp }
          : null
    },
    { passive: true, capture: true },
  )
  document.addEventListener('touchend', (event) => {
    const start = swipeStart
    swipeStart = null
    const touch = event.changedTouches[0]
    if (start === null || touch === undefined || pressedThisTouch || tabSwipeBlocked(state)) return
    const direction = swipeDirection(
      touch.clientX - start.x,
      touch.clientY - start.y,
      event.timeStamp - start.t,
    )
    const tab = direction === null ? null : tabAfter(activeTab(state), direction)
    if (tab !== null) goToTab(tab)
  })

  /**
   * Delete chats one by one, forget those that went, and report any that
   * could not be deleted (a chat mid-run is refused).
   *
   * @param {string[]} ids
   */
  const deleteChats = async (ids) => {
    haptic('confirm')
    /** @type {string[]} */
    const deleted = []
    /** @type {string[]} */
    const failures = []
    for (const id of ids) {
      try {
        await deleteSession(id)
        deleted.push(id)
      } catch (error) {
        failures.push(String(error))
      }
    }
    if (state.sessionId !== null && deleted.includes(state.sessionId)) detach()
    const next = forgetSessions(state, deleted)
    apply(
      failures.length === 0
        ? next
        : fail(next, `delete: ${failures.length} of ${ids.length} failed (${failures[0]})`),
    )
  }

  /**
   * Restore deleted chats one by one, drop those that came back from the
   * trash list, and report any that could not be restored.
   *
   * @param {string[]} ids
   */
  const restoreChats = async (ids) => {
    haptic('confirm')
    /** @type {string[]} */
    const restored = []
    /** @type {string[]} */
    const failures = []
    for (const id of ids) {
      try {
        await restoreSession(id)
        restored.push(id)
      } catch (error) {
        failures.push(String(error))
      }
    }
    apply((current) => {
      const next = forgetTrashed(current, restored)
      return failures.length === 0
        ? next
        : fail(next, `restore: ${failures.length} of ${ids.length} failed (${failures[0]})`)
    })
    refreshRecents()
  }

  refs.contextSheet.addEventListener('click', async (event) => {
    const actionEl = /** @type {HTMLElement} */ (event.target).closest('[data-action]')
    const menu = state.contextMenu
    if (actionEl === null || menu === null) return
    const action = actionEl.getAttribute('data-action')
    if (action === 'cancel') return apply(closeContextMenu(state))
    if (action === 'delete') return apply(confirmDelete(state))
    if (action === 'pick' && menu.kind === 'recent') return apply(pickChat(state, menu.id))
    if (action === 'confirm-delete' && menu.kind === 'chats') return deleteChats(menu.ids)
    if (action === 'restore' && menu.kind === 'trashed') return restoreChats([menu.id])
    if (action === 'pick-trashed' && menu.kind === 'trashed')
      return apply(pickTrashed(state, menu.id))
    if (action === 'confirm-delete' && menu.kind === 'recent') {
      haptic('confirm')
      try {
        await deleteSession(menu.id)
        if (state.sessionId === menu.id) detach()
        apply(forgetSession(state, menu.id))
      } catch (error) {
        apply(fail(closeContextMenu(state), `delete: ${String(error)}`))
      }
    }
  })

  /**
   * Whether a touch on `target` may drag its sheet: nothing between it and
   * the panel is scrolled away from the top.
   *
   * @param {Element} target
   * @param {Element} panel
   * @returns {boolean}
   */
  const atTop = (target, panel) => {
    for (
      let node = /** @type {Element | null} */ (target);
      node !== null;
      node = node.parentElement
    ) {
      if (node.scrollTop > 0) return false
      if (node === panel) return true
    }
    return true
  }

  const sheetDrag = createSheetDrag()
  /** @type {{ sheet: HTMLElement, panel: HTMLElement } | null} */
  let dragged = null
  for (const sheet of [
    refs.modelSheet,
    refs.menuSheet,
    refs.pickerSheet,
    refs.usageSheet,
    refs.contextSheet,
    refs.voiceSheet,
  ]) {
    const panel = /** @type {HTMLElement} */ (sheet.querySelector('.sheet-panel'))
    sheet.addEventListener(
      'touchstart',
      (event) => {
        const touch = event.touches[0]
        const target = event.target instanceof Element ? event.target : null
        const onPanel = event.touches.length === 1 && target !== null && panel.contains(target)
        dragged = onPanel ? { sheet, panel } : null
        if (touch !== undefined) {
          sheetDrag.begin(
            touch.clientX,
            touch.clientY,
            event.timeStamp,
            onPanel && atTop(target, panel),
          )
        }
      },
      { passive: true },
    )
    sheet.addEventListener(
      'touchmove',
      (event) => {
        const touch = event.touches[0]
        if (dragged === null || touch === undefined) return
        const offset = sheetDrag.move(touch.clientX, touch.clientY, event.timeStamp)
        if (offset === null) return
        event.preventDefault()
        panel.style.transition = 'none'
        panel.style.transform = `translateY(${offset}px)`
        sheet.style.backgroundColor = `rgb(0 0 0 / ${0.6 * Math.max(0, 1 - offset / panel.offsetHeight)})`
      },
      { passive: false },
    )
    const release = () => {
      if (dragged === null) return
      dragged = null
      const outcome = sheetDrag.end(panel.offsetHeight)
      if (outcome === 'dismiss') {
        apply(dismissTop(state))
        setTimeout(() => {
          panel.style.transform = ''
          panel.style.transition = ''
          sheet.style.backgroundColor = ''
        }, 400)
      } else if (outcome === 'restore') {
        panel.style.transition = 'transform 200ms var(--ease-standard)'
        panel.style.transform = ''
        sheet.style.backgroundColor = ''
        setTimeout(() => {
          panel.style.transition = ''
        }, 220)
      }
    }
    sheet.addEventListener('touchend', release)
    sheet.addEventListener('touchcancel', release)
  }

  const photoGesture = createPhotoGesture()
  /** @type {import('./state.js').PhotoPreview | null} */
  let gestureLaidOut = null

  /** @returns {HTMLImageElement | null} the preview's shown photo */
  const shownPhoto = () =>
    refs.previewTrack.children[state.preview?.index ?? 0]?.querySelector('img') ?? null

  /** Lay the gesture out over the shown photo when the preview shows another. */
  const layOutGesture = () => {
    const preview = state.preview
    if (preview === null) return
    if (gestureLaidOut?.photos === preview.photos && gestureLaidOut.index === preview.index) return
    gestureLaidOut = preview
    for (const photo of refs.previewTrack.querySelectorAll('img')) photo.style.transform = ''
    const viewport = { width: refs.preview.clientWidth, height: refs.preview.clientHeight }
    const photo = shownPhoto()
    photoGesture.layout(
      viewport,
      {
        width: photo?.naturalWidth || viewport.width,
        height: photo?.naturalHeight || viewport.height,
      },
      preview.index,
      preview.photos.length,
    )
  }

  /** Pending chrome toggle: waits out the double-tap window, may never fire. */
  let chromeTimer = 0

  /**
   * Hide or show the status bar for the photo viewer; silent in a plain browser.
   *
   * @param {boolean} on
   */
  const immersive = (on) =>
    inBench
      ? undefined
      : /** @type {{ PiChatShell?: { immersive?: (on: boolean) => void } }} */ (
          /** @type {unknown} */ (window)
        ).PiChatShell?.immersive?.(on)

  /** @param {import('./photogesture.js').Frame} frame */
  const paintPreview = (frame) => {
    refs.previewTrack.style.setProperty('--drag-x', `${frame.dragX}px`)
    refs.previewTrack.style.setProperty('--drag-y', `${frame.dragY}px`)
    const fade = Math.min(1, frame.dragY / Math.max(1, refs.preview.clientHeight / 2))
    refs.preview.style.setProperty('--dismiss', String(fade))
    const photo = shownPhoto()
    if (photo === null) return
    photo.style.transform =
      frame.scale === 1 && frame.x === 0 && frame.y === 0
        ? ''
        : `translate(${frame.x}px, ${frame.y}px) scale(${frame.scale})`
  }

  /** @param {TouchList} touches */
  const touchPoints = (touches) => [...touches].map((t) => ({ x: t.clientX, y: t.clientY }))

  const closePhotoPreview = () => {
    clearTimeout(chromeTimer)
    gestureLaidOut = null
    apply(closePreview(state))
    setTimeout(() => {
      if (state.preview !== null) return
      refs.previewTrack.style.removeProperty('--drag-x')
      refs.previewTrack.style.removeProperty('--drag-y')
      refs.preview.style.removeProperty('--dismiss')
    }, 400)
  }

  refs.previewClose.addEventListener('click', closePhotoPreview)

  refs.viewerClose.addEventListener('click', () => apply(closeViewer(state)))
  refs.preview.addEventListener('contextmenu', (event) => event.preventDefault())
  refs.preview.addEventListener('touchstart', (event) => {
    if (/** @type {Element} */ (event.target).closest('button') !== null) return
    layOutGesture()
    refs.preview.classList.add('dragging')
    photoGesture.down(touchPoints(event.touches), event.timeStamp)
  })
  refs.preview.addEventListener(
    'touchmove',
    (event) => {
      if (!refs.preview.classList.contains('dragging')) return
      event.preventDefault()
      paintPreview(photoGesture.move(touchPoints(event.touches), event.timeStamp))
    },
    { passive: false },
  )
  /** @param {TouchEvent} event */
  const releasePreview = (event) => {
    if (!refs.preview.classList.contains('dragging')) return
    const { frame, outcome, tap } = photoGesture.up(touchPoints(event.touches), event.timeStamp)
    if (event.touches.length > 0) return paintPreview(frame)
    refs.preview.classList.remove('dragging')
    const index = state.preview?.index ?? 0
    if (outcome === 'dismiss') {
      paintPreview({ ...frame, dragY: refs.preview.clientHeight })
      // the slide must land before the layer closes, or the fade cuts it short
      return setTimeout(closePhotoPreview, 320)
    }
    if (outcome === 'next') apply(showPreviewPhoto(state, index + 1))
    if (outcome === 'previous') apply(showPreviewPhoto(state, index - 1))
    if (tap !== false) {
      clearTimeout(chromeTimer)
      // a tap toggles the chrome and the status bar, like any photo viewer;
      // wait out the double-tap window so zooming does not blink the chrome
      if (tap === 'single') {
        chromeTimer = window.setTimeout(() => {
          const bare = refs.preview.classList.toggle('bare')
          immersive(bare)
        }, 300)
      }
    }
    paintPreview(frame)
  }
  refs.preview.addEventListener('touchend', releasePreview)
  refs.preview.addEventListener('touchcancel', releasePreview)

  /** Back from the app shell: closes the topmost overlay, if any. */
  Object.assign(window, {
    piChatBack: () => {
      const up = pickerBackPath(state)
      if (up !== null) {
        browse(up)
        return true
      }
      const next = dismissTop(state)
      if (next === state) return false
      apply(next)
      return true
    },
  })

  if (!inBench) {
    startCaptures(
      /** @type {{ PiChatShell?: import('./capture.js').CaptureShell }} */ (
        /** @type {unknown} */ (window)
      ).PiChatShell,
    )
  }

  new ResizeObserver(() => {
    refs.transcript.scrollTop = keepPinned(refs.transcript, followsBottom(), holding)
    syncJump()
  }).observe(refs.transcript)

  /**
   * The composer floats over the chat, so the transcript keeps its last
   * message clear of it through `--composer-h`. Observed, not settled: the
   * height varies without bound (typed lines, attached photos, layout morphs).
   * Renders call it too: moving the composer from home into a chat may leave
   * its size, and so the observer, unchanged.
   */
  function fitComposerClearance() {
    if (refs.composer.parentElement !== refs.chatPane) return
    const height = `${refs.composer.getBoundingClientRect().height}px`
    if (refs.chatPane.style.getPropertyValue('--composer-h') === height) return
    refs.chatPane.style.setProperty('--composer-h', height)
    refs.transcript.scrollTop = keepPinned(refs.transcript, followsBottom(), holding)
    syncJump()
  }
  new ResizeObserver(fitComposerClearance).observe(refs.composer)

  /**
   * A transcript's rows keep growing after the render that built them:
   * photos decode, fonts swap in, blocks animate open. Observed, not
   * settled, since none of that has a known size; a following chat stays
   * at the bottom through all of it.
   */
  const rowsObserver = new ResizeObserver(() => {
    refs.transcript.scrollTop = keepPinned(refs.transcript, followsBottom(), holding)
    syncJump()
  })
  /** @type {import('./state.js').TranscriptInputs | null} */
  let observedBuild = null
  /** Watches the rows of a freshly built transcript. */
  function observeRows() {
    if (refs.transcriptBuilt.value === observedBuild) return
    observedBuild = refs.transcriptBuilt.value
    rowsObserver.disconnect()
    for (const row of refs.transcript.children) rowsObserver.observe(row)
  }

  const { home, workspaces, defaultPath } = await fetchWorkspaces()
  apply(setWorkspaces(state, workspaces, defaultPath, home))
  refreshRecents()
  fetchOutOfQuota(defaultPath).then(
    (out) => apply((current) => setOut(current, out)),
    (error) => console.warn('plan quota unavailable', error),
  )
  refreshVoice().then(() => {
    if (state.voice.settingUp) void followSetup()
  })
}

boot().catch((error) => {
  console.error('boot failed', error)
  const banner = document.querySelector('.banner')
  banner?.querySelector('.banner-text')?.replaceChildren(`boot failed: ${String(error)}`)
  banner?.classList.remove('hidden')
})
