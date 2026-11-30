import {
  abortSession,
  createWorkspace,
  fetchDirs,
  fetchRecent,
  fetchSessions,
  fetchTranscript,
  fetchWorkspaces,
  openSession,
  streamPrompt,
} from './api.js'
import { buildSkeleton, renderApp } from './render.js'
import { greeting } from './greeting.js'
import { isPinnedToBottom, keepPinned } from './scroll.js'
import {
  appendDelta,
  appendThinking,
  backToHome,
  beginTurn,
  chooseWorkspace,
  clearError,
  closeDrawer,
  closeWorkspaceBrowser,
  fail,
  initialState,
  joinWorkspacePath,
  newSession,
  openDrawer,
  openWorkspaceBrowser,
  resumeSession,
  setRecents,
  setSessions,
  setWorkspaceBrowser,
  setWorkspaces,
  settle,
  toggleActivityAt,
  toolEnd,
  toolStart,
} from './state.js'

/**
 * Map one server frame onto the state.
 * @param {ReturnType<typeof initialState>} state
 * @param {{ event: string, data: any }} frame
 * @returns {ReturnType<typeof initialState>}
 */
const applyFrame = (state, frame) => {
  if (frame.event === 'delta') return appendDelta(state, String(frame.data.text ?? ''))
  if (frame.event === 'thinking') return appendThinking(state, String(frame.data.text ?? ''))
  if (frame.event === 'tool' && frame.data.phase === 'start')
    return toolStart(state, String(frame.data.name))
  if (frame.event === 'tool' && frame.data.phase === 'end')
    return toolEnd(state, String(frame.data.name))
  if (frame.event === 'settled') return settle(state)
  if (frame.event === 'error') return fail(state, String(frame.data.message))
  return state
}

