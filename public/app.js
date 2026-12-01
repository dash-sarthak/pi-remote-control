import {
  abortSession,
  attachStream,
  createWorkspace,
  deleteSession,
  fetchDirs,
  fetchUsage,
  fetchModels,
  fetchRecent,
  fetchWorkspaces,
  openSession,
  searchSessions,
  sendPrompt,
  setSessionModel,
} from './api.js'
import { greetingHolder } from './greeting.js'
import { createFrameBatch } from './frame.js'
import { createHaptics } from './haptics.js'
import { createLongPress } from './longpress.js'
import { createSheetDrag } from './sheetdrag.js'
import { buildSkeleton, renderApp } from './render.js'
import { isPinnedToBottom, keepPinned } from './scroll.js'
import {
  addAttachment,
  applyWire,
  backToHome,
  beginTurn,
  chooseModel,
  clearDirectory,
  clearError,
  closeContextMenu,
  closeDrawer,
  closeMenu,
  closeModels,
  closePicker,
  closeSearch,
  closeSelection,
  confirmDelete,
  dismissTop,
  fail,
  forgetSession,
  initialState,
  joinWorkspacePath,
  newSession,
  openDrawer,
  openMessageMenu,
  openModels,
  openPicker,
  openRecentMenu,
  openSearch,
  openSelection,
  openUsage,
  photosBlocked,
  pickDirectory,
  removeAttachment,
  resumeSession,
  setModelList,
  setPicker,
  setComposerFocus,
  setDraft,
  setRecents,
  setSearchQuery,
  setSearchResults,
  setUsage,
  setWorkspaces,
  toggleExpanded,
  toggleMenu,
} from './state.js'

/**
 * @typedef {import('./state.js').ChatState} ChatState
 * @typedef {{ kind: 'segment', index: number } | { kind: 'recent', id: string }} PressTarget
 */

