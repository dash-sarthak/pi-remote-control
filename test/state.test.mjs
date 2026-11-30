import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyWire,
  backToHome,
  beginTurn,
  clearDirectory,
  clearError,
  closeDrawer,
  closeMenu,
  closePicker,
  composerDirectory,
  headerText,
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
  tildePath,
  toggleExpanded,
  toggleMenu,
} from '../public/state.js'

const HOME = '/home/u'
const SCRATCH = '/home/u/conversations'

/** @returns {import('../public/state.js').ChatState} */
const booted = () => setWorkspaces(initialState(), [SCRATCH, '/home/u/p/x'], SCRATCH, HOME)

describe('the chat state', () => {
  it('starts on home, idle, with nothing open', () => {
    const state = initialState()
    assert.equal(state.view, 'home')
    assert.equal(state.status, 'idle')
    assert.equal(state.drawerOpen, false)
    assert.equal(state.menuOpen, false)
    assert.equal(state.picker.open, false)
    assert.deepEqual(state.turns, [])
  })

  it('begins a turn with the user message and streams pi events into turns', () => {
    let state = beginTurn(newSession(booted(), 's1', SCRATCH), 'hi')
    assert.equal(state.status, 'streaming')
    state = applyWire(state, { type: 'message_start' })
    state = applyWire(state, { type: 'block_start', index: 0, kind: 'thinking' })
    state = applyWire(state, { type: 'block_delta', index: 0, delta: 'hmm' })
    assert.deepEqual(state.turns, [
      { role: 'user', text: 'hi' },
      { role: 'assistant', error: null, blocks: [{ type: 'thinking', text: 'hmm' }] },
    ])
  })

  it('a snapshot replaces the conversation and adopts the run status', () => {
    const optimistic = beginTurn(newSession(booted(), 's1', SCRATCH), 'go')
    const running = applyWire(optimistic, {
      type: 'snapshot',
      running: true,
      messages: [{ role: 'user', text: 'earlier' }],
    })
    assert.deepEqual(running.turns, [{ role: 'user', text: 'earlier' }])
    assert.equal(running.status, 'streaming')
    const replayed = applyWire(running, { type: 'user_message', text: 'go' })
    assert.deepEqual(replayed.turns.at(-1), { role: 'user', text: 'go' })
    const idle = applyWire(optimistic, { type: 'snapshot', running: false, messages: [] })
    assert.equal(idle.status, 'idle')
  })

  it('settling closes the turn and keeps everything streamed', () => {
    let state = beginTurn(newSession(booted(), 's1', SCRATCH), 'hi')
    state = applyWire(state, { type: 'message_start' })
    state = applyWire(state, { type: 'block_start', index: 0, kind: 'thinking' })
    state = applyWire(state, { type: 'settled' })
    assert.equal(state.status, 'idle')
    assert.equal(state.turns.length, 2)
  })

  it('reports failures without losing the transcript', () => {
    const state = fail(beginTurn(newSession(booted(), 's1', SCRATCH), 'hi'), 'boom')
    assert.equal(state.status, 'idle')
    assert.equal(state.error, 'boom')
    assert.equal(state.turns.length, 1)
    assert.equal(clearError(state).error, null)
  })

  it('resumes a session from its wire transcript, tool results folded in', () => {
    const state = resumeSession(booted(), 's9', '/home/u/p/x', [
      { role: 'user', text: 'go' },
      { role: 'assistant', content: [{ type: 'toolCall', id: 't', name: 'bash', args: {} }] },
      { role: 'toolResult', toolCallId: 't', text: 'ok', isError: false },
    ])
    assert.equal(state.view, 'chat')
    assert.equal(state.sessionId, 's9')
    assert.equal(state.sessionCwd, '/home/u/p/x')
    assert.equal(/** @type {any} */ (state.turns[1]).blocks[0].output, 'ok')
  })

  it('toggles a row open and closed by key', () => {
    const open = toggleExpanded(initialState(), '3')
    assert.deepEqual(open.expanded, ['3'])
    assert.deepEqual(toggleExpanded(open, '3').expanded, [])
  })

  it('opens and closes the drawer', () => {
    assert.equal(openDrawer(initialState()).drawerOpen, true)
    assert.equal(closeDrawer(openDrawer(initialState())).drawerOpen, false)
  })

  it('a new chat returns home with the default directory', () => {
    const chatting = newSession(pickDirectory(booted(), '/home/u/p/x'), 's1', '/home/u/p/x')
    const home = backToHome(openDrawer(chatting))
    assert.equal(home.view, 'home')
    assert.equal(home.drawerOpen, false)
    assert.equal(home.sessionId, null)
    assert.equal(home.cwd, null)
    assert.deepEqual(home.turns, [])
  })
})

