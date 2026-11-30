import {
  abortSession,
  createWorkspace,
  fetchProjects,
  fetchSessions,
  fetchTranscript,
  openSession,
  streamPrompt,
} from './api.js'
import { buildSkeleton, renderApp } from './render.js'
import {
  appendDelta,
  backToSessions,
  beginTurn,
  chooseProject,
  clearError,
  fail,
  initialState,
  newSession,
  resumeSession,
  setProjects,
  setSessions,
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

const boot = async () => {
  const root = /** @type {HTMLElement} */ (document.querySelector('#app'))
  if (root === null) return

  let state = initialState()
  const refs = buildSkeleton(root)
  const apply = (/** @type {ReturnType<typeof initialState>} */ next) => {
    state = next
    renderApp(refs, state)
  }

  // --- wiring ---
  refs.back.addEventListener('click', () => apply(backToSessions(state)))
  refs.banner.querySelector('.dismiss')?.addEventListener('click', () => apply(clearError(state)))

  refs.projectSelect.addEventListener('change', async () => {
    apply(chooseProject(state, refs.projectSelect.value))
    apply(setSessions(state, await fetchSessions(refs.projectSelect.value)))
  })

  refs.sessionList.addEventListener('click', async (event) => {
    const item = /** @type {HTMLElement} */ (event.target).closest('[data-id]')
    if (item === null || state.cwd === null) return
    const id = item.getAttribute('data-id') ?? ''
    await openSession(state.cwd, id)
    apply(resumeSession(state, id, await fetchTranscript(id)))
  })

  refs.newButton.addEventListener('click', async () => {
    if (state.cwd === null) return
    apply(newSession(state, await openSession(state.cwd, null)))
  })

  refs.workspaceForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const path = refs.wsInput.value.trim()
    if (path === '') return
    refs.wsCreate.disabled = true
    try {
      await createWorkspace(path)
      apply(setProjects(state, await fetchProjects()))
      apply(chooseProject(state, path))
      apply(setSessions(state, await fetchSessions(path)))
      refs.wsInput.value = ''
    } catch (error) {
      apply(fail(state, `workspace: ${String(error)}`))
    } finally {
      refs.wsCreate.disabled = false
    }
  })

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

  // --- boot data ---
  apply(setProjects(state, await fetchProjects()))
  if (state.projects.length > 0) {
    apply(chooseProject(state, state.projects[0] ?? ''))
    apply(setSessions(state, await fetchSessions(state.cwd ?? '')))
  }
  renderApp(refs, state)
}

boot().catch((error) => {
  console.error('boot failed', error)
  const banner = document.querySelector('.banner')
  if (banner !== null) {
    banner.querySelector('.banner-text')?.replaceChildren(`boot failed: ${String(error)}`)
    banner.classList.remove('hidden')
  }
})
