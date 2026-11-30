import {
  abortSession,
  createWorkspace,
  fetchDirs,
  fetchSessions,
  fetchTranscript,
  fetchWorkspaces,
  openSession,
  streamPrompt,
} from './api.js'
import { buildSkeleton, renderApp } from './render.js'
import { isPinnedToBottom, keepPinned } from './scroll.js'
import {
  appendDelta,
  backToSessions,
  beginTurn,
  chooseWorkspace,
  clearError,
  closeWorkspaceBrowser,
  fail,
  initialState,
  joinWorkspacePath,
  newSession,
  openWorkspaceBrowser,
  resumeSession,
  setSessions,
  setWorkspaceBrowser,
  setWorkspaces,
  settle,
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
  if (frame.event === 'tool' && frame.data.phase === 'start')
    return toolStart(state, String(frame.data.name))
  if (frame.event === 'tool' && frame.data.phase === 'end')
    return toolEnd(state, String(frame.data.name))
  if (frame.event === 'settled') return settle(state)
  if (frame.event === 'error') return fail(state, String(frame.data.message))
  return state
}

/** @param {HTMLElement} el */
const parentOf = (el) => {
  const cut = el.textContent?.replace(/\/+$/, '').lastIndexOf('/')
  if (cut === undefined || cut <= 0) return '/'
  return el.textContent?.slice(0, cut) ?? '/'
}

const boot = async () => {
  const root = /** @type {HTMLElement} */ (document.querySelector('#app'))
  if (root === null) return

  let state = initialState()
  const refs = buildSkeleton(root)
  let pinned = true

  const apply = (/** @type {ReturnType<typeof initialState>} */ next) => {
    state = next
    renderApp(refs, state, { pinned })
    pinned = isPinnedToBottom(refs.transcript)
    refs.transcript.scrollTop = keepPinned(refs.transcript, pinned)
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

  // --- workspace selection + browser ---
  refs.workspaceSelect.addEventListener('change', () => selectWorkspace(refs.workspaceSelect.value))

  refs.addWorkspace.addEventListener('click', async () => {
    apply(openWorkspaceBrowser(state))
    await browse('~')
  })

  refs.browserList.addEventListener('click', (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-dir]')
    if (item === null || state.browser.path === null) return
    browse(joinWorkspacePath(state.browser.path, item.getAttribute('data-dir') ?? ''))
  })

  refs.browserUp.addEventListener('click', () => browse(parentOf(refs.browserPath)))

  refs.browserClose.addEventListener('click', () => apply(closeWorkspaceBrowser(state)))

  refs.browserUse.addEventListener('click', async () => {
    if (state.browser.path === null) return
    try {
      await createWorkspace(state.browser.path)
      const { workspaces, defaultPath } = await fetchWorkspaces()
      apply(setWorkspaces(state, workspaces, defaultPath))
      await selectWorkspace(state.browser.path)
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

  // --- sessions ---
  refs.sessionList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null || state.cwd === null) return
    const id = item.getAttribute('data-id') ?? ''
    await openSession(state.cwd, id)
    apply(resumeSession(state, id, await fetchTranscript(id)))
  })

  refs.back.addEventListener('click', () => apply(backToSessions(state)))
  refs.banner.querySelector('.dismiss')?.addEventListener('click', () => apply(clearError(state)))

  refs.newButton.addEventListener('click', async () => {
    if (state.cwd === null) return
    apply(newSession(state, await openSession(state.cwd, null)))
  })

  // --- composer ---
  refs.composer.addEventListener('submit', async (event) => {
    event.preventDefault()
    const text = refs.textarea.value
    if (state.sessionId === null || state.status === 'streaming' || text.trim() === '') return
    apply(beginTurn(state, text))
    refs.textarea.value = ''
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

  // --- keyboard / viewport: keep the layout sized to the visual viewport ---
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

  // --- boot: scratch workspace is always home ---
  const { workspaces, defaultPath } = await fetchWorkspaces()
  apply(setWorkspaces(state, workspaces, defaultPath))
  await selectWorkspace(defaultPath)
  renderApp(refs, state, { pinned })
}

boot().catch((error) => {
  console.error('boot failed', error)
  const banner = document.querySelector('.banner')
  if (banner !== null) {
    banner.querySelector('.banner-text')?.replaceChildren(`boot failed: ${String(error)}`)
    banner.classList.remove('hidden')
  }
})