const boot = async () => {
  const root = /** @type {HTMLElement | null} */ (document.querySelector('#app'))
  if (root === null) return

  let state = initialState()
  const refs = buildSkeleton(root)
  let pinned = true
  const nextGreeting = greetingHolder()

  const batch = createFrameBatch(
    (next) => {
      renderApp(refs, next, {
        pinned,
        greeting: nextGreeting(next.view === 'home', new Date()),
        now: Date.now(),
      })
      pinned = isPinnedToBottom(refs.transcript)
    },
    (task) => requestAnimationFrame(task),
  )

  /** @param {ChatState} next */
  const apply = (next) => {
    state = next
    batch.push(next)
  }

  const fitTextarea = () => {
    refs.textarea.style.height = 'auto'
    refs.textarea.style.height = `${Math.min(refs.textarea.scrollHeight, 160)}px`
  }

  const refreshRecents = async () => {
    try {
      apply(setRecents(state, await fetchRecent(40)))
    } catch (error) {
      apply(fail(state, `recents: ${String(error)}`))
    }
  }

  const haptic = createHaptics({
    shell: /** @type {{ PiTalkShell?: { haptic?: (kind: string) => void } }} */ (
      /** @type {unknown} */ (window)
    ).PiTalkShell,
    vibrate: (ms) => navigator.vibrate?.(ms) ?? false,
  })

  /** @param {string} id */
  const refreshUsage = async (id) => {
    try {
      apply(setUsage(state, id, await fetchUsage(id)))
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
    if (state.status === 'streaming' || text.trim() === '') return
    const photos = state.attachments
    if (photosBlocked(state)) {
      apply(fail(state, `${state.model?.name} cannot see photos; switch models first`))
      return
    }
    haptic('confirm')
    try {
      if (state.sessionId === null) {
        const cwd = state.cwd ?? state.defaultWorkspace
        if (cwd === null) return
        apply(newSession(state, await openSession(cwd, null), cwd))
      }
      const id = /** @type {string} */ (state.sessionId)
      apply(beginTurn(state, text))
      pinned = true
      refs.transcript.scrollTop = refs.transcript.scrollHeight
      await sendPrompt(id, text, photos)
      attach(id)
    } catch (error) {
      apply(fail(state, String(error)))
    }
  }

  /**
   * Read picked files as wire images; other types are ignored.
   *
   * @param {File[]} files
   * @returns {Promise<import('./conversation.js').WireImage[]>}
   */
  const readPhotos = (files) =>
    Promise.all(
      files.map(
        (file) =>
          new Promise((resolve) => {
            const reader = new FileReader()
            reader.onload = () => {
              const url = String(reader.result)
              const comma = url.indexOf(',')
              const mimeType = /^data:([^;]+);/.exec(url)?.[1]
              resolve({
                data: comma === -1 ? '' : url.slice(comma + 1),
                mimeType: mimeType ?? 'application/octet-stream',
              })
            }
            reader.onerror = () => resolve({ data: '', mimeType: 'application/octet-stream' })
            reader.readAsDataURL(file)
          }),
      ),
    )

  /** @param {string} path */
  const browse = async (path) => {
    try {
      apply(setPicker(state, await fetchDirs(path)))
    } catch (error) {
      apply(fail(state, String(error)))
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

  refs.usageButton.addEventListener('click', () => {
    if (state.sessionId === null) return
    apply(openUsage(state))
    refreshUsage(state.sessionId)
  })

  /** @type {AbortController | null} */
  let searching = null
  const openSearchSheet = () => {
    refs.searchInput.value = ''
    apply(openSearch(state))
    requestAnimationFrame(() => requestAnimationFrame(() => refs.searchInput.focus()))
  }
  refs.drawerSearch.addEventListener('click', openSearchSheet)
  refs.drawerMore.addEventListener('click', openSearchSheet)
  refs.searchInput.addEventListener('input', async () => {
    const query = refs.searchInput.value
    searching?.abort()
    searching = null
    apply(setSearchQuery(state, query))
    if (query.trim() === '') return
    const controller = new AbortController()
    searching = controller
    try {
      apply(setSearchResults(state, query, await searchSessions(query, controller.signal)))
    } catch (error) {
      if (!controller.signal.aborted) apply(fail(state, `search: ${String(error)}`))
    }
  })
  refs.searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    const first = refs.searchResults.querySelector('[data-id]')
    if (first !== null)
      openStored(first.getAttribute('data-id') ?? '', first.getAttribute('data-cwd') ?? '')
  })
  refs.searchResults.addEventListener('click', (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item !== null)
      openStored(item.getAttribute('data-id') ?? '', item.getAttribute('data-cwd') ?? '')
  })
  refs.searchClose.addEventListener('click', () => apply(closeSearch(state)))

  refs.composer.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = refs.textarea.value
    if (text.trim() === '' || state.status === 'streaming') return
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
  refs.sendButton.addEventListener('pointerdown', (event) => {
    if (document.activeElement === refs.textarea) event.preventDefault()
  })
  refs.sendButton.addEventListener('click', (event) => {
    if (state.status !== 'streaming' || state.sessionId === null) return
    event.preventDefault()
    abortSession(state.sessionId)
  })

  refs.plus.addEventListener('click', () => apply(toggleMenu(state)))
  refs.menuPhoto.addEventListener('click', () => {
    apply(closeMenu(state))
    refs.photoInput.click()
  })
  refs.photoInput.addEventListener('change', async () => {
    const files = [...(refs.photoInput.files ?? [])]
    refs.photoInput.value = ''
    let next = state
    for (const image of await readPhotos(files)) next = addAttachment(next, image)
    apply(next)
  })
  refs.photoRow.addEventListener('click', (event) => {
    const chip = /** @type {HTMLElement} */ (event.target).closest('[data-remove]')
    if (chip === null) return
    const index = Number(chip.getAttribute('data-remove'))
    const image = state.attachments[index]
    if (image !== undefined) apply(removeAttachment(state, image))
  })
  refs.dirClear.addEventListener('click', () => apply(clearDirectory(state)))
  refs.modelChip.addEventListener('click', async () => {
    if (state.model === null) return
    apply(openModels(state))
    try {
      apply(setModelList(state, await fetchModels(state.model.provider)))
    } catch (error) {
      apply(fail(closeModels(state), `models: ${String(error)}`))
    }
  })
  refs.modelClose.addEventListener('click', () => apply(closeModels(state)))
  refs.modelList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-model-id]')
    if (item === null || state.sessionId === null) return
    try {
      const model = await setSessionModel(state.sessionId, item.getAttribute('data-model-id') ?? '')
      apply(chooseModel(state, model))
    } catch (error) {
      apply(fail(closeModels(state), `model: ${String(error)}`))
    }
  })
  refs.menuDirectory.addEventListener('click', async () => {
    apply(openPicker(state))
    await browse(state.cwd ?? '~')
  })
  document.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target)
    if (target.classList.contains('sheet')) apply(dismissTop(state))
  })

  refs.pickerClose.addEventListener('click', () => apply(closePicker(state)))
  refs.pickerUp.addEventListener('click', () => {
    const path = (state.picker.path ?? '').replace(/\/+$/, '')
    const cut = path.lastIndexOf('/')
    browse(cut <= 0 ? '/' : path.slice(0, cut))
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
      apply(pickDirectory(setWorkspaces(state, workspaces, defaultPath, home), resolved))
    } catch (error) {
      apply(fail(state, `directory: ${String(error)}`))
    }
  })
  refs.newFolderForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const name = refs.newFolderInput.value.trim()
    if (name === '' || state.picker.path === null) return
    try {
      const created = await createWorkspace(joinWorkspacePath(state.picker.path, name))
      refs.newFolderInput.value = ''
      await browse(created)
    } catch (error) {
      apply(fail(state, `folder: ${String(error)}`))
    }
  })

  refs.transcript.addEventListener('click', (event) => {
    if (!press.takeClick()) return
    const copy = /** @type {HTMLElement} */ (event.target).closest('[data-copy]')
    if (copy !== null) {
      navigator.clipboard?.writeText(copy.getAttribute('data-copy') ?? '').then(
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
    pinned = isPinnedToBottom(refs.transcript)
  })
  /**
   * The long-press target under a touch: a message row in the transcript or
   * a recent chat in the drawer; null elsewhere.
   *
   * @param {EventTarget | null} target
   * @returns {PressTarget | null}
   */
  const pressTargetOf = (target) => {
    if (!(target instanceof Element)) return null
    const message = target.closest('.transcript [data-segment]')
    if (message !== null) {
      return { kind: 'segment', index: Number(message.getAttribute('data-segment')) }
    }
    const recent = target.closest('.recents [data-id]')
    if (recent !== null) return { kind: 'recent', id: recent.getAttribute('data-id') ?? '' }
    return null
  }

  const press = createLongPress({
    slop: 10,
    schedule: (task, ms) => window.setTimeout(task, ms),
    cancel: (id) => window.clearTimeout(id),
    onPress: (/** @type {PressTarget} */ target) => {
      const recent =
        target.kind === 'recent' ? state.recents.find((entry) => entry.id === target.id) : undefined
      const next =
        target.kind === 'segment'
          ? openMessageMenu(state, target.index)
          : recent === undefined
            ? state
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

  refs.contextSheet.addEventListener('click', async (event) => {
    const actionEl = /** @type {HTMLElement} */ (event.target).closest('[data-action]')
    const menu = state.contextMenu
    if (actionEl === null || menu === null) return
    const action = actionEl.getAttribute('data-action')
    if (action === 'cancel') return apply(closeContextMenu(state))
    if (action === 'select') return apply(openSelection(state))
    if (action === 'delete') return apply(confirmDelete(state))
    if (action === 'copy' && menu.kind === 'message') {
      apply(closeContextMenu(state))
      try {
        await navigator.clipboard.writeText(menu.text)
      } catch {
        apply(fail(state, 'copy failed: clipboard unavailable'))
      }
      return
    }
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
  refs.selectionClose.addEventListener('click', () => apply(closeSelection(state)))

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
    refs.picker,
    refs.modelSheet,
    refs.attachMenu,
    refs.searchSheet,
    refs.usageSheet,
    refs.contextSheet,
    refs.selectionSheet,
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

  /** Back from the app shell: closes the topmost overlay, if any. */
  Object.assign(window, {
    piTalkBack: () => {
      const next = dismissTop(state)
      if (next === state) return false
      apply(next)
      return true
    },
  })

  let appliedViewportHeight = 0
  const applyViewport = (/** @type {number} */ height) => {
    if (height === appliedViewportHeight) return
    appliedViewportHeight = height
    root.style.height = `${height}px`
    refs.transcript.scrollTop = keepPinned(refs.transcript, pinned)
  }
  const viewportBatch = createFrameBatch(applyViewport, (task) => requestAnimationFrame(task))

  const fitViewport = () => {
    const viewport = window.visualViewport
    if (viewport !== null && viewport !== undefined) viewportBatch.push(viewport.height)
  }
  window.visualViewport?.addEventListener('resize', fitViewport)
  window.addEventListener('orientationchange', fitViewport)

  const { home, workspaces, defaultPath } = await fetchWorkspaces()
  apply(setWorkspaces(state, workspaces, defaultPath, home))
  refreshRecents()
}

boot().catch((error) => {
  console.error('boot failed', error)
  const banner = document.querySelector('.banner')
  banner?.querySelector('.banner-text')?.replaceChildren(`boot failed: ${String(error)}`)
  banner?.classList.remove('hidden')
})