describe('the composer directory', () => {
  it('toggles the plus menu', () => {
    assert.equal(toggleMenu(initialState()).menuOpen, true)
    assert.equal(closeMenu(toggleMenu(initialState())).menuOpen, false)
  })

  it('opens the picker from the menu and closes the menu', () => {
    const state = openPicker(toggleMenu(booted()))
    assert.equal(state.menuOpen, false)
    assert.equal(state.picker.open, true)
    const listed = setPicker(state, { path: '/home/u', dirs: ['p'] })
    assert.deepEqual(listed.picker, { open: true, path: '/home/u', dirs: ['p'] })
    assert.equal(closePicker(listed).picker.open, false)
  })

  it('picking a directory sets the next session cwd and closes the picker', () => {
    const state = pickDirectory(openPicker(booted()), '/home/u/p/x')
    assert.equal(state.cwd, '/home/u/p/x')
    assert.equal(state.picker.open, false)
    assert.equal(clearDirectory(state).cwd, null)
  })

  it('shows nothing for the default directory', () => {
    assert.equal(composerDirectory(booted()), null)
    assert.equal(composerDirectory(pickDirectory(booted(), SCRATCH)), null)
  })

  it('shows a picked directory on home as removable', () => {
    assert.deepEqual(composerDirectory(pickDirectory(booted(), '/home/u/p/x')), {
      label: '~/p/x',
      removable: true,
    })
  })

  it('shows a running session directory as fixed', () => {
    assert.deepEqual(composerDirectory(newSession(booted(), 's1', '/home/u/p/x')), {
      label: '~/p/x',
      removable: false,
    })
    assert.equal(composerDirectory(newSession(booted(), 's1', SCRATCH)), null)
  })

  it('abbreviates the home directory as a tilde', () => {
    assert.equal(tildePath('/home/u/p', HOME), '~/p')
    assert.equal(tildePath('/home/u', HOME), '~')
    assert.equal(tildePath('/home/user2', HOME), '/home/user2')
    assert.equal(tildePath('/x', null), '/x')
  })

  it('joins a child name onto a browsed path', () => {
    assert.equal(joinWorkspacePath('/home/u/', 'p'), '/home/u/p')
  })
})

describe('the header', () => {
  it('invites a new chat on home', () => {
    assert.deepEqual(headerText(booted()), {
      title: 'New chat',
      subtitle: 'Ask pi to read, run or change anything.',
    })
  })

  it('names a chat by its recent title, with the project directory under it', () => {
    const state = setRecents(newSession(booted(), 'r1', '/home/u/p/x'), [
      { id: 'r1', title: 'fix the build', modified: 0 },
    ])
    assert.deepEqual(headerText(state), { title: 'fix the build', subtitle: '~/p/x' })
  })

  it('falls back to the first message and calls default-directory chats a conversation', () => {
    const state = beginTurn(newSession(booted(), 's1', SCRATCH), 'what is up?')
    assert.deepEqual(headerText(state), { title: 'what is up?', subtitle: 'Conversation' })
  })
})
