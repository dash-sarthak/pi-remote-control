/**
 * @typedef {{
 *   header: HTMLElement, back: HTMLButtonElement, banner: HTMLElement,
 *   sessionsPane: HTMLElement, pickerPane: HTMLElement, workspaceSelect: HTMLSelectElement,
 *   addWorkspace: HTMLButtonElement, newButton: HTMLButtonElement,
 *   browserPane: HTMLElement, browserPath: HTMLElement,
 *   browserUp: HTMLButtonElement, browserClose: HTMLButtonElement, browserList: HTMLElement,
 *   browserUse: HTMLButtonElement, newFolderForm: HTMLFormElement, newFolderInput: HTMLInputElement,
 *   sessionList: HTMLElement, transcript: HTMLElement, chatPane: HTMLElement,
 *   composer: HTMLFormElement, textarea: HTMLTextAreaElement, sendButton: HTMLButtonElement,
 * }} Refs
 */

/**
 * @param {string} tag
 * @param {string} className
 * @param {...(Node | string)} children
 * @returns {HTMLElement}
 */
const el = (tag, className, ...children) => {
  const node = document.createElement(tag)
  node.className = className
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

/**
 * @param {string} className
 * @param {...(Node | string)} children
 * @returns {HTMLButtonElement}
 */
const button = (className, ...children) =>
  /** @type {HTMLButtonElement} */ (el('button', className, ...children))

/**
 * @param {import('./state.js').Message} message
 * @returns {HTMLElement}
 */
const messageView = (message) => {
  const bubble = el('div', `bubble ${message.role}`)
  if (message.role === 'assistant') {
    for (const tool of message.tools) {
      bubble.append(
        el(
          'span',
          `tool ${tool.running ? 'running' : 'done'}`,
          `${tool.running ? '' : '✓'} ${tool.name}`,
        ),
      )
    }
  }
  if (message.text !== '') bubble.append(el('span', 'text', message.text))
  return bubble
}

/**
 * Build the persistent skeleton inside the mount point.
 *
 * @param {HTMLElement} root
 * @returns {Refs}
 */
export const buildSkeleton = (root) => {
  const back = button('back', '←')
  const header = el('header', 'app-header', back, el('h1', 'title', 'PiTalk'))

  const banner = el('div', 'banner hidden', el('span', 'banner-text'), button('dismiss', '×'))

  const workspaceSelect = /** @type {HTMLSelectElement} */ (document.createElement('select'))
  const addWorkspace = button('secondary', '＋ Add workspace')
  const newButton = button('secondary', '＋ New session')
  const sessionList = el('ul', 'session-list')
  const pickerPane = el('main', 'picker', workspaceSelect, addWorkspace, newButton, sessionList)

  const browserPath = el('div', 'browser-path', '')
  const browserUp = button('browser-up', '↑')
  const browserClose = button('browser-close', 'Cancel')
  const browserList = el('ul', 'session-list browser-list')
  const browserUse = button('primary', 'Use this folder')
  const newFolderInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  newFolderInput.placeholder = 'new folder name'
  newFolderInput.autocomplete = 'off'
  newFolderInput.spellcheck = false
  const newFolderForm = /** @type {HTMLFormElement} */ (
    el('form', 'workspace-form', newFolderInput, button('primary', 'Create'))
  )
  const browserPane = el(
    'main',
    'picker browser',
    el('div', 'browser-bar', browserClose, browserPath, browserUp),
    browserList,
    newFolderForm,
    browserUse,
  )
  browserPane.hidden = true

  const sessionsPane = el('div', 'sessions-swap', pickerPane, browserPane)
  const transcript = el('div', 'transcript')
  const textarea = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'))
  textarea.rows = 2
  textarea.placeholder = 'Message…'
  const sendButton = button('send', '↑')
  sendButton.type = 'submit'
  const composer = /** @type {HTMLFormElement} */ (document.createElement('form'))
  composer.className = 'composer'
  composer.append(el('div', 'composer-shell', textarea, sendButton))
  const chatPane = el('main', 'chat', transcript, composer)
  chatPane.hidden = true

  root.replaceChildren(header, banner, sessionsPane, chatPane)
  return {
    header,
    back,
    banner,
    sessionsPane,
    pickerPane,
    workspaceSelect,
    addWorkspace,
    newButton,
    browserPane,
    browserPath,
    browserUp,
    browserClose,
    browserList,
    browserUse,
    newFolderForm,
    newFolderInput,
    sessionList,
    transcript,
    chatPane,
    composer,
    textarea,
    sendButton,
  }
}

/**
 * Render the state into the persistent skeleton.
 *
 * @param {Refs} refs
 * @param {import('./state.js').ChatState} current
 * @param {{ pinned: boolean }} scroll whether the transcript stays at the bottom
 * @returns {void}
 */
export const renderApp = (refs, current, { pinned }) => {
  const inChat = current.view === 'chat'
  refs.back.toggleAttribute('hidden', !inChat)
  refs.sessionsPane.hidden = inChat
  refs.chatPane.hidden = !inChat

  refs.banner.querySelector('.banner-text')?.replaceChildren(String(current.error ?? ''))
  refs.banner.classList.toggle('hidden', current.error === null)

  const browserOpen = current.browser.open
  refs.pickerPane.hidden = browserOpen
  refs.browserPane.hidden = !browserOpen

  if (
    refs.workspaceSelect.value !== (current.cwd ?? '') ||
    refs.workspaceSelect.length !== current.workspaces.length
  ) {
    refs.workspaceSelect.replaceChildren(
      ...current.workspaces.map((/** @type {string} */ workspace) => {
        const option = document.createElement('option')
        option.value = workspace
        option.textContent =
          workspace === current.defaultWorkspace
            ? 'conversations (scratch)'
            : workspace.split('/').at(-1) || workspace
        return option
      }),
    )
    refs.workspaceSelect.value = current.cwd ?? ''
  }

  refs.browserPath.replaceChildren(current.browser.path ?? '…')

  refs.browserList.replaceChildren(
    ...current.browser.dirs.map((/** @type {string} */ name) => {
      const item = el('li', 'session-item dir-item', el('span', 'session-title', name))
      item.setAttribute('data-dir', name)
      return item
    }),
  )

  refs.sessionList.replaceChildren(
    ...current.sessions.map((/** @type {{ id: string, title: string }} */ session) => {
      const item = el('li', 'session-item', el('span', 'session-title', session.title))
      item.setAttribute('data-id', session.id)
      return item
    }),
  )

  refs.transcript.replaceChildren(...current.messages.map(messageView))
  if (pinned) refs.transcript.scrollTop = refs.transcript.scrollHeight

  refs.sendButton.textContent = current.status === 'streaming' ? '■' : '↑'
  refs.sendButton.style.fontSize = current.status === 'streaming' ? '0.75rem' : ''
}
