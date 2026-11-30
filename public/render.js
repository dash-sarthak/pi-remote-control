import * as md from './markdown.js'
import { keepPinned } from './scroll.js'

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   modified: number,
 *   cwd?: string,
 * }} Recent
 */

/**
 * @typedef {{
 *   header: HTMLElement, back: HTMLButtonElement, menu: HTMLButtonElement, banner: HTMLElement,
 *   homePane: HTMLElement, greetingEl: HTMLElement, homeForm: HTMLFormElement,
 *   homeInput: HTMLTextAreaElement, homeSend: HTMLButtonElement,
 *   drawerPane: HTMLElement, scrim: HTMLElement,
 *   workspaceSelect: HTMLSelectElement, addWorkspace: HTMLButtonElement, newButton: HTMLButtonElement,
 *   browserPane: HTMLElement, browserPath: HTMLElement, browserUp: HTMLButtonElement,
 *   browserClose: HTMLButtonElement, browserList: HTMLElement, browserUse: HTMLButtonElement,
 *   newFolderForm: HTMLFormElement, newFolderInput: HTMLInputElement,
 *   recentsList: HTMLElement,
 *   transcript: HTMLElement, chatPane: HTMLElement,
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

/** @returns {HTMLElement} the inline π mark */
const logo = () => {
  const span = el('span', 'logo')
  span.innerHTML =
    '<svg viewBox="0 0 48 48" aria-hidden="true"><text x="24" y="33" text-anchor="middle" font-size="34" font-style="italic" font-family="Georgia, serif" fill="currentColor">π</text></svg>'
  return span
}

/**
 * @param {md.Inline[]} parts
 * @param {Document} d
 * @returns {Node[]}
 */
const inlineNodes = (parts, d) =>
  parts.map((part) => {
    if (part.type === 'bold') return el('strong', '', part.text)
    if (part.type === 'italic') return el('em', '', part.text)
    if (part.type === 'code') return el('code', '', part.text)
    if (part.type === 'link') {
      const a = d.createElement('a')
      a.href = part.url ?? ''
      a.textContent = part.text
      a.className = 'md-link'
      return a
    }
    return d.createTextNode(part.text)
  })

/**
 * Render markdown blocks into DOM nodes. Only the AST survives; model
 * output can never inject raw markup.
 *
 * @param {string} source
 * @param {Document} d
 * @returns {Node[]}
 */
const markdownNodes = (source, d) => {
  /** @type {Node[]} */
  const nodes = []
  for (const block of md.parseMarkdown(source)) {
    if (block.type === 'paragraph') {
      const p = d.createElement('p')
      for (const node of inlineNodes(md.parseInline(block.text ?? ''), d)) p.append(node)
      nodes.push(p)
    } else if (block.type === 'heading') {
      const h = d.createElement('h3')
      h.textContent = block.text ?? ''
      nodes.push(h)
    } else if (block.type === 'code') {
      const pre = d.createElement('pre')
      pre.append(el('code', '', block.text ?? ''))
      nodes.push(pre)
    } else if (block.type === 'list') {
      const listEl = d.createElement(block.ordered ? 'ol' : 'ul')
      for (const item of block.items ?? []) {
        const li = d.createElement('li')
        for (const node of inlineNodes(md.parseInline(item), d)) li.append(node)
        listEl.append(li)
      }
      nodes.push(listEl)
    }
  }
  return nodes
}

/** @returns {HTMLElement} the animated three-dot loading mark */
const dots = () => el('span', 'dots', el('i', ''), el('i', ''), el('i', ''))

/**
 * The thinking/activity row: dots + label while streaming, a quiet row
 * once finished; chevron expands thinking text and tool chips.
 * @param {import('./state.js').Message} message
 * @param {boolean} isStreaming
 * @param {number} index
 * @returns {HTMLElement | null}
 */
const activityView = (message, isStreaming, /** @type {number} */ index) => {
  if (message.role !== 'assistant') return null
  const thinking = message.thinking ?? ''
  if (!isStreaming && thinking === '') return null
  const runningTool = isStreaming ? message.tools.find((tool) => tool.running) : undefined
  const label = runningTool !== undefined ? `Running ${runningTool.name}` : 'Thinking'
  const row = button(
    'activity',
    ...(isStreaming ? [dots()] : []),
    el('span', 'activity-label', label),
    el('span', 'chevron', '›'),
  )
  row.setAttribute('aria-expanded', String(message.open === true))
  row.setAttribute('data-activity', String(index))
  const wrap = el('div', 'activity-wrap', row)
  if (message.open === true) {
    const detail = el('div', 'activity-detail')
    if (thinking !== '') detail.append(el('div', 'thinking-text', thinking))
    if (message.tools.length > 0) {
      const chips = el('div', 'tool-list')
      for (const tool of message.tools) {
        chips.append(
          el(
            'span',
            `tool ${tool.running ? 'running' : 'done'}`,
            `${tool.running ? '' : '✓'} ${tool.name}`,
          ),
        )
      }
      detail.append(chips)
    }
    wrap.append(detail)
  }
  return wrap
}

/**
 * @param {import('./state.js').Message} message
 * @param {boolean} isStreaming
 * @param {number} index
 * @param {Document} d
 * @returns {HTMLElement}
 */
const messageView = (message, isStreaming, /** @type {number} */ index, d) => {
  const wrap = el('div', `message ${message.role}`)
  if (message.role === 'user') {
    wrap.append(el('div', 'bubble user', message.text))
    return wrap
  }
  const activity = activityView(message, isStreaming, index)
  if (activity !== null) wrap.append(activity)
  if (message.text !== '') {
    const body = el('div', 'bubble assistant md')
    for (const node of markdownNodes(message.text, d)) body.append(node)
    wrap.append(body)
  }
  return wrap
}

