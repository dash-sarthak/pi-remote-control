import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  pickChoice,
  setOut,
  chipLabel,
  currentChoice,
  choiceMode,
  addAttachment,
  closePreview,
  openMessagePhoto,
  openPreview,
  openArtifact,
  closeViewer,
  showPreviewPhoto,
  applyWire,
  backToHome,
  beginTurn,
  beginShell,
  chooseModel,
  chooseThinking,
  chatDirectory,
  clearError,
  closeDrawer,
  closeMenu,
  closeModels,
  closeContextMenu,
  closePicker,
  closeSearch,
  closeUsage,
  composerMode,
  confirmDelete,
  dismissTop,
  forgetSession,
  forgetSessions,
  headerText,
  fail,
  findChat,
  heldChat,
  initialState,
  joinWorkspacePath,
  newSession,
  openDrawer,
  sameTranscript,
  transcriptInputs,
  openTrash,
  setTrash,
  closeTrash,
  openTrashedMenu,
  forgetTrashed,
  pickTrashed,
  toggleTrashedPick,
  endTrashPicking,
  startTextPick,
  setTextPick,
  endTextPick,
  setVoice,
  openVoiceSheet,
  beginRecording,
  beginTranscribing,
  finishVoice,
  openModels,
  openPicker,
  setNaming,
  explorePicker,
  pickerBackPath,
  parentPath,
  folderLabel,
  recentFolders,
  openRecentMenu,
  openSearch,
  overlayAboveDrawer,
  pickChat,
  confirmDeletePicked,
  endPicking,
  togglePicked,
  openUsage,
  setUsage,
  photosBlocked,
  pickDirectory,
  removeAttachment,
  resumeSession,
  setComposerFocus,
  activeTab,
  showsTabs,
  tabSwipeBlocked,
  toChatTab,
  setDraft,
  setPicker,
  setRecents,
  setSearchQuery,
  setSearchResults,
  setWorkspaces,
  tildePath,
  toggleExpanded,
  toggleMenu,
  visibleRecents,
  showMoreRecents,
  recentsToLoad,
  queueTurn,
  restoredDraft,
  sendButtonMode,
} from '../assets/state.js'
import { CHOICES } from '../assets/model-plan.js'
import { micTap } from '../assets/voice.js'

const HOME = '/home/u'
const SCRATCH = '/home/u/conversations'

/** @returns {import('../assets/state.js').ChatState} */
const booted = () => setWorkspaces(initialState(), [SCRATCH, '/home/u/p/x'], SCRATCH, HOME)

