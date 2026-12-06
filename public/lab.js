import { RENDERERS } from './lab-boards.js'

/**
 * The design lab: a hidden in-app surface for reviewing redesign candidates
 * ("artboards") at real scale on the real WebView, in the spirit of an
 * artboard canvas. Opened by holding the drawer's π logo; a `?lab` query
 * boots the lab instead of the chat app. Temporary tooling for the Metro
 * redesign, not a product feature.
 *
 * @typedef {'home' | 'chats' | 'chat'} LabScreen
 * @typedef {{ id: string, name: string, tagline: string, accent: string }} Artboard
 */

/** Every artboard shows these screens, in this order. @type {LabScreen[]} */
export const SCREENS = ['home', 'chats', 'chat']

/** The redesign candidates under review. @type {Artboard[]} */
export const ARTBOARDS = [
  {
    id: 'pivot',
    name: 'pivot',
    tagline: 'pure windows phone — type is the chrome',
    accent: '#00b4e0',
  },
  {
    id: 'panorama',
    name: 'panorama',
    tagline: 'metro × zune — cropped editorial headlines',
    accent: '#e3008c',
  },
  {
    id: 'tenfoot',
    name: 'ten-foot',
    tagline: 'metro × media center — the blue-gradient heritage',
    accent: '#8dc63f',
  },
]

/**
 * Step through a ring of `count` artboards; deltas of any size wrap.
 *
 * @param {number} index
 * @param {number} delta
 * @param {number} count
 * @returns {number}
 */
export const cycle = (index, delta, count) => (index + delta + count) % count

/** How far a finger travels sideways before a swipe changes the artboard. */
const SWIPE_PX = 64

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
 * @param {string} label
 * @param {string} text
 * @returns {HTMLButtonElement}
 */
const button = (className, label, text) => {
  const node = /** @type {HTMLButtonElement} */ (el('button', className, text))
  node.type = 'button'
  node.setAttribute('aria-label', label)
  return node
}

/**
 * Mount the lab into the app root: an artboard stage, a bar with variant
 * navigation, a screen toggle and the way back to the chat app.
 *
 * @param {HTMLElement} root
 */
export const bootLab = (root) => {
  if (document.querySelector('link[href="styles/lab.css"]') === null) {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = 'styles/lab.css'
    document.head.append(link)
  }

  let variant = 0
  /** @type {LabScreen} */
  let screen = SCREENS[0] ?? 'chats'

  const stage = el('div', 'lab-stage')
  const name = el('div', 'lab-name')
  const tagline = el('div', 'lab-tagline')
  const prev = button('lab-nav', 'previous artboard', '‹')
  const next = button('lab-nav', 'next artboard', '›')
  const exit = button('lab-exit', 'back to pichat', '✕')
  const screenButtons = SCREENS.map((each) => button('lab-screen', `show ${each}`, each))
  const bar = el(
    'div',
    'lab-bar',
    el('div', 'lab-row', prev, el('div', 'lab-meta', name, tagline), next),
    el('div', 'lab-row', el('div', 'lab-screens', ...screenButtons), exit),
  )
  const lab = el('div', 'lab', stage, bar)

  const draw = (/** @type {1 | -1 | 0} */ direction) => {
    const artboard = ARTBOARDS[variant]
    if (artboard === undefined) return
    const render = RENDERERS[artboard.id]?.[screen]
    if (render === undefined) return
    lab.style.setProperty('--lab-accent', artboard.accent)
    name.textContent = `${artboard.name} · ${variant + 1}/${ARTBOARDS.length}`
    tagline.textContent = artboard.tagline
    for (const [index, each] of screenButtons.entries()) {
      each.classList.toggle('on', SCREENS[index] === screen)
    }
    const board = render()
    if (direction !== 0) {
      board.classList.add(direction === 1 ? 'lab-from-right' : 'lab-from-left')
    }
    stage.replaceChildren(board)
  }

  prev.addEventListener('click', () => {
    variant = cycle(variant, -1, ARTBOARDS.length)
    draw(-1)
  })
  next.addEventListener('click', () => {
    variant = cycle(variant, 1, ARTBOARDS.length)
    draw(1)
  })
  for (const [index, each] of screenButtons.entries()) {
    each.addEventListener('click', () => {
      const picked = SCREENS[index]
      if (picked === undefined || picked === screen) return
      screen = picked
      draw(0)
    })
  }
  exit.addEventListener('click', () => location.assign(location.pathname))

  // Touch events, not pointer events: this WebView suppresses pointerdown
  // on touches that move, so a swipe never starts a pointer stream (the
  // drawer's drag learned the same lesson — see drawerdrag.js).
  let origin = { x: 0, y: 0 }
  stage.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0]
      if (touch !== undefined) origin = { x: touch.clientX, y: touch.clientY }
    },
    { passive: true },
  )
  stage.addEventListener('touchend', (event) => {
    const touch = event.changedTouches[0]
    if (touch === undefined) return
    const dx = touch.clientX - origin.x
    const dy = touch.clientY - origin.y
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return
    variant = cycle(variant, dx < 0 ? 1 : -1, ARTBOARDS.length)
    draw(dx < 0 ? 1 : -1)
  })

  root.replaceChildren(lab)
  draw(0)
}
