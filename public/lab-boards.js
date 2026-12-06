/**
 * The artboards of the design lab: static mock screens of PiChat's two key
 * surfaces — the chats list and one conversation — rendered once per
 * redesign candidate. Pure DOM building, no app state; the mock content
 * mirrors real usage so the candidates are judged on realistic text.
 *
 * @typedef {import('./lab.js').LabScreen} LabScreen
 */

const CHATS = [
  { title: 'metro redesign — pick a direction', meta: 'projects/pichat', time: 'now', live: true },
  { title: 'why is the build red?', meta: 'projects/pichat', time: '4m', live: false },
  { title: "what's the time in ohio right now", meta: 'conversations', time: '3h', live: false },
  { title: 'plan the APK shell', meta: 'projects/pichat', time: '2d', live: false },
]

const ASK = 'the typecheck gate is red again — what broke?'
const REPLY =
  'The typecheck fails in server.mjs — the res parameter lost its JSDoc annotation during the refactor. Add the @param back and the gate goes green.'
const CODE = 'const sendJson = (res, status, body) => {\n  res.writeHead(status, headers)'
const TOOL = 'bash — just check 2>&1 | tail -20'
const CHAT_TITLE = 'why is the build red?'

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
 * One message of a mock conversation.
 *
 * @param {string} prefix variant class prefix: pv, pa or wmc
 * @param {'you' | 'pi'} speaker
 * @param {...Node} body
 * @returns {HTMLElement}
 */
const message = (prefix, speaker, ...body) =>
  el(
    'div',
    `${prefix}-msg`,
    el('div', speaker === 'pi' ? `${prefix}-speaker pi` : `${prefix}-speaker`, speaker),
    ...body,
  )

/**
 * The mock composer bar of a variant.
 *
 * @param {string} prefix variant class prefix: pv, pa or wmc
 * @param {string} hint placeholder text
 * @param {string} send the send glyph
 * @returns {HTMLElement}
 */
const composer = (prefix, hint, send) =>
  el(
    'div',
    `${prefix}-composer`,
    el('span', `${prefix}-hint`, hint),
    el('span', `${prefix}-send`, send),
  )

/** The pivot candidate: pure Windows Phone — flat, black, type is the chrome. */
const pivotChats = () =>
  el(
    'div',
    'board pivot',
    el(
      'header',
      'pv-head',
      el('div', 'pv-app', halo(false), 'pichat'),
      el('h1', 'pv-title', 'chats'),
    ),
    el(
      'nav',
      'pv-pivots',
      el('span', 'on', 'recent'),
      el('span', '', 'projects'),
      el('span', '', 'trash'),
    ),
    el(
      'div',
      'pv-list',
      ...CHATS.map((chat) =>
        el(
          'div',
          'pv-row',
          el('div', 'pv-row-title', chat.title),
          el('div', chat.live ? 'pv-row-meta live' : 'pv-row-meta', `${chat.meta} · ${chat.time}`),
        ),
      ),
    ),
  )

/**
 * The assistant's presence mark, after Cortana's halo: two concentric
 * accent rings. `live` sets it breathing, for thinking and streaming;
 * `hero` is the big glowing one the home screen greets with.
 *
 * @param {boolean} live
 * @param {boolean} [hero]
 * @returns {HTMLElement}
 */
const halo = (live, hero = false) =>
  el('span', `pv-halo${live ? ' live' : ''}${hero ? ' hero' : ''}`, el('i', ''))

/**
 * The pivot composer, faithful to Windows Phone: a light input box on the
 * dark UI, with a dark square action button beside it.
 *
 * @returns {HTMLElement}
 */
const pivotComposer = () =>
  el('div', 'pv-composer', el('div', 'pv-field', 'ask me anything'), el('div', 'pv-sendbox', '→'))

/**
 * The pivot home: Cortana's greeting staged at Zune scale — the halo,
 * a giant cropped hello, then the assistant's voice in the accent.
 *
 * @returns {HTMLElement}
 */
const pivotHome = () =>
  el(
    'div',
    'board pivot',
    el(
      'div',
      'pv-hero',
      halo(false, true),
      el('h1', 'pv-hello', 'hello.'),
      el('p', 'pv-ask', 'anything i can do?'),
      el('p', 'pv-try', 'try "why is the build red?"'),
      el('p', 'pv-more', 'see more'),
    ),
    pivotComposer(),
  )

/**
 * The pivot conversation, staged like panorama's: the chat title as a
 * giant cropped headline, airy light body text, code on a thin line,
 * speaker labels with the halo — and a bare hairline composer.
 *
 * @returns {HTMLElement}
 */