/** A pick of the first word, for specs that only need one. */
const pick = { from: 0, to: 3, moving: /** @type {const} */ ('end'), anchor: { from: 0, to: 3 } }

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

  it('a run started on the laptop still reads as live: its first assistant message marks streaming', () => {
    let state = applyWire(booted(), { type: 'message_start' })
    assert.equal(state.status, 'streaming')
    state = applyWire(state, { type: 'block_start', index: 0, kind: 'thinking' })
    state = applyWire(state, { type: 'block_delta', index: 0, delta: 'hmm' })
    assert.equal(state.status, 'streaming')
    state = applyWire(state, { type: 'settled' })
    assert.equal(state.status, 'idle')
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
    assert.deepEqual(listed.picker, {
      open: true,
      exploring: true,
      naming: false,
      path: '/home/u',
      start: '/home/u',
      dirs: ['p'],
    })
    assert.equal(closePicker(listed).picker.open, false)
  })

  it('picking a directory sets the next session cwd and closes the picker', () => {
    const state = pickDirectory(openPicker(booted()), '/home/u/p/x')
    assert.equal(state.cwd, '/home/u/p/x')
    assert.equal(state.picker.open, false)
  })

  it('shows nothing for the default directory', () => {
    assert.equal(chatDirectory(booted()), null)
    assert.equal(chatDirectory(newSession(booted(), 's1', SCRATCH)), null)
  })

  it('labels a project chat with its tilde path', () => {
    assert.equal(chatDirectory(newSession(booted(), 's1', '/home/u/p/x')), '~/p/x')
  })

  it('labels the directory a new chat will use, once it is picked', () => {
    assert.equal(chatDirectory(pickDirectory(booted(), '/home/u/p/x')), '~/p/x')
    assert.equal(chatDirectory(pickDirectory(booted(), SCRATCH)), null)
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

describe('the directory sheet', () => {
  it('opens on the recent folders, without the scratch folder', () => {
    const state = openPicker(booted())
    assert.equal(state.picker.exploring, false)
    assert.deepEqual(recentFolders(state), ['/home/u/p/x'])
  })

  it('opens straight into exploring when there are no recent folders', () => {
    const state = openPicker(setWorkspaces(initialState(), [SCRATCH], SCRATCH, HOME))
    assert.equal(state.picker.exploring, true)
  })

  it('explores from the recents and keeps where exploring started', () => {
    const exploring = explorePicker(openPicker(booted()))
    assert.equal(exploring.picker.exploring, true)
    assert.equal(exploring.picker.path, null)
    const listed = setPicker(exploring, { path: '/home/u/p', dirs: ['x'] })
    const deeper = setPicker(listed, { path: '/home/u/p/x', dirs: [] })
    assert.equal(deeper.picker.start, '/home/u/p')
  })

  it('Back goes up one folder until where exploring started, then to the recents', () => {
    const started = setPicker(explorePicker(openPicker(booted())), { path: '/home/u/p', dirs: [] })
    const deeper = setPicker(started, { path: '/home/u/p/x/y', dirs: [] })
    assert.equal(pickerBackPath(deeper), '/home/u/p/x')
    assert.equal(pickerBackPath(started), null)
    const back = dismissTop(started)
    assert.equal(back.picker.open, true)
    assert.equal(back.picker.exploring, false)
    assert.equal(dismissTop(back).picker.open, false)
  })

  it('going up past the start moves the start with it', () => {
    const started = setPicker(explorePicker(openPicker(booted())), { path: '/home/u/p', dirs: [] })
    const up = setPicker(started, { path: '/home/u', dirs: [] })
    assert.equal(up.picker.start, '/home/u')
    const sideways = setPicker(up, { path: '/home/u/tmp/a', dirs: [] })
    assert.equal(sideways.picker.start, '/home/u')
    assert.equal(pickerBackPath(sideways), '/home/u/tmp')
  })

  it('a folder sibling of the start is not below it', () => {
    const started = setPicker(explorePicker(openPicker(booted())), { path: '/home/u/p', dirs: [] })
    const sibling = setPicker(started, { path: '/home/u/pp', dirs: [] })
    assert.equal(pickerBackPath(sibling), null)
  })

  it('Back closes the sheet when exploring with no recents to return to', () => {
    const bare = setWorkspaces(initialState(), [SCRATCH], SCRATCH, HOME)
    const listed = setPicker(openPicker(bare), { path: '/home/u', dirs: [] })
    assert.equal(dismissTop(listed).picker.open, false)
  })

  it('folds the new-folder field away with Back before going up', () => {
    const started = setPicker(explorePicker(openPicker(booted())), { path: '/home/u', dirs: [] })
    const deeper = setPicker(started, { path: '/home/u/p', dirs: [] })
    const naming = setNaming(deeper, true)
    assert.equal(naming.picker.naming, true)
    assert.equal(pickerBackPath(naming), null)
    const back = dismissTop(naming)
    assert.equal(back.picker.naming, false)
    assert.equal(back.picker.path, '/home/u/p')
    assert.equal(pickerBackPath(back), '/home/u')
  })

  it('names a folder only while browsing a listed folder, and a new listing ends it', () => {
    assert.equal(setNaming(openPicker(booted()), true).picker.naming, false)
    const listed = setPicker(explorePicker(openPicker(booted())), { path: '/home/u', dirs: [] })
    const naming = setNaming(listed, true)
    assert.equal(setPicker(naming, { path: '/home/u/new', dirs: [] }).picker.naming, false)
  })

  it('leaves Back to an overlay above the sheet', () => {
    const started = setPicker(explorePicker(openPicker(booted())), { path: '/home/u', dirs: [] })
    const deeper = setPicker(started, { path: '/home/u/p', dirs: [] })
    assert.equal(pickerBackPath(startTextPick(deeper, pick)), null)
  })
})

describe('the + menu and the folder picker', () => {
  it('fly out as sheets: the composer keeps its layout under them', () => {
    assert.equal(composerMode(booted()), 'compact')
    assert.equal(composerMode(toggleMenu(booted())), 'compact')
    assert.equal(composerMode(openPicker(booted())), 'compact')
  })

  it('keeps its layout through a dictation: tapping record never resizes it', () => {
    assert.equal(composerMode(beginRecording(booted())), 'compact')
    assert.equal(composerMode(beginTranscribing(beginRecording(booted()))), 'compact')
    const drafted = setDraft(booted(), 'half a thought')
    assert.equal(composerMode(beginRecording(drafted)), 'expanded')
  })
})

describe('parentPath', () => {
  it('goes up one level, to the root at the top', () => {
    assert.equal(parentPath('/home/u/p'), '/home/u')
    assert.equal(parentPath('/home/'), '/')
    assert.equal(parentPath('/'), null)
  })
})

describe('folderLabel', () => {
  it('names a folder and where it sits, home as a tilde', () => {
    assert.deepEqual(folderLabel('/home/u/projects/pichat', HOME), {
      name: 'pichat',
      where: '~/projects',
    })
    assert.deepEqual(folderLabel('/home/u/conversations', HOME), {
      name: 'conversations',
      where: '~',
    })
  })

  it('keeps absolute parents outside home', () => {
    assert.deepEqual(folderLabel('/sdcard/Download', HOME), { name: 'Download', where: '/sdcard' })
    assert.deepEqual(folderLabel('/sdcard', HOME), { name: 'sdcard', where: '/' })
  })

  it('names home and the root on their own', () => {
    assert.deepEqual(folderLabel('/home/u/', HOME), { name: '~', where: '' })
    assert.deepEqual(folderLabel('/', HOME), { name: '/', where: '' })
  })
})

describe('the header', () => {
  it('names the search or trash page while it is open, over the chat it covers', () => {
    const chat = resumeSession(booted(), 'r1', SCRATCH, [])
    assert.deepEqual(headerText(openSearch(chat)), { title: 'Sessions', subtitle: '' })
    assert.deepEqual(headerText(openTrash(booted())), { title: 'Trash', subtitle: '' })
  })

  it('says just New chat on home, with no line under it', () => {
    assert.deepEqual(headerText(booted()), { title: 'New chat', subtitle: '' })
  })

  it('shows the picked directory under the title as soon as it is selected', () => {
    assert.deepEqual(headerText(pickDirectory(booted(), '/home/u/p/x')), {
      title: 'New chat',
      subtitle: '~/p/x',
    })
  })

  it('shows no line under the title when the picked directory is the default', () => {
    assert.deepEqual(headerText(pickDirectory(booted(), SCRATCH)), {
      title: 'New chat',
      subtitle: '',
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

describe('photo attachments in the composer', () => {
  /**
   * @param {string} data
   * @returns {{ data: string, mimeType: string }}
   */
  const photo = (data) => ({ data, mimeType: 'image/png' })

  it('adds photos up to ten, then ignores more', () => {
    let state = booted()
    const eleven = 'abcdefghijk'.split('')
    for (const data of eleven) state = addAttachment(state, photo(data))
    assert.deepEqual(
      state.attachments.map((each) => each.data),
      eleven.slice(0, 10),
    )
  })

  it('removes a chosen photo', () => {
    const keep = photo('a')
    const drop = photo('b')
    const state = removeAttachment(addAttachment(addAttachment(booted(), keep), drop), drop)
    assert.deepEqual(state.attachments, [keep])
  })

  it('moves attachments into the turn when it begins and clears the composer', () => {
    const state = addAttachment(booted(), photo('a'))
    const begun = beginTurn(state, 'see this')
    assert.deepEqual(begun.turns, [{ role: 'user', text: 'see this', images: [photo('a')] }])
    assert.deepEqual(begun.attachments, [])
  })

  it('blocks photos a text-only model cannot see', () => {
    const glm = {
      provider: 'zai-coding-cn',
      id: 'glm-5.3',
      name: 'GLM 5.3',
      input: ['text'],
      thinkingLevels: ['low', 'high', 'max'],
    }
    const vision = { ...glm, id: 'glm-5.4', input: ['text', 'image'] }
    const withPhoto = addAttachment(newSession(booted(), 's1', SCRATCH, glm), photo('a'))
    assert.equal(photosBlocked(withPhoto), true)
    assert.equal(photosBlocked(addAttachment(booted(), photo('a'))), false)
    assert.equal(photosBlocked({ ...withPhoto, model: vision }), false)
  })
})

describe('model switching', () => {
  const glm = {
    provider: 'zai-coding-cn',
    id: 'glm-5.3',
    name: 'GLM 5.3',
    input: ['text'],
    thinkingLevels: ['low', 'high', 'max'],
  }
  const vision = {
    provider: 'zai-coding-cn',
    id: 'glm-5.4',
    name: 'GLM 5.4',
    input: ['text', 'image'],
    thinkingLevels: ['low', 'high', 'max'],
  }

  it('adopts the session model from a snapshot', () => {
    let state = newSession(booted(), 's1', SCRATCH)
    state = applyWire(state, {
      type: 'snapshot',
      running: false,
      messages: [],
      model: glm,
    })
    assert.deepEqual(state.model, glm)
  })

  it('choosing a model adopts it and closes the sheet', () => {
    let state = openModels(newSession(booted(), 's1', SCRATCH, glm))
    state = chooseModel(state, vision)
    assert.deepEqual(state.model, vision)
    assert.equal(state.modelSheet.open, false)
  })

  it('opens and closes the model sheet', () => {
    let state = openModels(booted())
    assert.equal(state.modelSheet.open, true)
    state = closeModels(state)
    assert.equal(state.modelSheet.open, false)
  })

  it('returns home with no model of its own, keeping the photo draft', () => {
    const state = addAttachment(newSession(booted(), 's1', SCRATCH, vision), {
      data: 'a',
      mimeType: 'image/png',
    })
    const home = backToHome(state)
    assert.equal(home.model, null)
    assert.equal(home.attachments.length, 1)
  })

  it('follows the stream when the chat moves to another model mid-reply', () => {
    let state = newSession(booted(), 's1', SCRATCH, glm)
    state = applyWire(state, { type: 'model', model: vision })
    assert.deepEqual(state.model, vision)
  })
})

describe('model choices', () => {
  const glm = {
    provider: 'zai-coding-cn',
    id: 'glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    input: ['text', 'image'],
    thinkingLevels: ['low', 'high', 'max'],
  }
  const PROJECT = '/home/u/p/x'

  it('ranks the choices for the mode of the folder a chat runs in', () => {
    assert.equal(choiceMode(booted()), 'conversation')
    assert.equal(choiceMode(pickDirectory(booted(), PROJECT)), 'project')
    assert.equal(choiceMode(newSession(booted(), 's1', PROJECT, glm)), 'project')
  })

  // Pi RC's first choice is GLM-5.3 Flash · Max (owner decision 2026-12-19, assets/model-plan.js).
  it("shows the mode's first choice on home before any chat exists", () => {
    assert.equal(currentChoice(booted())?.label, CHOICES.conversation[0]?.label)
    assert.equal(chipLabel(pickDirectory(booted(), PROJECT)), 'GLM-5.3 Flash · Max')
    assert.equal(chipLabel(pickDirectory(booted(), SCRATCH)), 'GLM-5.3 Flash · Max')
  })

  it('keeps the first choice on home while the plan is out of quota: every choice draws on it', () => {
    const state = setOut(pickDirectory(booted(), PROJECT), { 'zai-coding-cn': 5 })
    assert.equal(chipLabel(state), 'GLM-5.3 Flash · Max')
  })

  it('keeps a choice picked on home, and drops it on returning home from a chat', () => {
    const choice = /** @type {import('../assets/model-plan.js').Choice} */ (CHOICES.project[2])
    let state = pickChoice(openModels(pickDirectory(booted(), PROJECT)), choice)
    assert.equal(state.modelSheet.open, false)
    assert.equal(chipLabel(state), choice.label)
    state = backToHome(newSession(state, 's1', PROJECT, glm))
    assert.equal(state.pick, null)
  })

  it("names an open chat's choice from its model and effort", () => {
    const state = chooseThinking(newSession(booted(), 's1', PROJECT, glm), 'max')
    assert.equal(currentChoice(state)?.label, 'GLM-5.3 Flash · Max')
    assert.equal(chipLabel(state), 'GLM-5.3 Flash · Max')
  })

  it('names a model and effort outside the ranking plainly', () => {
    const state = chooseThinking(newSession(booted(), 's1', PROJECT, glm), 'low')
    assert.equal(currentChoice(state), null)
    assert.equal(chipLabel(state), 'GLM-5.3-Flash · Low')
  })

  it("keeps the plan's quota as the server last reported it", () => {
    assert.deepEqual(setOut(booted(), { 'zai-coding-cn': 5 }).out, { 'zai-coding-cn': 5 })
  })
})

describe('the effort level', () => {
  const glm = {
    provider: 'zai-coding-cn',
    id: 'glm-5.3',
    name: 'GLM 5.3',
    input: ['text'],
    thinkingLevels: ['low', 'high', 'max'],
  }

  it('a new chat starts with no level until its snapshot names one', () => {
    assert.equal(newSession(booted(), 's1', SCRATCH, glm).thinking, null)
  })

  it('adopts the thinking level from a snapshot', () => {
    let state = newSession(booted(), 's1', SCRATCH, glm)
    state = applyWire(state, { type: 'snapshot', running: false, messages: [], thinking: 'high' })
    assert.equal(state.thinking, 'high')
  })

  it('keeps the level when a snapshot omits it', () => {
    let state = chooseThinking(newSession(booted(), 's1', SCRATCH, glm), 'max')
    state = applyWire(state, { type: 'snapshot', running: false, messages: [] })
    assert.equal(state.thinking, 'max')
  })

  it('changes the effort when the session confirms it', () => {
    const state = chooseThinking(newSession(booted(), 's1', SCRATCH, glm), 'max')
    assert.equal(state.thinking, 'max')
  })

  it('follows the stream when the level changes elsewhere', () => {
    let state = newSession(booted(), 's1', SCRATCH, glm)
    state = applyWire(state, { type: 'thinking', level: 'low' })
    assert.equal(state.thinking, 'low')
  })
})

describe('long-press menus', () => {
  /** A chat whose segments are: 0 user, 1 activity, 2 pi's text reply. */
  const chat = () => ({
    ...newSession(booted(), 's1', SCRATCH),
    turns: /** @type {import('../assets/conversation.js').Turn[]} */ ([
      { role: 'user', text: 'hello' },
      {
        role: 'assistant',
        error: null,
        blocks: [
          { type: 'thinking', text: 'hm' },
          { type: 'text', text: '**hi** there' },
        ],
      },
    ]),
  })

  it('starts with no menu and nothing picked', () => {
    assert.equal(initialState().contextMenu, null)
    assert.equal(initialState().textPick, null)
  })

  it("opens a recent's menu, asking before anything is deleted", () => {
    const recent = { id: 's9', title: 'old chat', modified: 1 }
    let state = openRecentMenu(setRecents(booted(), [recent]), recent)
    assert.deepEqual(state.contextMenu, {
      kind: 'recent',
      id: 's9',
      title: 'old chat',
      confirming: false,
    })
    state = confirmDelete(state)
    assert.equal(state.contextMenu?.kind === 'recent' && state.contextMenu.confirming, true)
    assert.deepEqual(state.recents, [recent], 'confirming alone deletes nothing')
  })

  it('closes a menu without acting', () => {
    const recent = { id: 's9', title: 'old chat', modified: 1 }
    assert.equal(closeContextMenu(openRecentMenu(booted(), recent)).contextMenu, null)
  })

  it('forgets a deleted session: gone from recents, menu closed', () => {
    const doomed = { id: 's9', title: 'old chat', modified: 1 }
    const recents = [doomed, { id: 's8', title: 'keep me', modified: 2 }]
    const state = forgetSession(openRecentMenu(setRecents(chat(), recents), doomed), 's9')
    assert.deepEqual(
      state.recents.map((recent) => recent.id),
      ['s8'],
    )
    assert.equal(state.contextMenu, null)
    assert.equal(state.view, 'chat', 'deleting another chat keeps the open one')
  })

  it('finds a long-pressed chat among recents or, failing that, search results', () => {
    const recent = { id: 's9', title: 'old chat', modified: 1 }
    const hit = { id: 's7', title: 'build triage', modified: 5, cwd: '/tmp', snippet: 'x' }
    const searched = setSearchResults(
      setSearchQuery(openSearch(setRecents(booted(), [recent])), 'b'),
      'b',
      [hit],
    )
    assert.equal(findChat(searched, 's9'), recent)
    assert.equal(findChat(searched, 's7'), hit)
    assert.equal(findChat(searched, 'nope'), undefined)
  })

  it('holds the long-pressed chat until its menu closes, through the confirm step', () => {
    const recent = { id: 's9', title: 'old chat', modified: 1 }
    let state = openRecentMenu(setRecents(booted(), [recent]), recent)
    assert.equal(heldChat(state), 's9')
    state = confirmDelete(state)
    assert.equal(heldChat(state), 's9', 'still held while asking to confirm')
    assert.equal(heldChat(closeContextMenu(state)), null)
    assert.equal(heldChat(forgetSession(state, 's9')), null)
    assert.equal(heldChat(startTextPick(booted(), pick)), null, 'picking text holds no chat')
  })

  it('forgets a chat deleted from search: gone from results, search stays open', () => {
    const hit = { id: 's7', title: 'build triage', modified: 5, cwd: '/tmp', snippet: '' }
    const keep = { ...hit, id: 's6' }
    let state = setSearchResults(setSearchQuery(openSearch(booted()), 'build'), 'build', [
      hit,
      keep,
    ])
    state = forgetSession(openRecentMenu(state, hit), 's7')
    assert.deepEqual(
      state.search.results.map((each) => each.id),
      ['s6'],
    )
    assert.equal(state.search.open, true)
    assert.equal(state.contextMenu, null)
  })

  it('returns home when the open session is the one deleted', () => {
    const state = forgetSession(
      setRecents(chat(), [{ id: 's1', title: 'this', modified: 1 }]),
      's1',
    )
    assert.equal(state.view, 'home')
    assert.equal(state.sessionId, null)
    assert.deepEqual(state.recents, [])
  })
})

describe('the back gesture', () => {
  it('closes the topmost overlay first, one per press', () => {
    let state = openDrawer(booted())
    state = openRecentMenu(state, { id: 's9', title: 'old', modified: 1 })
    state = dismissTop(state)
    assert.equal(state.contextMenu, null)
    assert.equal(state.drawerOpen, true, 'only the top overlay closes')
    state = dismissTop(state)
    assert.equal(state.drawerOpen, false)
  })

  it('ends text picking, and closes sheets, pickers and the + menu', () => {
    assert.equal(dismissTop(startTextPick(booted(), pick)).textPick, null)
    assert.equal(dismissTop(openModels(booted())).modelSheet.open, false)
    assert.equal(dismissTop(openPicker(booted())).picker.open, false)
    assert.equal(dismissTop(toggleMenu(booted())).menuOpen, false)
  })

  it('leaves the state untouched when nothing is open, so the app may go to the background', () => {
    const state = booted()
    assert.equal(dismissTop(state), state)
  })
})

describe('the drawer swipe', () => {
  const photo = (/** @type {string} */ data) => ({ data, mimeType: 'image/png' })

  it('finds plain chat free of overlays above the drawer', () => {
    assert.equal(overlayAboveDrawer(booted()), false)
    assert.equal(overlayAboveDrawer(openDrawer(booted())), false)
  })

  it('finds every overlay above the drawer occupied', () => {
    assert.equal(overlayAboveDrawer(openPreview(booted(), [photo('a')], 0)), true)
    assert.equal(overlayAboveDrawer(startTextPick(booted(), pick)), true)
    assert.equal(
      overlayAboveDrawer(openRecentMenu(booted(), { id: 's9', title: 'old', modified: 1 })),
      true,
    )
    assert.equal(overlayAboveDrawer(openSearch(booted())), true)
    assert.equal(overlayAboveDrawer(openTrash(booted())), true)
    assert.equal(overlayAboveDrawer(openUsage(booted())), true)
    assert.equal(overlayAboveDrawer(openModels(booted())), true)
    assert.equal(overlayAboveDrawer(openPicker(booted())), true)
    assert.equal(overlayAboveDrawer(toggleMenu(booted())), true)
  })
})

describe('chat search', () => {
  const hit = { id: 's7', title: 'build triage', modified: 5, cwd: '/tmp', snippet: '' }

  it('starts closed and empty', () => {
    assert.deepEqual(initialState().search, {
      open: false,
      query: '',
      results: [],
      answered: null,
      picked: null,
    })
  })

  it('opens fresh every time, as a page in the drawer’s place', () => {
    let state = openDrawer(booted())
    state = setSearchResults(setSearchQuery(openSearch(state), 'old'), 'old', [hit])
    state = openSearch(closeSearch(state))
    assert.deepEqual(state.search, {
      open: true,
      query: '',
      results: [],
      answered: null,
      picked: null,
    })
    assert.equal(state.drawerOpen, false)
  })

  it('keeps the previous results while a new query is in flight, so nothing flickers', () => {
    let state = setSearchResults(setSearchQuery(openSearch(booted()), 'bui'), 'bui', [hit])
    state = setSearchQuery(state, 'build')
    assert.equal(state.search.query, 'build')
    assert.deepEqual(state.search.results, [hit])
  })

  it('records which query the shown results answer, so "no matches" never shows early', () => {
    let state = setSearchQuery(openSearch(booted()), 'zebra')
    assert.equal(state.search.answered, null)
    state = setSearchResults(state, 'zebra', [])
    assert.equal(state.search.answered, 'zebra')
  })

  it('drops results that answer an older query', () => {
    let state = setSearchQuery(openSearch(booted()), 'build')
    state = setSearchResults(state, 'bui', [hit])
    assert.deepEqual(state.search.results, [])
  })

  it('clears results when the query is emptied', () => {
    let state = setSearchResults(setSearchQuery(openSearch(booted()), 'b'), 'b', [hit])
    assert.deepEqual(setSearchQuery(state, '  ').search.results, [])
  })

  it('closes on Back, back to the chat', () => {
    const state = dismissTop(openSearch(openDrawer(booted())))
    assert.equal(state.search.open, false)
    assert.equal(state.drawerOpen, false)
  })
})

describe('picking chats in search', () => {
  const hits = ['s7', 's6', 's5'].map((id, i) => ({
    id,
    title: `chat ${id}`,
    modified: i,
    cwd: '/tmp',
    snippet: '',
  }))
  const searching = () =>
    setSearchResults(setSearchQuery(openSearch(openDrawer(booted())), 'chat'), 'chat', hits)
  const picking = () => {
    const [first] = hits
    assert.ok(first)
    return pickChat(openRecentMenu(searching(), first), 's7')
  }

  it("starts picking from a chat's menu with that chat picked, closing the menu", () => {
    const state = picking()
    assert.deepEqual(state.search.picked, ['s7'])
    assert.equal(state.contextMenu, null)
  })

  it('toggles chats in and out, ending when the last one is unpicked', () => {
    let state = togglePicked(picking(), 's5')
    assert.deepEqual(state.search.picked, ['s7', 's5'])
    state = togglePicked(state, 's7')
    assert.deepEqual(state.search.picked, ['s5'])
    assert.equal(togglePicked(state, 's5').search.picked, null)
  })

  it('keeps the picked chats while the query changes', () => {
    const state = setSearchQuery(togglePicked(picking(), 's6'), 'other')
    assert.deepEqual(state.search.picked, ['s7', 's6'])
  })

  it('asks before deleting the picked chats, deleting nothing yet', () => {
    const state = confirmDeletePicked(togglePicked(picking(), 's6'))
    assert.deepEqual(state.contextMenu, { kind: 'chats', ids: ['s7', 's6'] })
    assert.equal(state.search.results.length, 3)
    assert.equal(
      confirmDeletePicked(searching()).contextMenu,
      null,
      'nothing picked, nothing asked',
    )
  })

  it('forgets the deleted chats everywhere and stops picking', () => {
    let state = setRecents(picking(), [{ id: 's6', title: 'chat s6', modified: 1 }])
    state = forgetSessions(confirmDeletePicked(togglePicked(state, 's6')), ['s7', 's6'])
    assert.deepEqual(
      state.search.results.map((hit) => hit.id),
      ['s5'],
    )
    assert.deepEqual(state.recents, [])
    assert.equal(state.search.picked, null)
    assert.equal(state.contextMenu, null)
    assert.equal(state.search.open, true)
  })

  it('stops picking on Back before closing the search, and on reopening', () => {
    let state = dismissTop(picking())
    assert.equal(state.search.picked, null)
    assert.equal(state.search.open, true)
    assert.equal(endPicking(picking()).search.picked, null)
    assert.equal(openSearch(closeSearch(picking())).search.picked, null)
  })
})

describe('chat names', () => {
  it('adopts the name the server gives the chat, in the header and the drawer', () => {
    let state = setRecents(newSession(booted(), 's1', SCRATCH), [
      { id: 's1', title: 'raw first message text', modified: 1 },
    ])
    state = beginTurn(state, 'raw first message text')
    state = applyWire(state, { type: 'title', title: 'Spain Visa Woes' })
    assert.equal(state.sessionTitle, 'Spain Visa Woes')
    assert.equal(headerText(state).title, 'Spain Visa Woes')
    assert.equal(state.recents[0]?.title, 'Spain Visa Woes')
  })

  it('learns the name from a snapshot when it came after the stream closed', () => {
    const state = applyWire(newSession(booted(), 's1', SCRATCH), {
      type: 'snapshot',
      running: false,
      messages: [],
      title: 'Build Triage',
    })
    assert.equal(state.sessionTitle, 'Build Triage')
  })

  it('forgets the name when another chat opens or the user goes home', () => {
    const named = applyWire(newSession(booted(), 's1', SCRATCH), { type: 'title', title: 'X' })
    assert.equal(newSession(named, 's2', SCRATCH).sessionTitle, null)
    assert.equal(backToHome(named).sessionTitle, null)
  })
})

describe('running a command from the chat box', () => {
  it('knows a draft is a command as soon as it starts with ! or !!', () => {
    assert.equal(setDraft(booted(), '!ls').composer.shell, 'shared')
    assert.equal(setDraft(booted(), ' !!ls').composer.shell, 'private')
    assert.equal(setDraft(booted(), '!').composer.shell, 'shared')
    assert.equal(setDraft(booted(), 'ls !').composer.shell, null)
    assert.equal(booted().composer.shell, null)
  })

  it('streams while the command runs, adding no message of yours', () => {
    const chat = newSession(booted(), 's1', SCRATCH)
    const running = beginShell(setDraft(chat, ''))
    assert.equal(running.status, 'streaming')
    assert.deepEqual(running.turns, chat.turns)
    assert.equal(running.error, null)
  })
})

describe('the bottom tabs', () => {
  it('marks the chat tab while no search or trash is open', () => {
    assert.equal(activeTab(booted()), 'chat')
    assert.equal(activeTab(newSession(booted(), 's1', SCRATCH)), 'chat')
  })

  it('marks search or trash while its sheet is open', () => {
    assert.equal(activeTab(openSearch(booted())), 'sessions')
    assert.equal(activeTab(openTrash(booted())), 'trash')
  })

  it('closes the drawer when search or trash opens, since they are pages under it', () => {
    assert.equal(openSearch(openDrawer(booted())).drawerOpen, false)
    assert.equal(openTrash(openDrawer(booted())).drawerOpen, false)
  })

  it('shows one page at a time: search and trash replace each other', () => {
    const trash = openTrash(openSearch(booted()))
    assert.equal(trash.search.open, false)
    assert.equal(activeTab(trash), 'trash')
    const search = openSearch(trash)
    assert.equal(search.trash.open, false)
    assert.equal(activeTab(search), 'sessions')
  })

  it('takes tab swipes on the tab pages only, not over a menu, sheet, drawer or pick', () => {
    assert.equal(tabSwipeBlocked(booted()), false)
    assert.equal(tabSwipeBlocked(openSearch(booted())), false)
    assert.equal(tabSwipeBlocked(openTrash(booted())), false)
    assert.equal(tabSwipeBlocked(openDrawer(booted())), true)
    assert.equal(tabSwipeBlocked(openUsage(booted())), true)
    assert.equal(tabSwipeBlocked(openModels(booted())), true)
    assert.equal(tabSwipeBlocked(toggleMenu(booted())), true)
    assert.equal(tabSwipeBlocked({ ...booted(), textPick: /** @type {any} */ ({}) }), true)
  })

  it('goes back to the chat from search or trash on the chat tab', () => {
    assert.equal(activeTab(toChatTab(openSearch(booted()))), 'chat')
    assert.equal(activeTab(toChatTab(openTrash(booted()))), 'chat')
  })

  it('steps aside while the keyboard is up or text is being picked', () => {
    assert.equal(showsTabs(booted()), true)
    assert.equal(showsTabs(setComposerFocus(booted(), true)), false)
    assert.equal(showsTabs({ ...booted(), textPick: /** @type {any} */ ({}) }), false)
  })
})

describe('chat usage', () => {
  const usage = {
    context: { tokens: 34000, window: 200000, percent: 17 },
    tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 },
    cost: 0.5,
    messages: { user: 1, assistant: 1 },
    toolCalls: 0,
  }

  it("holds the open chat's usage, and forgets it with the chat", () => {
    const state = setUsage(newSession(booted(), 's1', SCRATCH), 's1', usage)
    assert.deepEqual(state.usage, usage)
    assert.equal(newSession(state, 's2', SCRATCH).usage, null)
    assert.equal(backToHome(state).usage, null)
  })

  it('keeps the usage when the chat already open is opened again', () => {
    const state = setUsage(newSession(booted(), 's1', SCRATCH), 's1', usage)
    assert.deepEqual(resumeSession(state, 's1', SCRATCH, []).usage, usage)
  })

  it('ignores usage that arrives for a chat no longer open', () => {
    const state = newSession(booted(), 's2', SCRATCH)
    assert.equal(setUsage(state, 's1', usage), state)
  })

  it('opens and closes the usage sheet; Back closes it', () => {
    const state = openUsage(newSession(booted(), 's1', SCRATCH))
    assert.equal(state.usageOpen, true)
    assert.equal(closeUsage(state).usageOpen, false)
    assert.equal(dismissTop(state).usageOpen, false)
  })
})

describe('the photo preview', () => {
  /** @param {string} data */
  const photo = (data) => ({ data, mimeType: 'image/png' })
  const photos = [photo('a'), photo('b'), photo('c')]

  it('opens on the chosen photo of its set', () => {
    const state = openPreview(newSession(booted(), 's1', SCRATCH), photos, 1)
    assert.deepEqual(state.preview, { photos, index: 1 })
  })

  it('pages through the set without running off either end', () => {
    const state = openPreview(booted(), photos, 0)
    assert.equal(showPreviewPhoto(state, 2).preview?.index, 2)
    assert.equal(showPreviewPhoto(state, 3), state)
    assert.equal(showPreviewPhoto(state, -1), state)
    assert.equal(showPreviewPhoto(booted(), 1).preview, null)
  })

  it('closes on Back before anything underneath it', () => {
    const state = openPreview(openTrash(newSession(booted(), 's1', SCRATCH)), photos, 0)
    const closed = dismissTop(state)
    assert.equal(closed.preview, null)
    assert.equal(closed.trash.open, true)
    assert.equal(closePreview(state).preview, null)
  })

  it("opens a sent message's photos at the one tapped", () => {
    const chat = newSession(booted(), 's1', SCRATCH)
    const state = beginTurn(
      photos.reduce((acc, each) => addAttachment(acc, each), chat),
      'look',
    )
    assert.deepEqual(openMessagePhoto(state, 0, 2).preview, { photos, index: 2 })
  })

  it("opens the photos a reply's tools handed back, across its steps", () => {
    const chat = newSession(booted(), 's1', SCRATCH)
    /** @param {string} id @param {import('../assets/conversation.js').WireImage[]} images */
    const tool = (id, images) => ({
      type: /** @type {const} */ ('tool'),
      id,
      name: 'screenshot_app',
      args: {},
      status: /** @type {const} */ ('done'),
      output: '',
      durationMs: 1,
      images,
    })
    const state = {
      ...chat,
      turns: [
        { role: /** @type {const} */ ('user'), text: 'check it' },
        {
          role: /** @type {const} */ ('assistant'),
          blocks: [tool('t1', [photo('a')]), tool('t2', [photo('b'), photo('c')])],
          error: null,
        },
      ],
    }
    assert.deepEqual(openMessagePhoto(state, 1, 2).preview, { photos, index: 2 })
  })

  it('leaves rows without that photo alone', () => {
    const chat = newSession(booted(), 's1', SCRATCH)
    const state = beginTurn(chat, 'no photos')
    assert.equal(openMessagePhoto(state, 0, 0), state)
    assert.equal(openMessagePhoto(state, 5, 0), state)
  })

  it('closes when the chat changes or the app goes home', () => {
    const state = openPreview(newSession(booted(), 's1', SCRATCH), photos, 0)
    assert.equal(newSession(state, 's2', SCRATCH).preview, null)
    assert.equal(backToHome(state).preview, null)
  })
})

describe('the composer', () => {
  it('rests compact: one row, until the user engages with it', () => {
    assert.equal(composerMode(booted()), 'compact')
  })

  it('expands while focused', () => {
    assert.equal(composerMode(setComposerFocus(booted(), true)), 'expanded')
    assert.equal(composerMode(setComposerFocus(setComposerFocus(booted(), true), false)), 'compact')
  })

  it('stays expanded while it holds a draft or photos', () => {
    assert.equal(composerMode(setDraft(booted(), 'half a thought')), 'expanded')
    assert.equal(composerMode(setDraft(booted(), '   ')), 'compact')
    assert.equal(
      composerMode(addAttachment(booted(), { data: 'a', mimeType: 'image/png' })),
      'expanded',
    )
  })
})

describe('the drawer recents', () => {
  /** @param {number} count */
  const recents = (count) =>
    Array.from({ length: count }, (_, i) => ({ id: `s${i}`, title: `chat ${i}`, modified: i }))

  it('shows the fifteen newest chats and offers more when there are more', () => {
    const { shown, more } = visibleRecents(setRecents(booted(), recents(16)))
    assert.deepEqual(
      shown.map((recent) => recent.id),
      [
        's0',
        's1',
        's2',
        's3',
        's4',
        's5',
        's6',
        's7',
        's8',
        's9',
        's10',
        's11',
        's12',
        's13',
        's14',
      ],
    )
    assert.equal(more, true)
  })

  it('offers no more when everything fits', () => {
    assert.equal(visibleRecents(setRecents(booted(), recents(15))).more, false)
  })

  it('lists ten more chats after each "Show more"', () => {
    const once = showMoreRecents(setRecents(booted(), recents(40)))
    assert.equal(visibleRecents(once).shown.length, 25)
    assert.equal(visibleRecents(showMoreRecents(once)).shown.length, 35)
  })

  it('stops offering more once every loaded chat is shown', () => {
    const state = showMoreRecents(setRecents(booted(), recents(20)))
    assert.deepEqual(visibleRecents(state), { shown: state.recents, more: false })
  })

  it('loads a page beyond what the drawer shows, so it knows whether more exist', () => {
    assert.equal(recentsToLoad(booted()), 40)
    const deep = showMoreRecents(showMoreRecents(showMoreRecents(booted())))
    assert.equal(recentsToLoad(deep), 55)
  })
})

describe('the trash', () => {
  const gone = [
    { id: 't1', title: 'deleted chat', modified: 100, cwd: SCRATCH, trashedAt: 300 },
    { id: 't2', title: 'older one', modified: 50, cwd: SCRATCH, trashedAt: 200 },
  ]

  it('opens as a page, closing the drawer, with nothing listed until the trash loads', () => {
    const state = openTrash(openDrawer(booted()))
    assert.equal(state.trash.open, true)
    assert.equal(state.trash.chats, null)
    assert.equal(state.drawerOpen, false)
  })

  it('lists the deleted chats it was given', () => {
    assert.deepEqual(setTrash(openTrash(booted()), gone).trash.chats, gone)
  })

  it('keeps the last list while reopening, so it never flashes empty', () => {
    const reopened = openTrash(closeTrash(setTrash(openTrash(booted()), gone)))
    assert.deepEqual(reopened.trash, { open: true, chats: gone, picked: null })
  })

  it('offers to restore a deleted chat from its menu', () => {
    const state = openTrashedMenu(setTrash(openTrash(booted()), gone), 't1')
    assert.deepEqual(state.contextMenu, { kind: 'trashed', id: 't1', title: 'deleted chat' })
  })

  it('opens no menu for a chat no longer in the trash', () => {
    const state = setTrash(openTrash(booted()), gone)
    assert.equal(openTrashedMenu(state, 'nope'), state)
  })

  it('drops a restored chat from the list and closes its menu', () => {
    const state = forgetTrashed(openTrashedMenu(setTrash(openTrash(booted()), gone), 't1'), ['t1'])
    assert.equal(state.contextMenu, null)
    assert.deepEqual(
      state.trash.chats?.map((chat) => chat.id),
      ['t2'],
    )
  })

  it("starts picking from a deleted chat's menu, with that chat picked", () => {
    const state = pickTrashed(openTrashedMenu(setTrash(openTrash(booted()), gone), 't1'), 't1')
    assert.equal(state.contextMenu, null)
    assert.deepEqual(state.trash.picked, ['t1'])
  })

  it('picks and unpicks chats; unpicking the last one stops picking', () => {
    const picking = pickTrashed(setTrash(openTrash(booted()), gone), 't1')
    assert.deepEqual(toggleTrashedPick(picking, 't2').trash.picked, ['t1', 't2'])
    assert.equal(toggleTrashedPick(picking, 't1').trash.picked, null)
  })

  it('drops every restored chat and stops picking', () => {
    const picking = toggleTrashedPick(pickTrashed(setTrash(openTrash(booted()), gone), 't1'), 't2')
    const state = forgetTrashed(picking, ['t1', 't2'])
    assert.deepEqual(state.trash.chats, [])
    assert.equal(state.trash.picked, null)
  })

  it('reopens without leftover picks', () => {
    const picking = pickTrashed(setTrash(openTrash(booted()), gone), 't1')
    assert.equal(openTrash(closeTrash(picking)).trash.picked, null)
  })

  it('stops picking with Back before closing the sheet', () => {
    const picking = pickTrashed(setTrash(openTrash(booted()), gone), 't1')
    const stopped = dismissTop(picking)
    assert.equal(stopped.trash.picked, null)
    assert.equal(stopped.trash.open, true)
    assert.equal(endTrashPicking(picking).trash.picked, null)
  })

  it('closes with Back after its menu, back to the chat', () => {
    const menu = openTrashedMenu(setTrash(openTrash(openDrawer(booted())), gone), 't1')
    const sheet = dismissTop(menu)
    assert.equal(sheet.contextMenu, null)
    assert.equal(sheet.trash.open, true)
    const chat = dismissTop(sheet)
    assert.equal(chat.trash.open, false)
    assert.equal(chat.drawerOpen, false)
  })
})

describe('sending while a reply runs', () => {
  /** @returns {import('../assets/state.js').ChatState} */
  const streaming = () => beginTurn(newSession(booted(), 's1', SCRATCH), 'first')

  it('shows the messages waiting for the agent, and drops them once it settles', () => {
    const waiting = applyWire(streaming(), { type: 'queue', messages: ['also this'] })
    assert.deepEqual(waiting.queued, ['also this'])
    assert.deepEqual(applyWire(waiting, { type: 'settled' }).queued, [])
  })

  it('rebuilds the queue from the replayed stream after a snapshot', () => {
    const waiting = applyWire(streaming(), { type: 'queue', messages: ['also this'] })
    assert.deepEqual(
      applyWire(waiting, { type: 'snapshot', running: true, messages: [] }).queued,
      [],
    )
  })

  it('starts every chat with nothing queued', () => {
    const waiting = applyWire(streaming(), { type: 'queue', messages: ['x'] })
    assert.deepEqual(newSession(waiting, 's2', SCRATCH).queued, [])
    assert.deepEqual(backToHome(waiting).queued, [])
  })

  it('moves a picked-up message into the transcript as the user turn', () => {
    const picked = applyWire(streaming(), { type: 'user_message', text: 'also this' })
    assert.deepEqual(picked.turns.at(-1), { role: 'user', text: 'also this' })
  })

  it('offers Send while the composer holds a draft or photos, Stop when it is empty', () => {
    assert.equal(sendButtonMode(booted()), 'send')
    assert.equal(sendButtonMode(streaming()), 'stop')
    assert.equal(sendButtonMode(setDraft(streaming(), 'wait, also')), 'send')
    assert.equal(sendButtonMode(setDraft(streaming(), '  ')), 'stop')
    assert.equal(
      sendButtonMode(addAttachment(streaming(), { data: 'a', mimeType: 'image/png' })),
      'send',
    )
  })

  it('keeps Send while the mic records, even over a streaming reply: the mic is the only Stop', () => {
    const dictating = beginRecording(setVoice(streaming(), { status: 'ready' }))
    assert.equal(micTap(dictating.voice), 'stop')
    assert.equal(sendButtonMode(dictating), 'send')
  })

  it('queues a message by clearing the composer, leaving the reply streaming', () => {
    const before = addAttachment(setDraft(streaming(), 'more'), {
      data: 'a',
      mimeType: 'image/png',
    })
    const after = queueTurn(before)
    assert.equal(after.status, 'streaming')
    assert.deepEqual(after.attachments, [])
    assert.deepEqual(after.turns, before.turns)
  })

  it('puts the messages a stop handed back into the composer, after any draft', () => {
    assert.equal(restoredDraft('', ['one', 'two']), 'one\n\ntwo')
    assert.equal(restoredDraft('mine', ['one']), 'mine\n\none')
    assert.equal(restoredDraft('mine', []), 'mine')
  })
})

describe('rebuilding the transcript', () => {
  const chat = () =>
    resumeSession(booted(), 's1', '/home/u/p/x', [
      { role: 'user', text: 'hi' },
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 't1', name: 'bash', args: { command: 'ls' } },
          { type: 'text', text: 'hello' },
        ],
      },
    ])

  it('keeps the transcript when only the rest of the app changed, like the drawer opening', () => {
    const state = chat()
    assert.equal(
      sameTranscript(transcriptInputs(state, ''), transcriptInputs(openDrawer(state), '')),
      true,
    )
  })

  it('rebuilds it once the chat, what the rows show, the reply or the queue change', () => {
    const state = chat()
    const before = transcriptInputs(state, '')
    for (const next of [
      { ...state, sessionId: 's2' },
      applyWire(
        applyWire(applyWire(state, { type: 'message_start' }), {
          type: 'block_start',
          index: 0,
          kind: 'text',
        }),
        { type: 'block_delta', index: 0, delta: 'he' },
      ),
      { ...state, status: /** @type {const} */ ('streaming') },
      { ...state, queued: ['and also'] },
      toggleExpanded(state, 'a1'),
    ]) {
      assert.equal(sameTranscript(before, transcriptInputs(next, '')), false)
    }
  })

  it('keeps it while thinking streams into a closed activity row', () => {
    let state = applyWire(chat(), { type: 'message_start' })
    state = applyWire(state, { type: 'block_start', index: 0, kind: 'thinking' })
    const before = transcriptInputs(state, '')
    const next = applyWire(state, { type: 'block_delta', index: 0, delta: 'more thought' })
    assert.equal(sameTranscript(before, transcriptInputs(next, '')), true)
  })

  it('rebuilds it when a block starts or finishes closing, and on the first render', () => {
    const state = chat()
    assert.equal(sameTranscript(transcriptInputs(state, ''), transcriptInputs(state, 'a1')), false)
    assert.equal(sameTranscript(null, transcriptInputs(state, '')), false)
  })

  it('prints a disclosure animating out as still shown, marked so the rebuild remakes it', () => {
    const state = { ...chat(), expanded: ['a1'] }
    const openParts = /** @type {string[]} */ (
      JSON.parse(transcriptInputs(state, '').print[1] ?? '[]')
    )
    const closing = transcriptInputs({ ...chat(), expanded: [] }, 'a1')
    const closingParts = /** @type {string[]} */ (JSON.parse(closing.print[1] ?? '[]'))
    assert.deepEqual(closingParts, [...openParts, 'closing'], 'content stays, a marker joins')
    assert.equal(sameTranscript(transcriptInputs(state, ''), closing), false)
  })

  it('marks a row whose step is animating out, not just the whole row', () => {
    const state = { ...chat(), expanded: ['a1', 'a1:0'] }
    const openParts = /** @type {string[]} */ (
      JSON.parse(transcriptInputs(state, '').print[1] ?? '[]')
    )
    const closingStep = transcriptInputs({ ...chat(), expanded: ['a1'] }, 'a1:0')
    const closingParts = /** @type {string[]} */ (JSON.parse(closingStep.print[1] ?? '[]'))
    assert.deepEqual(closingParts, [...openParts, 'closing'])
  })

  it('takes the closing keys raw: a session-prefixed key closes nothing', () => {
    const closed = transcriptInputs(chat(), '')
    const prefixed = transcriptInputs(chat(), 's1|a1')
    assert.deepEqual(prefixed.print, closed.print)
  })
})

describe('picking text in the chat', () => {
  it('starts on a word, closing any menu', () => {
    const recent = { id: 's9', title: 'old chat', modified: 1 }
    const state = startTextPick(toggleMenu(openRecentMenu(booted(), recent)), pick)
    assert.deepEqual(state.textPick, pick)
    assert.equal(state.contextMenu, null)
    assert.equal(state.menuOpen, false)
  })

  it('moves', () => {
    const moved = { ...pick, to: 9 }
    assert.deepEqual(setTextPick(startTextPick(booted(), pick), moved).textPick, moved)
  })

  it('ends on request, and with the chat it was in', () => {
    const state = startTextPick(booted(), pick)
    assert.equal(endTextPick(state).textPick, null)
    assert.equal(backToHome(state).textPick, null)
    assert.equal(newSession(state, 's2', '/tmp').textPick, null)
  })

  it('ignores moves when nothing is being picked', () => {
    const state = booted()
    assert.equal(setTextPick(state, pick), state)
  })
})

describe('voice input', () => {
  it('starts idle and unknown, outside the overlay stack', () => {
    const state = booted()
    assert.equal(state.voice.status, 'unknown')
    assert.equal(state.voice.phase, 'idle')
    assert.equal(overlayAboveDrawer(state), false)
  })

  it('folds the server status in', () => {
    const state = setVoice(booted(), {
      status: 'ready',
      settingUp: false,
      log: ['Voice input is ready.'],
    })
    assert.equal(state.voice.status, 'ready')
    assert.deepEqual(state.voice.log, ['Voice input is ready.'])
  })

  it('opens and closes its setup sheet, dismissing from the top', () => {
    const open = openVoiceSheet(booted())
    assert.equal(open.voice.open, true)
    assert.equal(overlayAboveDrawer(open), true)
    const closed = dismissTop(open)
    assert.equal(closed.voice.open, false)
  })

  it('walks the recording phases and clears a stale error on the next tap', () => {
    const ready = setVoice(booted(), { status: 'ready', settingUp: false, log: [] })
    const failed = finishVoice(ready, 'whisper-cli failed')
    assert.equal(failed.voice.error, 'whisper-cli failed')
    const recording = beginRecording(failed)
    assert.equal(recording.voice.phase, 'recording')
    assert.equal(recording.voice.error, null)
    const transcribing = beginTranscribing(recording)
    assert.equal(transcribing.voice.phase, 'transcribing')
    const done = finishVoice(transcribing, null)
    assert.equal(done.voice.phase, 'idle')
    assert.equal(done.voice.error, null)
  })
})

describe('the artifact viewer', () => {
  const leaf = { id: 'a1', title: 'Leaf', language: 'react' }

  it('opens an artifact over the chat and closes back', () => {
    const opened = openArtifact(initialState(), leaf)
    assert.deepEqual(opened.viewer, leaf)
    assert.equal(closeViewer(opened).viewer, null)
    assert.equal(initialState().viewer, null)
  })

  it('dismisses as the topmost overlay, above the photo preview', () => {
    const withPreview = openPreview(initialState(), [{ data: 'aGk', mimeType: 'image/png' }], 0)
    const opened = openArtifact(withPreview, leaf)
    const dismissed = dismissTop(opened)
    assert.equal(dismissed.viewer, null)
    assert.notEqual(dismissed.preview, null, 'the preview underneath stays')
  })

  it('keeps the drawer swipe deferred while it is open', () => {
    assert.equal(overlayAboveDrawer(openArtifact(initialState(), leaf)), true)
    assert.equal(overlayAboveDrawer(initialState()), false)
  })

  it('leaves home when Back goes home', () => {
    assert.equal(backToHome(openArtifact(initialState(), leaf)).viewer, null)
  })
})
