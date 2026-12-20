import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  adoptChat,
  applyWire,
  applyingChoice,
  backToHome,
  chooseModel,
  closeModels,
  fail,
  initialState,
  openModels,
  resumeSession,
  sameTranscript,
  setRecents,
  startChat,
  transcriptInputs,
} from '../assets/state.js'

/** A home screen that knows its workspace, as after boot. */
const home = () => ({ ...initialState(), defaultWorkspace: '/w', workspaces: ['/w'] })

const model = { provider: 'p', id: 'm', name: 'M', input: ['text'], thinkingLevels: ['off'] }

describe('Given a stored chat opened from the drawer', () => {
  it('when its transcript has not arrived, then the chat shows it is loading', () => {
    const opened = resumeSession(home(), 'c1', '/w', [])
    assert.equal(opened.view, 'chat')
    assert.equal(opened.opening, true)
  })

  it('when the first snapshot arrives, then it is no longer loading, even for an empty chat', () => {
    const opened = resumeSession(home(), 'c1', '/w', [])
    const shown = applyWire(opened, {
      type: 'snapshot',
      running: false,
      messages: [],
      model: null,
      title: null,
      thinking: 'off',
    })
    assert.equal(shown.opening, false)
  })

  it('when opening fails, or the person goes home, then it is no longer loading', () => {
    const opened = resumeSession(home(), 'c1', '/w', [])
    assert.equal(fail(opened, 'gone').opening, false)
    assert.equal(backToHome(opened).opening, false)
  })

  it('when the loading state changes, then the transcript is drawn again', () => {
    const opened = resumeSession(home(), 'c1', '/w', [])
    const shown = { ...opened, opening: false }
    assert.equal(sameTranscript(transcriptInputs(opened, ''), transcriptInputs(shown, '')), false)
  })
})

describe('Given the first message sent from New Chat', () => {
  it('when sent, then the chat shows it at once, streaming, before the chat exists on the laptop', () => {
    const started = startChat(home(), '/w', 'Hello there')
    assert.equal(started.view, 'chat')
    assert.equal(started.sessionId, null)
    assert.equal(started.sessionCwd, '/w')
    assert.equal(started.status, 'streaming')
    assert.equal(started.turns.length, 1)
    assert.deepEqual(started.turns[0], { role: 'user', text: 'Hello there' })
  })

  it('when the laptop has made the chat, then the page adopts it and keeps the message shown', () => {
    const started = startChat(home(), '/w', 'Hello there')
    const adopted = adoptChat(started, 'c9', '/w', model, 'high')
    assert.equal(adopted.sessionId, 'c9')
    assert.deepEqual(adopted.turns, started.turns)
    assert.equal(adopted.status, 'streaming')
    assert.deepEqual(adopted.model, model)
    assert.equal(adopted.thinking, 'high')
  })

  it('when the person left the new chat before the laptop made it, then nothing is adopted', () => {
    const started = startChat(home(), '/w', 'Hello there')
    const left = backToHome(started)
    assert.equal(adoptChat(left, 'c9', '/w', model, 'high'), left)
  })
})

describe('Given the drawer before its first list arrives', () => {
  it('when nothing has arrived yet, then the list is not loaded; once it arrives, it is, even empty', () => {
    assert.equal(initialState().recentsLoaded, false)
    assert.equal(setRecents(initialState(), []).recentsLoaded, true)
  })
})

describe('Given the model sheet', () => {
  it('when a choice is tapped, then the sheet marks it as being applied until the chat adopts it', () => {
    const open = openModels(home())
    assert.equal(open.modelSheet.applying, null)
    const applying = applyingChoice(open, 2)
    assert.equal(applying.modelSheet.open, true)
    assert.equal(applying.modelSheet.applying, 2)
    assert.equal(chooseModel(applying, model).modelSheet.applying, null)
    assert.equal(closeModels(applying).modelSheet.applying, null)
  })
})