const boot = async () => {
  const root = /** @type {HTMLElement} */ (document.querySelector('#app'))
  if (root === null) return

  let state = initialState()
  const refs = buildSkeleton(root)
  let pinned = true

  const apply = (/** @type {ReturnType<typeof initialState>} */ next) => {
    state = next
    renderApp(refs, state, { pinned, greeting: greeting(new Date()) })
    pinned = isPinnedToBottom(refs.transcript)
    refs.transcript.scrollTop = keepPinned(refs.transcript, pinned)
  }

  /** @param {string} text */
  const send = async (text) => {
    if (state.status === 'streaming' || text.trim() === '') return
    if (state.cwd === null && state.defaultWorkspace !== null) {
      apply(chooseWorkspace(state, state.defaultWorkspace))
    }
    if (state.cwd === null) return
    const id = await openSession(state.cwd, null)
    apply(newSession(state, id))
    apply(beginTurn(state, text))
    pinned = true
    requestAnimationFrame(() => {
      refs.transcript.scrollTop = refs.transcript.scrollHeight
    })
    try {
      await streamPrompt(id, text, (frame) => apply(applyFrame(state, frame)))
    } catch (error) {
      apply(fail(state, String(error)))
    }
  }

  /** @param {string} path */
  const browse = async (path) => {
    try {
      apply(setWorkspaceBrowser(state, await fetchDirs(path)))
    } catch (error) {
      apply(fail(state, String(error)))
    }
  }

  /** @param {string} path */
  const selectWorkspace = async (path) => {
    apply(chooseWorkspace(state, path))
    apply(setSessions(state, await fetchSessions(path)))
  }

  /** Keeps the drawer fed with fresh recents. */
  const refreshRecents = async () => {
    try {
      apply(setRecents(state, await fetchRecent(30)))
    } catch {
      // recents are cosmetic; never block the drawer on them
    }
  }

  // --- header / drawer ---
  refs.menu.addEventListener('click', () => {
    if (state.drawerOpen) return apply(closeDrawer(state))
    apply(openDrawer(state))
    refreshRecents()
  })
  refs.scrim.addEventListener('click', () => apply(closeDrawer(state)))

  refs.workspaceSelect.addEventListener('change', () => selectWorkspace(refs.workspaceSelect.value))

  refs.addWorkspace.addEventListener('click', async () => {
    apply(openWorkspaceBrowser(state))
    await browse('~')
  })

  refs.newButton.addEventListener('click', async () => {
    if (state.cwd === null && state.defaultWorkspace !== null) {
      apply(chooseWorkspace(state, state.defaultWorkspace))
    }
    if (state.cwd === null) return
    apply(newSession(state, await openSession(state.cwd, null)))
  })

  refs.browserList.addEventListener('click', (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-dir]')
    if (item === null || state.browser.path === null) return
    browse(joinWorkspacePath(state.browser.path, item.getAttribute('data-dir') ?? ''))
  })

  refs.browserUp.addEventListener('click', () => {
    const path = state.browser.path ?? ''
    const cut = path.replace(/\/+$/, '').lastIndexOf('/')
    browse(cut <= 0 ? '/' : path.slice(0, cut))
  })

  refs.browserClose.addEventListener('click', () => apply(closeWorkspaceBrowser(state)))

  refs.browserUse.addEventListener('click', async () => {
    if (state.browser.path === null) return
    try {
      await createWorkspace(state.browser.path)
      const { workspaces, defaultPath } = await fetchWorkspaces()
      apply(setWorkspaces(state, workspaces, defaultPath))
      await selectWorkspace(state.browser.path)
      await refreshRecents()
    } catch (error) {
      apply(fail(state, `workspace: ${String(error)}`))
    }
  })

  refs.newFolderForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const name = refs.newFolderInput.value.trim()
    if (name === '' || state.browser.path === null) return
    const created = joinWorkspacePath(state.browser.path, name)
    try {
      await createWorkspace(created)
      refs.newFolderInput.value = ''
      await browse(created)
    } catch (error) {
      apply(fail(state, `folder: ${String(error)}`))
    }
  })

  refs.recentsList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null) return
    const id = item.getAttribute('data-id') ?? ''
    const cwd = item.getAttribute('data-cwd') ?? ''
    try {
      await openSession(cwd, id)
      apply(resumeSession(state, id, await fetchTranscript(id)))
    } catch (error) {
      apply(fail(state, String(error)))
    }
  })

  // --- composer (home + chat share one flow) ---
  refs.homeForm.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = refs.homeInput.value
    if (text.trim() === '' || state.status === 'streaming') return
    refs.homeInput.value = ''
    send(text)
  })

  refs.composer.addEventListener('submit', async (event) => {
    event.preventDefault()
    const text = refs.textarea.value
    if (state.sessionId === null || state.status === 'streaming' || text.trim() === '') return
    apply(beginTurn(state, text))
    refs.textarea.value = ''
    pinned = true
    requestAnimationFrame(() => {
      refs.transcript.scrollTop = refs.transcript.scrollHeight
    })
    try {
      await streamPrompt(state.sessionId, text, (frame) => apply(applyFrame(state, frame)))
    } catch (error) {
      apply(fail(state, String(error)))
    }
  })

  refs.sendButton.addEventListener('click', () => {
    if (state.status === 'streaming' && state.sessionId !== null) {
      abortSession(state.sessionId)
    }
  })
  refs.homeSend.addEventListener('click', () => {
    if (state.status === 'streaming' && state.sessionId !== null) {
      abortSession(state.sessionId)
    }
  })

  // --- thinking block toggles (delegated, per message index) ---
  refs.transcript.addEventListener('click', (event) => {
    const toggle = /** @type {HTMLElement} */ (event.target).closest('[data-activity]')
    if (toggle !== null) {
      const index = Number(toggle.getAttribute('data-activity'))
      if (!Number.isNaN(index)) apply(toggleActivityAt(state, index))
    }
  })

  refs.back.addEventListener('click', () => apply(backToHome(state)))
  refs.banner.querySelector('.dismiss')?.addEventListener('click', () => apply(clearError(state)))

  // --- keyboard / viewport ---
  const fitViewport = () => {
    const vv = window.visualViewport
    if (vv !== null && vv !== undefined) root.style.height = `${vv.height}px`
    pinned = isPinnedToBottom(refs.transcript)
    refs.transcript.scrollTop = keepPinned(refs.transcript, pinned)
  }
  window.visualViewport?.addEventListener('resize', fitViewport)
  window.addEventListener('orientationchange', fitViewport)
  refs.transcript.addEventListener('scroll', () => {
    pinned = isPinnedToBottom(refs.transcript)
  })

  // --- boot: scratch workspace is home; drawer works whenever opened ---
  const { workspaces, defaultPath } = await fetchWorkspaces()
  apply(setWorkspaces(state, workspaces, defaultPath))
  apply(chooseWorkspace(state, defaultPath))
  renderApp(refs, state, { pinned, greeting: greeting(new Date()) })
}

boot().catch((error) => {
  console.error('boot failed', error)
  const banner = document.querySelector('.banner')
  if (banner !== null) {
    banner.querySelector('.banner-text')?.replaceChildren(`boot failed: ${String(error)}`)
    banner.classList.remove('hidden')
  }
})
