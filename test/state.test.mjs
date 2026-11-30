import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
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
  setWorkspaceBrowser,
  settle,
  toggleActivity,
  toggleActivityAt,
  toolEnd,
  toolStart,
} from '../public/state.js'

describe('the chat state', () => {
  it('starts idle with no transcript', () => {
    const state = initialState()
    assert.equal(state.status, 'idle')
    assert.deepEqual(state.messages, [])
  })

  it('begins a turn with the user message and an empty streaming reply', () => {
    const state = beginTurn(initialState(), 'list the files')
    assert.equal(state.status, 'streaming')
    assert.deepEqual(state.messages, [
      { role: 'user', text: 'list the files' },
      { role: 'assistant', text: '', thinking: '', tools: [], open: false },
    ])
  })

  it('clears the draft when a turn begins', () => {
    const state = beginTurn(initialState(), 'list the files')
    assert.equal(state.draft, '')
  })

  it('appends deltas to the streaming reply', () => {
    let state = beginTurn(initialState(), 'hi')
    state = appendDelta(state, 'he')
    state = appendDelta(state, 'llo')
    assert.equal(state.messages[1]?.text, 'hello')
  })

  it('tracks tool calls on the streaming reply', () => {
    let state = beginTurn(initialState(), 'hi')
    state = toolStart(state, 'read')
    const running = state.messages[1]
    if (running?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.deepEqual(running.tools, [{ name: 'read', running: true }])
    state = toolEnd(state, 'read')
    const done = state.messages[1]
    if (done?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.deepEqual(done.tools, [{ name: 'read', running: false }])
  })

  it('settling closes the turn', () => {
    let state = beginTurn(initialState(), 'hi')
    state = appendDelta(state, 'hello')
    state = settle(state)
    assert.equal(state.status, 'idle')
    assert.deepEqual(state.messages, [
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'hello', thinking: '', tools: [], open: false },
    ])
  })

  it('keeps completed replies intact across turns', () => {
    let state = beginTurn(initialState(), 'one')
    state = appendDelta(state, 'first reply')
    state = settle(state)
    state = beginTurn(state, 'two')
    state = appendDelta(state, 'second reply')
    assert.deepEqual(state.messages, [
      { role: 'user', text: 'one' },
      { role: 'assistant', text: 'first reply', thinking: '', tools: [], open: false },
      { role: 'user', text: 'two' },
      { role: 'assistant', text: 'second reply', thinking: '', tools: [], open: false },
    ])
  })

  it('reports failures without losing the transcript', () => {
    let state = beginTurn(initialState(), 'hi')
    state = appendDelta(state, 'partial')
    state = fail(state, 'model offline')
    assert.equal(state.status, 'idle')
    assert.equal(state.error, 'model offline')
    assert.deepEqual(state.messages, [
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'partial', thinking: '', tools: [], open: false },
    ])
  })

  it('starts on the home view with the drawer closed', () => {
    const state = initialState()
    assert.equal(state.view, 'home')
    assert.equal(state.drawerOpen, false)
    assert.deepEqual(state.recents, [])
  })

  it('opens and closes the drawer', () => {
    let state = setRecents(openDrawer(initialState()), [
      { id: 'r1', title: 'recent', modified: 5, cwd: '/tmp/x' },
    ])
    assert.equal(state.drawerOpen, true)
    assert.deepEqual(state.recents, [{ id: 'r1', title: 'recent', modified: 5, cwd: '/tmp/x' }])
    assert.equal(closeDrawer(state).drawerOpen, false)
  })

  it('leaving chat returns home and closes the drawer', () => {
    const state = backToHome(newSession({ ...initialState(), drawerOpen: true }, 's9'))
    assert.equal(state.view, 'home')
    assert.equal(state.drawerOpen, false)
    assert.equal(state.sessionId, null)
  })

  it('dismisses the error banner', () => {
    let state = fail(initialState(), 'model offline')
    state = clearError(state)
    assert.equal(state.error, null)
  })

  it('leaving chat returns to the session picker', () => {
    const state = backToHome(newSession(initialState(), 's9'))
    assert.equal(state.view, 'home')
    assert.equal(state.sessionId, null)
    assert.deepEqual(state.messages, [])
  })

  it('choosing a workspace sets the cwd and closes the browser', () => {
    const open = openWorkspaceBrowser(initialState())
    assert.deepEqual(open.browser, { open: true, path: null, dirs: [] })
    const listed = setWorkspaceBrowser(open, { path: '/home/u', dirs: ['conversations'] })
    assert.deepEqual(listed.browser, { open: true, path: '/home/u', dirs: ['conversations'] })
    const chosen = chooseWorkspace(listed, '/home/u/conversations')
    assert.equal(chosen.cwd, '/home/u/conversations')
    assert.deepEqual(chosen.browser, { open: false, path: null, dirs: [] })
  })

  it('closing the browser clears its state', () => {
    const state = setWorkspaceBrowser(openWorkspaceBrowser(initialState()), {
      path: '/x',
      dirs: ['y'],
    })
    assert.deepEqual(closeWorkspaceBrowser(state).browser, { open: false, path: null, dirs: [] })
  })

  it('joins a child name onto the browsed path', () => {
    assert.equal(joinWorkspacePath('/home/u', 'notes'), '/home/u/notes')
    assert.equal(joinWorkspacePath('/home/u/', 'notes'), '/home/u/notes')
  })

  it('accumulates thinking text on the streaming reply', () => {
    let state = beginTurn(initialState(), 'hi')
    state = appendThinking(state, 'let me ')
    state = appendThinking(state, 'think')
    const reply = state.messages[1]
    if (reply?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.equal(reply.thinking, 'let me think')
    assert.equal(reply.open, false)
  })

  it('toggles the streaming activity expansion', () => {
    let state = beginTurn(initialState(), 'hi')
    state = toggleActivity(state)
    const open = state.messages[1]
    if (open?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.equal(open.open, true)
    state = toggleActivity(state)
    const closed = state.messages[1]
    if (closed?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.equal(closed.open, false)
  })

  it('toggles a finished message thinking block by index', () => {
    let state = beginTurn(initialState(), 'hi')
    state = appendThinking(state, 'deep thoughts')
    state = appendDelta(state, 'the answer')
    state = settle(state)
    state = toggleActivityAt(state, 1)
    const reply = state.messages[1]
    if (reply?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.equal(reply.open, true)
    assert.equal(state.status, 'idle')
  })

  it('restores thinking blocks when resuming a session', () => {
    const state = resumeSession(initialState(), 's1', [
      { role: 'user', text: 'q' },
      { role: 'assistant', text: 'a', thinking: 'because' },
    ])
    const reply = state.messages[1]
    if (reply?.role !== 'assistant') return assert.fail('expected an assistant reply')
    assert.equal(reply.thinking, 'because')
    assert.equal(reply.open, false)
  })
})
