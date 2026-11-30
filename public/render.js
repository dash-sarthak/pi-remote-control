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
          `${tool.running ? '…' : '✓'} ${tool.name}`,
        ),
      )
    }
  }
  if (message.text !== '') bubble.append(el('span', 'text', message.text))
  return bubble
}

/**
 * The DOM references renderApp updates. The skeleton is built once and
 * never replaced, so inputs keep focus and scroll position across renders.
 * @typedef {{
 *   header: HTMLElement, back: HTMLButtonElement, banner: HTMLElement,
 *   sessionsPane: HTMLElement, projectSelect: HTMLSelectElement, newButton: HTMLElement,
 *   sessionList: HTMLElement, transcript: HTMLElement, chatPane: HTMLElement,
 *   composer: HTMLFormElement, textarea: HTMLTextAreaElement, sendButton: HTMLButtonElement,
 * }} Refs
 */

/**
 * Build the persistent skeleton inside the mount point.
 *
 * @param {HTMLElement} root
 * @returns {Refs}
 */
export const buildSkeleton = (root) => {
  const back = /** @type {HTMLButtonElement} */ (el('button', 'back', '←'))
  const header = el('header', 'app-header', back, el('h1', 'title', 'PiTalk'))

  const banner = el('div', 'banner hidden', el('span', 'banner-text'), el('button', 'dismiss', '×'))

  const projectSelect = /** @type {HTMLSelectElement} */ (document.createElement('select'))
  const newButton = el('button', 'new-session', '＋ New session')
  const sessionList = el('ul', 'session-list')
  const sessionsPane = el('main', 'sessions', projectSelect, newButton, sessionList)

  const transcript = el('div', 'transcript')
  const textarea = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'))
  textarea.rows = 2
  textarea.placeholder = 'Message…'
  const sendButton = /** @type {HTMLButtonElement} */ (el('button', 'send', 'Send'))
  sendButton.type = 'submit'
  const composer = /** @type {HTMLFormElement} */ (document.createElement('form'))
  composer.className = 'composer'
  composer.append(textarea, sendButton)
  const chatPane = el('main', 'chat', transcript, composer)
  chatPane.hidden = true

  root.replaceChildren(header, banner, sessionsPane, chatPane)
  return {
    header,
    back,
    banner,
    sessionsPane,
    projectSelect,
    newButton,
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
 * @returns {void}
 */
export const renderApp = (refs, current) => {
  const inChat = current.view === 'chat'
  refs.back.toggleAttribute('hidden', !inChat)
  refs.sessionsPane.hidden = inChat
  refs.chatPane.hidden = !inChat

  refs.banner.querySelector('.banner-text')?.replaceChildren(String(current.error ?? ''))
  refs.banner.classList.toggle('hidden', current.error === null)

  if (refs.projectSelect.value !== (current.cwd ?? '')) {
    refs.projectSelect.replaceChildren(
      ...current.projects.map((/** @type {string} */ project) => {
        const option = document.createElement('option')
        option.value = project
        option.textContent = project.split('/').at(-1) ?? project
        return option
      }),
    )
    refs.projectSelect.value = current.cwd ?? ''
  }

  refs.sessionList.replaceChildren(
    ...current.sessions.map((/** @type {{ id: string, title: string }} */ session) => {
      const item = el('li', 'session-item', el('span', 'session-title', session.title))
      item.setAttribute('data-id', session.id)
      return item
    }),
  )

  refs.transcript.replaceChildren(...current.messages.map(messageView))
  refs.transcript.scrollTop = refs.transcript.scrollHeight

  refs.sendButton.textContent = current.status === 'streaming' ? 'Stop' : 'Send'
}
