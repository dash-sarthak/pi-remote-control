import {
  abortSession,
  attachStream,
  createWorkspace,
  fetchDirs,
  fetchRecent,
  fetchWorkspaces,
  openSession,
  sendPrompt,
} from './api.js'
import { greeting } from './greeting.js'
import { buildSkeleton, renderApp } from './render.js'
import { isPinnedToBottom, keepPinned } from './scroll.js'
import {
  applyWire,
  backToHome,
  beginTurn,
  clearDirectory,
  clearError,
  closeDrawer,
  closeMenu,
  closePicker,
  fail,
  initialState,
  joinWorkspacePath,
  newSession,
  openDrawer,
  openPicker,
  pickDirectory,
  resumeSession,
  setPicker,
  setRecents,
  setWorkspaces,
  toggleExpanded,
  toggleMenu,
} from './state.js'

/** @typedef {import('./state.js').ChatState} ChatState */

const boot = async () => {
  const root = /** @type {HTMLElement | null} */ (document.querySelector('#app'))
  if (root === null) return

  let state = initialState()
  const refs = buildSkeleton(root)
  let pinned = true

  /** @param {ChatState} next */
  const apply = (next) => {
    state = next
    renderApp(refs, state, { pinned, greeting: greeting(new Date()), now: Date.now() })
    pinned = isPinnedToBottom(refs.transcript)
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
    }
  }

  /** @param {string} text */
  const send = async (text) => {
    if (state.status === 'streaming' || text.trim() === '') return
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
      await sendPrompt(id, text)
      attach(id)
    } catch (error) {
      apply(fail(state, String(error)))
    }
  }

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
  refs.newChat.addEventListener('click', goHome)
  refs.drawerNew.addEventListener('click', goHome)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.sessionId !== null && attachment === null) {
      attach(state.sessionId)
    }
  })
  refs.banner.querySelector('.dismiss')?.addEventListener('click', () => apply(clearError(state)))

  refs.recentsList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null) return
    const id = item.getAttribute('data-id') ?? ''
    const cwd = item.getAttribute('data-cwd') ?? ''
    try {
      await openSession(cwd, id)
      detach()
      pinned = true
      apply(resumeSession(state, id, cwd, []))
      attach(id)
    } catch (error) {
      apply(fail(state, String(error)))
    }
  })

  refs.composer.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = refs.textarea.value
    if (text.trim() === '' || state.status === 'streaming') return
    refs.textarea.value = ''
    fitTextarea()
    send(text)
  })
  refs.textarea.addEventListener('input', fitTextarea)
  refs.sendButton.addEventListener('click', (event) => {
    if (state.status !== 'streaming' || state.sessionId === null) return
    event.preventDefault()
    abortSession(state.sessionId)
  })

  refs.plus.addEventListener('click', () => apply(toggleMenu(state)))
  refs.dirClear.addEventListener('click', () => apply(clearDirectory(state)))
  refs.menuDirectory.addEventListener('click', async () => {
    apply(openPicker(state))
    await browse(state.cwd ?? '~')
  })
  document.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target)
    if (state.menuOpen && target.closest('.attach-menu, .composer-bar .round.ghost') === null) {
      apply(closeMenu(state))
    }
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
  const fitViewport = () => {
    const viewport = window.visualViewport
    if (viewport !== null && viewport !== undefined) root.style.height = `${viewport.height}px`
    refs.transcript.scrollTop = keepPinned(refs.transcript, pinned)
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
