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
  fetchDefaultModel,
  fetchDirs,
  fetchUsage,
  fetchModels,
  fetchRecent,
  fetchWorkspaces,
  openSession,
  searchSessions,
  sendPrompt,
  setSessionModel,
  setSessionThinking,
  uploadDocument,
} from './api.js'
import { greetingHolder } from './greeting.js'
import { createDrawerDrag } from './drawerdrag.js'
import { chatMedia, createPivotDrag, pivotAfter, swipeWays } from './pivots.js'
import { createFrameBatch } from './frame.js'
import { createClipboard } from './clipboard.js'
import { createHaptics } from './haptics.js'
import { keyboardDismissed } from './keyboard.js'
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
import { startCaptures } from './capture.js'
import { buildSkeleton, renderApp } from './render.js'
import {
  HEADER_HOLD_MS,
  headerAfterScroll,
  headerShown,
  isPinnedToBottom,
  isScrolledUnder,
  keepPinned,
  pinnedAfterRender,
  seesStreaming,
  showsJumpButton,
} from './scroll.js'
import {
  applyWire,
  backToHome,
  beginTurn,
  queueTurn,
  rankModels,
  restoredDraft,
  sendButtonMode,
  chooseModel,
  chooseThinking,
  clearError,
  closeContextMenu,
  closeDrawer,
  closeMenu,
  closeModels,
  closePreview,
  closeSearch,
  closeTrash,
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
  openModels,
  openPicker,
  openRecentMenu,
  openSearch,
  openTrash,
  overlayAboveDrawer,
  openTrashedMenu,
  setTrash,
  showPivot,
  photosBlocked,
  pickDirectory,
  removeAttachment,
  resumeSession,
  setDefaultModel,
  setDraft,
  setModelList,
  setPicker,
  setRecents,
  showMoreRecents,
  recentsToLoad,
  setSearchQuery,
  setSearchResults,
  setUsage,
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
import { checkDocument, formatSize } from './documents.js'
import { shrinkPhoto } from './photo-shrink.js'

/**
 * @typedef {import('./state.js').ChatState} ChatState
 * @typedef {{ kind: 'segment', index: number } | { kind: 'photo', index: number, photo: number }
 *   | { kind: 'recent', id: string } | { kind: 'trashed', id: string } | { kind: 'brand' }} PressTarget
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

/** How long a hold takes to start Visual mode: a little longer than other long presses, so it reads as meant. */
const PICK_PRESS_MS = 550

/** How long a hold takes on photos, chats and trashed chats. */
const PRESS_MS = 450

/** The blocks a streaming reply grows by: the last one is where its text is coming in. */
const STREAMING_BLOCK = 'p, li, pre, h1, h2, h3, h4, h5, h6, blockquote, tr, .msg-text'

/** How far a finger slides up or down on the visual mode trackpad per line. */
const PICK_LINE_PX = 22

const boot = async () => {
  const root = /** @type {HTMLElement | null} */ (document.querySelector('#app'))
  if (root === null) return
  if (new URLSearchParams(location.search).has('lab')) {
    const { bootLab } = await import('./lab.js')
    bootLab(root)
    return
  }
  const inBench = new URLSearchParams(location.search).has('bench')
  if (inBench) enterBench()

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
    refs.header.classList.toggle('raised', isScrolledUnder(refs.transcript))
  }
  const nextGreeting = greetingHolder()
  /** @type {import('./scroll.js').HeaderSize} */
  let headerSize = { size: 'large', run: 0 }
  let lastScrollTop = 0
  let wasStreaming = false
  /** @type {string | null} */
  let headerSession = null
  /** @type {import('./scroll.js').HeaderShown} */
  let headerOnScreen = { shown: 'large', target: 'large', since: 0 }
  let headerTimer = 0
  /** @param {'large' | 'compact'} size */
  const paintHeaderSize = (size) =>
    refs.header.classList.toggle('compact', state.view === 'chat' && size === 'compact')
  /**
   * Show the size the scrolling asks for once it has held or the scroll
   * has come to rest; until then, check back when the hold is up.
   *
   * @param {boolean} settled
   */
  const showHeaderSize = (settled) => {
    headerOnScreen = headerShown(headerOnScreen, headerSize.size, Date.now(), settled)
    paintHeaderSize(headerOnScreen.shown)
    clearTimeout(headerTimer)
    if (headerOnScreen.shown === headerOnScreen.target) return
    const waited = Date.now() - headerOnScreen.since
    headerTimer = window.setTimeout(() => showHeaderSize(false), HEADER_HOLD_MS - waited)
  }
  /**
   * The header's size for a render: large on opening a chat, compact when
   * a reply starts streaming, both at once; the reader's scrolling turns
   * it in between, once it settles.
   *
   * @param {import('./state.js').ChatState} next
   */
  const sizeHeader = (next) => {
    const streaming = next.status === 'streaming'
    /** @type {'large' | 'compact' | null} */
    let now = null
    if (next.sessionId !== headerSession) now = 'large'
    if (streaming && !wasStreaming) now = 'compact'
    headerSession = next.sessionId
    wasStreaming = streaming
    if (now !== null) {
      clearTimeout(headerTimer)
      headerSize = { size: now, run: 0 }
      headerOnScreen = { shown: now, target: now, since: Date.now() }
    }
    paintHeaderSize(headerOnScreen.shown)
  }

  const batch = createFrameBatch(
    (next) => {
      renderApp(refs, next, {
        pinned: pinned && next.textPick === null,
        holding,
        greeting: nextGreeting(next.view === 'home', new Date()),
        now: Date.now(),
      })
      sizeHeader(next)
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
   * began, and guards like `setUsage`'s session check evaluate against
   * the live session.
   *
   * @param {ChatState | ((state: ChatState) => ChatState)} next
   */
  const apply = (next) => {
    state = batch.push(next)
  }

  const fitTextarea = () => {
    refs.textarea.style.height = 'auto'
    refs.textarea.style.height = `${Math.min(refs.textarea.scrollHeight, 160)}px`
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

  /** @param {string} id */
  const refreshUsage = async (id) => {
    try {
      const usage = await fetchUsage(id)
      apply((current) => setUsage(current, id, usage))
    } catch {
      return
    }
  }

  /** @type {AbortController | null} */
  let attachment = null

  const detach = () => {
    attachment?.abort()
    attachment = null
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
      try {
        const settled = await attachStream(
          id,
          (event) => {
            if (attachment !== controller) return
            apply(
              event.type === 'error' ? fail(state, String(event.message)) : applyWire(state, event),
            )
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

  /** @param {string} text */
  const send = async (text) => {
    if (text.trim() === '' || state.sendWaiting) return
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
      if (state.sessionId === null) {
        const cwd = state.cwd ?? state.defaultWorkspace
        if (cwd === null) return
        const created = await createSession(
          cwd,
          state.model === null ? null : `${state.model.provider}/${state.model.id}`,
          state.thinking,
        )
        apply((current) => newSession(current, created.id, cwd, created.model ?? undefined))
      }
      const id = /** @type {string} */ (state.sessionId)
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

  /**
   * @param {import('./pivots.js').Pivot} pivot
   * @param {import('./pivots.js').PivotWay} [way]
   */
  const turnTo = (pivot, way = 'next') => {
    if (pivot === state.pivot) return
    apply(showPivot(state, pivot, way))
    if (pivot === 'usage' && state.sessionId !== null) refreshUsage(state.sessionId)
  }
  refs.pivotRow.addEventListener('click', (event) => {
    const name = /** @type {HTMLElement} */ (event.target).closest('[data-pivot]')
    if (name === null) return
    turnTo(/** @type {import('./pivots.js').Pivot} */ (name.getAttribute('data-pivot')))
  })
  refs.mediaPage.addEventListener('click', (event) => {
    const photo = /** @type {HTMLElement} */ (event.target).closest('[data-media-photo]')
    if (photo === null) return
    const index = Number(photo.getAttribute('data-media-photo'))
    apply(openPreview(state, chatMedia(state.turns).photos, index))
  })
  refs.artifactsPage.addEventListener('click', (event) => {
    const row = /** @type {HTMLElement} */ (event.target).closest('[data-artifact]')
    if (row === null) return
    apply(toggleExpanded(state, `artifact:${row.getAttribute('data-artifact') ?? ''}`))
  })

  /** @type {AbortController | null} */
  let searching = null
  const openSearchSheet = () => {
    refs.searchInput.value = ''
    apply(openSearch(state))
    requestAnimationFrame(() => requestAnimationFrame(() => refs.searchInput.focus()))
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
  refs.searchClose.addEventListener('click', () => apply(closeSearch(state)))

  refs.drawerTrash.addEventListener('click', async () => {
    apply(openTrash(state))
    try {
      const chats = await fetchTrash()
      apply((current) => setTrash(current, chats))
    } catch (error) {
      apply((current) => fail(current, `trash: ${String(error)}`))
    }
  })
  refs.trashList.addEventListener('click', (event) => {
    if (!press.takeClick()) return
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null) return
    const id = item.getAttribute('data-id') ?? ''
    apply(state.trash.picked !== null ? toggleTrashedPick(state, id) : openTrashedMenu(state, id))
  })
  refs.trashClose.addEventListener('click', () => apply(closeTrash(state)))
  refs.trashPickClose.addEventListener('click', () => apply(endTrashPicking(state)))
  refs.trashPickRestore.addEventListener('click', () => {
    if (state.trash.picked !== null) restoreChats(state.trash.picked)
  })
  refs.pickClose.addEventListener('click', () => apply(endPicking(state)))
  refs.pickDelete.addEventListener('click', () => apply(confirmDeletePicked(state)))

  refs.composer.addEventListener('submit', (event) => {
    event.preventDefault()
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
  let pageHeight = window.innerHeight
  window.addEventListener('resize', () => {
    const before = pageHeight
    pageHeight = window.innerHeight
    if (keyboardDismissed(before, pageHeight) && document.activeElement === refs.textarea) {
      refs.textarea.blur()
    }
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
  refs.menuModel.addEventListener('click', async () => {
    if (state.model === null) return
    apply(openModels(state))
    try {
      const models = await fetchModels()
      apply((current) => setModelList(current, rankModels(models)))
    } catch (error) {
      apply((current) => fail(closeModels(current), `models: ${String(error)}`))
    }
  })
  refs.modelList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-model-id]')
    if (item === null) return
    const id = item.getAttribute('data-model-id') ?? ''
    const picked = state.modelSheet.list.find((choice) => choice.model.id === id)
    if (picked === undefined) return
    if (state.sessionId === null) {
      apply(chooseModel(state, picked.model, picked.level))
      return
    }
    try {
      const model = await setSessionModel(
        state.sessionId,
        `${picked.model.provider}/${picked.model.id}`,
      )
      apply((current) => chooseModel(current, model, picked.level))
    } catch (error) {
      apply((current) => fail(closeModels(current), `model: ${String(error)}`))
      return
    }
    if (picked.level === '') return
    try {
      const applied = await setSessionThinking(
        /** @type {string} */ (state.sessionId),
        picked.level,
      )
      apply((current) => chooseThinking(current, applied))
    } catch (error) {
      apply((current) => fail(current, `effort: ${String(error)}`))
    }
  })
  refs.effortList.addEventListener('click', async (event) => {
    const chip = /** @type {HTMLElement} */ (event.target).closest('[data-level]')
    if (chip === null || state.sessionId === null) return
    const level = chip.getAttribute('data-level') ?? ''
    try {
      const applied = await setSessionThinking(state.sessionId, level)
      apply((current) => chooseThinking(current, applied))
    } catch (error) {
      apply((current) => fail(current, `effort: ${String(error)}`))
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
    const top = refs.transcript.scrollTop
    if (holding || top <= 0) {
      headerSize = headerAfterScroll(headerSize, top - lastScrollTop, top)
      showHeaderSize(false)
    }
    lastScrollTop = top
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
      showHeaderSize(true)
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
    },
    { passive: true },
  )
  refs.transcript.addEventListener(
    'touchend',
    (event) => {
      if (event.touches.length > 0) return
      releaseHold()
    },
    { passive: true },
  )
  refs.transcript.addEventListener('touchcancel', releaseHold, { passive: true })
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
   * The long-press target under a touch: a sent photo, a message row in the transcript,
   * a chat in the drawer or the search sheet, or the drawer's brand (the design lab);
   * null elsewhere.
   *
   * @param {EventTarget | null} target
   * @returns {PressTarget | null}
   */
  const pressTargetOf = (target) => {
    if (!(target instanceof Element)) return null
    const photo = photoTargetOf(target)
    if (photo !== null) return photo
    const message = target.closest('.transcript [data-segment]')
    if (message !== null) {
      return { kind: 'segment', index: Number(message.getAttribute('data-segment')) }
    }
    if (target.closest('.transcript .thinking-text') !== null) return { kind: 'segment', index: -1 }
    const trashed = target.closest('.trash-results [data-id]')
    if (trashed !== null) return { kind: 'trashed', id: trashed.getAttribute('data-id') ?? '' }
    const recent = target.closest('.recents [data-id], .search-results [data-id]')
    if (recent !== null) return { kind: 'recent', id: recent.getAttribute('data-id') ?? '' }
    if (target.closest('.drawer-brand') !== null) return { kind: 'brand' }
    return null
  }

  /** Where the finger went down for the current long press. */
  let pressPoint = { x: 0, y: 0 }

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
      const picking = state.textPick
      if (touch === undefined || picking === null) return
      event.preventDefault()
      if (slideMap === null) return beginSlide(touch, event.timeStamp)
      const map = slideMap
      const motion = trackpad.move(touch.clientX, touch.clientY, event.timeStamp)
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
      if (target.kind === 'brand') {
        haptic('press')
        location.assign('?lab')
        return
      }
      if (target.kind === 'trashed') {
        const next =
          state.trash.picked !== null
            ? toggleTrashedPick(state, target.id)
            : openTrashedMenu(state, target.id)
        if (next === state) return
        haptic('press')
        return apply(next)
      }
      if (target.kind === 'segment') {
        if (state.textPick === null && startPickAt(pressPoint.x, pressPoint.y)) haptic('press')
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
  document.addEventListener('pointerup', () => press.up())
  document.addEventListener('pointercancel', () => press.up())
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
    if (state.view === 'chat' && state.pivot !== 'chat') return null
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

  const pivotDrag = createPivotDrag()
  let pivotHeld = false

  /**
   * Which ways a touch on `target` may swipe the chat's pivots: none while
   * an overlay or the drawer is up, or in the text field being typed in;
   * on content that scrolls sideways, not the way it can still scroll.
   *
   * @param {EventTarget | null} target
   * @returns {{ back: boolean, next: boolean } | null}
   */
  const pivotWaysOn = (target) => {
    if (state.view !== 'chat' || state.drawerOpen || overlayAboveDrawer(state)) return null
    let { back, next } = swipeWays(state.pivot)
    if (target instanceof Element) {
      if (target === document.activeElement && target.matches('textarea, input')) return null
      for (
        let node = /** @type {Element | null} */ (target);
        node !== null;
        node = node.parentElement
      ) {
        if (node.scrollWidth <= node.clientWidth) continue
        if (!['auto', 'scroll'].includes(getComputedStyle(node).overflowX)) continue
        if (node.scrollLeft > 0) back = false
        if (node.scrollLeft + node.clientWidth < node.scrollWidth - 1) next = false
      }
    }
    return { back, next }
  }

  /** @param {TouchEvent} event */
  const slidePivots = (event) => {
    const touch = event.touches[0]
    if (touch === undefined) return false
    const offset = pivotDrag.move(touch.clientX, touch.clientY, event.timeStamp)
    if (offset === null) return false
    if (!pivotHeld && (pressedThisTouch || state.textPick !== null)) return false
    if (event.cancelable) event.preventDefault()
    pivotHeld = true
    refs.chatPane.classList.add('pivot-held')
    refs.chatPane.style.setProperty('--pivot-drag', `${offset}px`)
    return true
  }

  /** @param {TouchEvent} event */
  const settlePivots = (event) => {
    const way = pivotDrag.end(refs.chatPane.offsetWidth, event.timeStamp)
    if (!pivotHeld) return
    pivotHeld = false
    refs.chatPane.classList.remove('pivot-held')
    refs.chatPane.style.setProperty('--pivot-drag', '0px')
    const next = way === 'none' ? null : pivotAfter(state.pivot, way)
    if (next !== null && way !== 'none') turnTo(next, way)
  }

  const moveDrawer = oncePerEvent((event) => {
    if (slidePivots(event)) return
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
    settlePivots(event)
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
      pivotDrag.begin(
        touch.clientX,
        touch.clientY,
        event.timeStamp,
        event.touches.length === 1 ? pivotWaysOn(event.target) : null,
      )
    },
    { passive: true, capture: true },
  )
  document.addEventListener('touchmove', moveDrawer, { passive: false })
  document.addEventListener('touchend', releaseDrawer)
  document.addEventListener('touchcancel', releaseDrawer)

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
    refs.searchSheet,
    refs.trashSheet,
    refs.contextSheet,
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
  fetchDefaultModel().then(
    (model) => apply((current) => setDefaultModel(current, model)),
    (error) => console.warn('default model unavailable', error),
  )
}

boot().catch((error) => {
  console.error('boot failed', error)
  const banner = document.querySelector('.banner')
  banner?.querySelector('.banner-text')?.replaceChildren(`boot failed: ${String(error)}`)
  banner?.classList.remove('hidden')
})