/**
 * Build the persistent skeleton inside the mount point.
 *
 * @param {HTMLElement} root
 * @returns {Refs}
 */
export const buildSkeleton = (root) => {
  const back = button('back', '←')
  const menu = button('menu', '☰')
  const header = el('header', 'app-header', back, menu, el('h1', 'title', 'PiTalk'))
  const banner = el('div', 'banner hidden', el('span', 'banner-text'), button('dismiss', '×'))

  // home
  const greetingEl = el('div', 'greeting', '')
  const homeInput = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'))
  homeInput.rows = 2
  homeInput.placeholder = 'Message PiTalk…'
  const homeSend = button('send', '↑')
  homeSend.type = 'submit'
  const homeForm = /** @type {HTMLFormElement} */ (document.createElement('form'))
  homeForm.className = 'composer'
  homeForm.append(el('div', 'composer-shell', homeInput, homeSend))
  const homePane = el('main', 'home', el('div', 'home-center', logo(), greetingEl), homeForm)
  homePane.hidden = true

  // drawer
  const workspaceSelect = /** @type {HTMLSelectElement} */ (document.createElement('select'))
  const addWorkspace = button('secondary', '＋ Add workspace')
  const newButton = button('secondary', '＋ New session')
  const recentsLabel = el('div', 'drawer-label', 'Recents')
  const recentsList = el('ul', 'recents')
  const browserPath = el('div', 'browser-path', '')
  const browserUp = button('browser-up', '↑')
  const browserClose = button('browser-close', 'Cancel')
  const browserList = el('ul', 'browser-list')
  const browserUse = button('primary', 'Use this folder')
  const newFolderInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  newFolderInput.placeholder = 'new folder name'
  newFolderInput.autocomplete = 'off'
  newFolderInput.spellcheck = false
  const newFolderForm = /** @type {HTMLFormElement} */ (
    el('form', 'workspace-form', newFolderInput, button('primary', 'Create'))
  )
  const browserPane = el(
    'div',
    'browser',
    el('div', 'browser-bar', browserClose, browserPath, browserUp),
    browserList,
    newFolderForm,
    browserUse,
  )
  browserPane.hidden = true
  const drawerPane = el(
    'aside',
    'drawer',
    el('div', 'drawer-title', 'PiTalk'),
    el('div', 'drawer-label', 'Workspaces'),
    workspaceSelect,
    addWorkspace,
    newButton,
    browserPane,
    recentsLabel,
    recentsList,
  )
  const scrim = el('div', 'scrim hidden')
  drawerPane.hidden = true

  // chat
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

  root.replaceChildren(header, banner, homePane, chatPane, drawerPane, scrim)
  return {
    header,
    back,
    menu,
    banner,
    homePane,
    greetingEl,
    homeForm,
    homeInput,
    homeSend,
    drawerPane,
    scrim,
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
    recentsList,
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
 * @param {{ pinned: boolean, greeting: string }} opts
 * @returns {void}
 */
export const renderApp = (refs, current, { pinned, greeting }) => {
  const inChat = current.view === 'chat'
  refs.homePane.hidden = inChat
  refs.chatPane.hidden = !inChat
  refs.back.toggleAttribute('hidden', !inChat)

  refs.banner.querySelector('.banner-text')?.replaceChildren(String(current.error ?? ''))
  refs.banner.classList.toggle('hidden', current.error === null)

  refs.greetingEl.replaceChildren(greeting)
  refs.drawerPane.hidden = !current.drawerOpen
  refs.scrim.classList.toggle('hidden', !current.drawerOpen)

  if (refs.workspaceSelect.length !== current.workspaces.length) {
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
  }
  refs.workspaceSelect.value = current.cwd ?? ''

  const browserOpen = current.browser.open
  refs.browserPane.hidden = !browserOpen
  for (const node of [
    refs.workspaceSelect,
    refs.addWorkspace,
    refs.newButton,
    refs.recentsList,
    ...Array.from(refs.drawerPane.querySelectorAll('.drawer-label')),
  ]) {
    ;/** @type {HTMLElement} */ (node).toggleAttribute('hidden', browserOpen)
  }
  refs.browserPath.replaceChildren(current.browser.path ?? '…')

  refs.browserList.replaceChildren(
    ...current.browser.dirs.map((/** @type {string} */ name) => {
      const item = el('li', 'session-item dir-item', el('span', 'session-title', name))
      item.setAttribute('data-dir', name)
      return item
    }),
  )

  refs.recentsList.replaceChildren(
    ...current.recents.map((/** @type {Recent} */ recent) => {
      const isProject = recent.cwd !== undefined && recent.cwd !== current.defaultWorkspace
      const item = el('li', 'session-item recent-item', el('span', 'session-title', recent.title))
      if (isProject) item.append(el('span', 'project-mark', '</>'))
      item.setAttribute('data-id', recent.id)
      item.setAttribute('data-cwd', recent.cwd ?? '')
      return item
    }),
  )

  const isStreaming = current.status === 'streaming'
  refs.transcript.replaceChildren(
    ...current.messages.map((/** @type {import('./state.js').Message} */ message, index) =>
      messageView(message, isStreaming && index === current.messages.length - 1, index, document),
    ),
  )
  refs.transcript.scrollTop = keepPinned(refs.transcript, pinned)

  refs.sendButton.textContent = current.status === 'streaming' ? '■' : '↑'
  refs.sendButton.style.fontSize = current.status === 'streaming' ? '0.75rem' : ''
  refs.homeSend.textContent = current.status === 'streaming' ? '■' : '↑'
  refs.homeSend.style.fontSize = current.status === 'streaming' ? '0.75rem' : ''
}