const pivotChat = () =>
  el(
    'div',
    'board pivot',
    el('h1', 'pv-chat-head', CHAT_TITLE),
    el(
      'div',
      'pv-thread',
      message('pv', 'you', el('p', 'pv-text', ASK)),
      el(
        'div',
        'pv-msg',
        el('div', 'pv-speaker pi', halo(false), 'pi'),
        el('p', 'pv-text', REPLY),
        el('pre', 'pv-code', CODE),
        el('div', 'pv-tool', el('span', 'pv-tri', '▸'), ` ${TOOL}`),
      ),
      el('div', 'pv-msg', el('div', 'pv-speaker pi live', halo(true), 'pi · thinking')),
    ),
    el(
      'div',
      'pv-composer bare',
      el('span', 'pv-hint', 'type a message'),
      el('span', 'pv-send', '→'),
    ),
  )

/** The panorama home: one giant cropped greeting and nothing else. */
const panoramaHome = () =>
  el(
    'div',
    'board pano',
    el('h1', 'pa-head', 'hello'),
    el('p', 'pa-home-line', 'ask me anything'),
    composer('pa', 'type a message', '↵'),
  )

/** The panorama candidate: Zune-scale cropped headlines, editorial rows. */
const panoramaChats = () =>
  el(
    'div',
    'board pano',
    el('h1', 'pa-head', 'chats'),
    el(
      'div',
      'pa-list',
      ...CHATS.map((chat, index) =>
        el(
          'div',
          'pa-row',
          el('span', 'pa-index', String(index + 1).padStart(2, '0')),
          el(
            'div',
            'pa-row-body',
            el('div', 'pa-title', chat.title),
            el('div', 'pa-meta', `${chat.meta} — ${chat.time}`),
          ),
        ),
      ),
    ),
  )

/** The panorama conversation: a cropped headline and open, quiet text. */
const panoramaChat = () =>
  el(
    'div',
    'board pano',
    el('h1', 'pa-chat-head', CHAT_TITLE),
    el(
      'div',
      'pa-thread',
      message('pa', 'you', el('p', 'pa-text', ASK)),
      message(
        'pa',
        'pi',
        el('p', 'pa-text', REPLY),
        el('pre', 'pa-code', CODE),
        el('div', 'pa-tool', TOOL),
      ),
    ),
    composer('pa', 'type a message', '↵'),
  )

/** The ten-foot home: the gradient, the orb, a thin white greeting. */
const tenfootHome = () =>
  el(
    'div',
    'board wmc',
    el('div', 'wmc-clock', '4:19', el('i', 'wmc-orb', '')),
    el(
      'div',
      'wmc-hero',
      el('h1', 'wmc-ask', 'anything i can do?'),
      el('p', 'wmc-try', 'try "why is the build red?"'),
    ),
    composer('wmc', 'type a message', '→'),
  )

/** The ten-foot candidate: Media Center's blue gradient, categories and tiles. */
const tenfootChats = () =>
  el(
    'div',
    'board wmc',
    el('div', 'wmc-clock', '4:19', el('i', 'wmc-orb', '')),
    el(
      'div',
      'wmc-cats',
      el('div', 'wmc-cat on', 'chats'),
      el(
        'div',
        'wmc-tiles',
        ...CHATS.slice(0, 3).map((chat, index) =>
          el(
            'div',
            index === 0 ? 'wmc-tile on' : 'wmc-tile',
            el('div', 'wmc-tile-title', chat.title),
            el('div', 'wmc-tile-meta', chat.time),
          ),
        ),
      ),
      el('div', 'wmc-cat', 'projects'),
      el('div', 'wmc-cat', 'documents'),
      el('div', 'wmc-cat', 'trash'),
    ),
  )

/** The ten-foot conversation: thin white type over the blue gradient. */
const tenfootChat = () =>
  el(
    'div',
    'board wmc',
    el('div', 'wmc-clock', '4:19', el('i', 'wmc-orb', '')),
    el('div', 'wmc-crumbs', `chats  ›  ${CHAT_TITLE}`),
    el(
      'div',
      'wmc-thread',
      message('wmc', 'you', el('p', 'wmc-text', ASK)),
      message(
        'wmc',
        'pi',
        el('p', 'wmc-text', REPLY),
        el('pre', 'wmc-code', CODE),
        el('div', 'wmc-tool', TOOL),
      ),
    ),
    composer('wmc', 'type a message', '→'),
  )

/**
 * Every candidate's screens, keyed by artboard id then screen.
 *
 * @type {Record<string, Record<LabScreen, () => HTMLElement>>}
 */
export const RENDERERS = {
  pivot: { home: pivotHome, chats: pivotChats, chat: pivotChat },
  panorama: { home: panoramaHome, chats: panoramaChats, chat: panoramaChat },
  tenfoot: { home: tenfootHome, chats: tenfootChats, chat: tenfootChat },
}
