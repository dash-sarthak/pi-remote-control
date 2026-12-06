import * as md from './markdown.js'
import {
  activityChanges,
  activityLabel,
  editDiff,
  replyCopies,
  segmentPhotos,
  segments,
  toolSummary,
} from './conversation.js'
import { compactNumber, formatCost, relativeTime } from './format.js'
import { highlightRanges } from './fuzzy.js'
import { highlight, languageLabel } from './highlight.js'
import { LOGO_PATH, icon } from './icons.js'
import { installCard } from './installs.js'
import { PIVOTS, chatArtifacts, chatMedia, headerSteps, pivotGap } from './pivots.js'
import { buildTextMap, pickedMarkdown, rangeOf } from './textmap.js'
import { wordAt } from './textpick.js'
import { createDisclosures, createEntrances, titleLands } from './motion.js'
import { keepPinned } from './scroll.js'
import {
  headerText,
  heldChat,
  folderLabel,
  joinWorkspacePath,
  recentFolders,
  tildePath,
  sendButtonMode,
  visibleRecents,
  sameTranscript,
  transcriptInputs,
} from './state.js'

/**
 * @typedef {import('./state.js').ChatState} ChatState
 * @typedef {import('./conversation.js').ToolBlock} ToolBlock
 * @typedef {import('./conversation.js').ThinkingBlock} ThinkingBlock
 * @typedef {{ phase: 'opening' | 'closing', delay: number }} DisclosureMotion
 * @typedef {(key: string) => { open: boolean, shown: boolean, motion: DisclosureMotion | undefined }} Disclose
 *   an expandable key's state: open in the app state, shown while open or
 *   animating closed, and its animation if one is running
 * @typedef {{
 *   header: HTMLElement, menu: HTMLButtonElement, title: HTMLElement, subtitle: HTMLElement,
 *   banner: HTMLElement,
 *   pivotRow: HTMLElement, pivotStrip: HTMLElement, pivotPages: HTMLElement, mediaPage: HTMLElement,
 *   shownPivot: { value: { pivot: import('./pivots.js').Pivot, session: string | null } | null },
 *   artifactsPage: HTMLElement, usagePage: HTMLElement,
 *   shownPages: {
 *     turns: import('./conversation.js').Turn[] | null, media: string | null,
 *     artifacts: string | null, opened: string, usage: import('./state.js').ChatUsage | null | undefined,
 *   },
 *   drawerMore: HTMLButtonElement,
 *   homePane: HTMLElement, greetingEl: HTMLElement, chatPane: HTMLElement, chatTop: HTMLElement,
 *   chatPage: HTMLElement,
 *   chatHead: HTMLElement, transcript: HTMLElement,
 *   jumpButton: HTMLButtonElement,
 *   composer: HTMLFormElement, textarea: HTMLTextAreaElement, plus: HTMLButtonElement,
 *   photoRow: HTMLElement, photoInput: HTMLInputElement, menuPhoto: HTMLButtonElement,
 *   documentInput: HTMLInputElement, menuDocument: HTMLButtonElement, shownRow: { value: string | null },
 *   menuModel: HTMLButtonElement, menuModelLabel: HTMLElement,
 *   modelSheet: HTMLElement, modelList: HTMLElement,
 *   effortRow: HTMLElement, effortList: HTMLElement,
 *   sendButton: HTMLButtonElement, attachMenu: HTMLElement, menuDirectory: HTMLButtonElement,
 *   menuSheet: HTMLElement, pickerSheet: HTMLElement,
 *   drawerPane: HTMLElement, drawerNew: HTMLButtonElement, recentsList: HTMLElement, scrim: HTMLElement,
 *   picker: HTMLElement, pickerPanel: HTMLElement, pickerTitle: HTMLElement, pickerWhere: HTMLElement,
 *   pickerSaved: HTMLElement, pickerExplore: HTMLButtonElement, pickerList: HTMLElement,
 *   newFolderInput: HTMLInputElement, createFolder: HTMLButtonElement,
 *   cancelFolder: HTMLButtonElement,
 *   pickerActions: HTMLElement, pickerUp: HTMLButtonElement, pickerUse: HTMLButtonElement,
 *   newFolderButton: HTMLButtonElement,
 *   contextSheet: HTMLElement, contextPanel: HTMLElement, drawerSearch: HTMLButtonElement,
 *   searchSheet: HTMLElement, searchInput: HTMLInputElement, searchClose: HTMLButtonElement,
 *   drawerTrash: HTMLButtonElement, trashSheet: HTMLElement, trashClose: HTMLButtonElement,
 *   trashList: HTMLElement, trashPickBar: HTMLElement, trashPickCount: HTMLElement,
 *   trashPickClose: HTMLButtonElement, trashPickRestore: HTMLButtonElement,
 *   searchResults: HTMLElement, pickBar: HTMLElement, pickCount: HTMLElement,
 *   pickClose: HTMLButtonElement, pickDelete: HTMLButtonElement,
 *   pickStrip: HTMLElement, pickSwap: HTMLButtonElement,
 *   pickStatus: HTMLElement, pickCopy: HTMLButtonElement, pickAsk: HTMLButtonElement,
 *   preview: HTMLElement, previewTrack: HTMLElement, previewCount: HTMLElement,
 *   previewClose: HTMLButtonElement,
 *   shownPreview: { value: import('./conversation.js').WireImage[] | null },
 *   entrances: ReturnType<typeof createEntrances>, disclosures: ReturnType<typeof createDisclosures>,
 *   recentTitles: ReturnType<typeof createEntrances>,
 *   shownTitle: { value: import('./motion.js').ShownTitle | null },
 *   transcriptBuilt: { value: import('./state.js').TranscriptInputs | null },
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
 * A photo from its wire shape (base64 data with a mime type).
 *
 * @param {import('./conversation.js').WireImage} image
 * @returns {HTMLImageElement}
 */
const photoView = (image) => {
  const img = /** @type {HTMLImageElement} */ (el('img', 'photo'))
  img.src = `data:${image.mimeType};base64,${image.data}`
  img.alt = 'photo'
  return img
}

/**
 * @param {string} className
 * @param {string} label accessible name
 * @param {...(Node | string)} children
 * @returns {HTMLButtonElement}
 */
const button = (className, label, ...children) => {
  const node = /** @type {HTMLButtonElement} */ (el('button', className, ...children))
  node.type = 'button'
  node.setAttribute('aria-label', label)
  return node
}

/** @returns {HTMLElement} the inline π mark */
const logo = () => {
  const span = el('span', 'logo')
  span.innerHTML = `<svg viewBox="0 0 4 4" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>`
  return span
}

/** @returns {HTMLElement} the animated three-dot loading mark */
const dots = () => el('span', 'dots', el('i', ''), el('i', ''), el('i', ''))

/**
 * @param {md.Inline[]} parts
 * @returns {Node[]}
 */
const inlineNodes = (parts) =>
  parts.map((part) => {
    if (part.type === 'bold') return el('strong', '', part.text)
    if (part.type === 'italic') return el('em', '', part.text)
    if (part.type === 'code') return el('code', '', part.text)
    if (part.type === 'link') {
      const a = document.createElement('a')
      a.href = part.url ?? ''
      a.textContent = part.text
      a.className = 'md-link'
      return a
    }
    return document.createTextNode(part.text)
  })

/**
 * A Basecoat-style code block: a header with the language and a copy
 * button, over a horizontally scrolling, highlighted listing. The copy
 * button carries the source in `data-copy`; app.js handles the click.
 *
 * @param {string} code
 * @param {string} lang
 * @returns {HTMLElement}
 */
const codeBlock = (code, lang) => {
  const copy = button('code-copy', 'Copy code', icon('copy'), icon('check'))
  copy.setAttribute('data-copy', code)
  const listing = el(
    'code',
    '',
    ...highlight(code, lang).map((token) =>
      token.kind === 'plain' ? token.text : el('span', `tok-${token.kind}`, token.text),
    ),
  )
  const block = el(
    'div',
    'code-block',
    el('header', '', el('span', 'code-lang', languageLabel(lang)), copy),
    el('pre', '', listing),
  )
  block.setAttribute('data-lang', lang)
  return block
}

/**
 * Render markdown into DOM nodes. Only the AST survives; model output can
 * never inject raw markup. Modes:
 *
 * - `full` — chat replies: clickable links, rich code blocks with a copy
 *   button, real tables.
 * - `basic` — thought blocks: paragraphs, headings, lists and inline
 *   styles, code as a plain listing, tables as their rows in plain text.
 *
 * @param {string} source
 * @param {'full' | 'basic'} [mode]
 * @returns {Node[]}
 */
const markdownNodes = (source, mode = 'full') =>
  md.parseMarkdown(source).flatMap((block) => {
    if (block.type === 'paragraph')
      return [el('p', '', ...inlineNodes(md.parseInline(block.text ?? '')))]
    if (block.type === 'heading') return [el('h3', '', block.text ?? '')]
    if (block.type === 'code' && mode !== 'full')
      return [el('pre', '', el('code', '', block.text ?? ''))]
    if (block.type === 'code') return [codeBlock(block.text ?? '', block.lang ?? '')]
    if (block.type === 'table' && mode === 'basic') {
      return (block.rows ?? []).map((row) => el('p', '', row.join(' · ')))
    }
    if (block.type === 'table') {
      const align = block.align ?? []
      const [headerRow, ...bodyRows] = block.rows ?? []
      /**
       * @param {string} tag
       * @param {number} i column index for alignment
       * @param {...(Node | string)} children
       * @returns {HTMLElement}
       */
      const cell = (tag, i, ...children) => {
        const node = el(tag, '', ...children)
        node.style.textAlign = align[i] ?? 'left'
        return node
      }
      return [
        el(
          'div',
          'table-scroll',
          el(
            'table',
            '',
            el(
              'thead',
              '',
              el(
                'tr',
                '',
                ...(headerRow ?? []).map((cellText, i) =>
                  cell('th', i, ...inlineNodes(md.parseInline(cellText))),
                ),
              ),
            ),
            el(
              'tbody',
              '',
              ...bodyRows.map((row) =>
                el(
                  'tr',
                  '',
                  ...row.map((cellText, i) =>
                    cell('td', i, ...inlineNodes(md.parseInline(cellText))),
                  ),
                ),
              ),
            ),
          ),
        ),
      ]
    }
    if (block.type === 'list') {
      return [
        el(
          block.ordered ? 'ol' : 'ul',
          '',
          ...(block.items ?? []).map((item) => el('li', '', ...inlineNodes(md.parseInline(item)))),
        ),
      ]
    }
    return []
  })

/**
 * @param {string} name
 * @returns {import('./icons.js').IconName}
 */
const toolIcon = (name) => {
  if (name === 'bash') return 'terminal'
  if (name === 'read') return 'file'
  if (name === 'edit' || name === 'write') return 'pencil'
  if (name === 'web_search') return 'search'
  return 'wrench'
}

/**
 * @param {ToolBlock} tool
 * @returns {string}
 */
const toolStatus = (tool) => {
  if (tool.status === 'error') return 'Failed'
  if (tool.status === 'running') return 'Running…'
  if (tool.status === 'pending') return 'Waiting'
  return tool.durationMs === null ? 'Done' : `Took ${(tool.durationMs / 1000).toFixed(1)}s`
}

/**
 * Lines added and removed, as a green `+n` and a red `−n`; a zero count is left out.
 *
 * @param {{ added: number, removed: number }} change
 * @returns {HTMLElement}
 */
const changeCounts = ({ added, removed }) =>
  el(
    'span',
    'changes',
    ...(added > 0 ? [el('span', 'added', `+${added}`)] : []),
    ...(removed > 0 ? [el('span', 'removed', `\u2212${removed}`)] : []),
  )

/**
 * A file edit's diff: numbered lines, added ones green, removed ones red.
 *
 * @param {import('./conversation.js').DiffLine[]} lines
 * @returns {HTMLElement}
 */
const diffView = (lines) =>
  el(
    'div',
    'diff',
    ...lines.map((line) =>
      line.kind === 'skip'
        ? el('div', 'diff-line skip', '\u22ef')
        : el(
            'div',
            `diff-line ${line.kind}`,
            el('span', 'diff-number', String(line.number)),
            el(
              'span',
              'diff-sign',
              line.kind === 'add' ? '+' : line.kind === 'remove' ? '\u2212' : ' ',
            ),
            el('span', 'diff-text', line.text),
          ),
    ),
  )

/**
 * The change counts an activity row shows beside its label, when its edits carry diffs.
 *
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @returns {HTMLElement[]}
 */
const changesOf = (steps) => {
  const change = activityChanges(steps)
  return change === null ? [] : [changeCounts(change)]
}

/**
 * One step inside an expanded activity row.
 *
 * @param {ThinkingBlock | ToolBlock} step
 * @param {string} key expansion key of this step
 * @param {Disclose} disclose
 * @returns {HTMLElement}
 */
const stepView = (step, key, disclose) => {
  const isTool = step.type === 'tool'
  const diff = isTool && step.diff !== undefined ? editDiff(step.diff) : null
  const { open, shown, motion } = disclose(key)
  const head = button(
    `step-head${isTool ? ` ${step.status}` : ''}`,
    isTool ? step.name : 'Thinking',
    icon(isTool ? toolIcon(step.name) : 'thought'),
    el(
      'span',
      `step-title${isTool ? ' mono' : ''}`,
      isTool ? toolSummary(step.name, step.args) : 'Thought',
    ),
    ...(diff === null ? [] : [changeCounts(diff)]),
  )
  head.setAttribute('data-toggle', key)
  head.setAttribute('aria-expanded', String(open))
  const item = el('li', `step${open ? ' open' : ''}`, head)
  if (!shown) return item
  if (!isTool) {
    item.append(
      disclosure(
        el('div', 'step-body thinking-text', ...markdownNodes(step.text, 'basic')),
        key,
        motion,
      ),
    )
    return item
  }
  const body = el('div', 'step-body')
  if (diff !== null) body.append(diffView(diff.lines))
  else if (step.output !== '')
    body.append(el('pre', `tool-output${step.status === 'error' ? ' error' : ''}`, step.output))
  body.append(el('div', 'tool-meta', toolStatus(step)))
  item.append(disclosure(body, key, motion))
  return item
}

/**
 * Expanded content in a box that animates its height open or closed, and
 * that collapses its key when tapped (it carries the key's `data-toggle`).
 *
 * @param {HTMLElement} content
 * @param {string} key the expandable key the content belongs to
 * @param {DisclosureMotion | undefined} motion
 * @returns {HTMLElement}
 */
const disclosure = (content, key, motion) => {
  const box = el(
    'div',
    `disclosure${motion === undefined ? '' : ` ${motion.phase}`}`,
    el('div', 'disclosure-inner', content),
  )
  box.setAttribute('data-toggle', key)
  if (motion !== undefined) box.style.animationDelay = `${motion.delay}ms`
  return box
}

/**
 * What a live activity row says while the agent works.
 *
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @returns {string}
 */
const liveLabel = (steps) => {
  const last = steps.at(-1)
  if (last === undefined || last.type === 'thinking') return 'Thinking…'
  return toolSummary(last.name, last.args)
}

/**
 * An activity row, with any images its tools handed back (an app
 * screenshot) shown under it whether or not the steps are open.
 *
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @param {number} index the row's position in `segments`
 * @param {boolean} live
 * @param {Disclose} disclose
 * @returns {HTMLElement}
 */
const activityView = (steps, index, live, disclose) => {
  const key = `a${index}`
  const { open, shown, motion } = disclose(key)
  const chevron = icon('chevronRight')
  if (motion !== undefined) {
    chevron.classList.add(motion.phase)
    chevron.style.animationDelay = `${motion.delay}ms`
  }
  const row = button(
    `activity${live ? ' live' : ''}`,
    'Show steps',
    ...(live ? [dots()] : []),
    el('span', 'activity-label', live ? liveLabel(steps) : activityLabel(steps)),
    ...changesOf(steps),
    chevron,
  )
  row.setAttribute('data-toggle', key)
  row.setAttribute('aria-expanded', String(open))
  const wrap = el('div', 'activity-wrap', row)
  if (shown) {
    const list = el(
      'ol',
      'steps',
      ...steps.map((step, i) => stepView(step, `${key}:${i}`, disclose)),
    )
    wrap.append(disclosure(list, key, motion))
  }
  const photos = galleryOf(segmentPhotos({ kind: 'activity', steps }))
  for (const gallery of photos) gallery.setAttribute('data-segment', String(index))
  wrap.append(...photos)
  wrap.append(
    ...steps.flatMap((step) =>
      step.type === 'tool' && step.name === 'install' ? [installView(step, disclose)] : [],
    ),
  )
  return wrap
}

/**
 * What an Install card's title says in each phase.
 *
 * @type {Record<import('./installs.js').InstallPhase, (names: string) => string>}
 */
const INSTALL_TITLES = {
  checking: (names) => `Install ${names}?`,
  asking: (names) => `Install ${names}?`,
  installing: (names) => `Installing ${names}…`,
  installed: (names) => `Installed ${names}`,
  present: (names) => `Already installed: ${names}`,
  declined: (names) => `Didn't install ${names}`,
  unanswered: (names) => `Didn't install ${names}`,
  failed: (names) => `Could not install ${names}`,
}

/**
 * The Install card an `install` tool call shows under its activity row,
 * open or shut: what would be installed and why, Not now / Install while
 * the tool waits for the tap (`data-install` carries the call id), and how
 * it ended. Once apt has named the packages, tapping the card opens the
 * whole list.
 *
 * @param {ToolBlock} tool
 * @param {Disclose} disclose
 * @returns {HTMLElement}
 */
const installView = (tool, disclose) => {
  const card = installCard(tool)
  const busy = card.phase === 'checking' || card.phase === 'installing'
  const asking = card.phase === 'asking' && tool.status === 'running'
  const extra =
    card.extra.length === 0
      ? []
      : [`+ ${card.extra.length} ${card.extra.length === 1 ? 'package' : 'packages'} it needs`]
  const notes = {
    checking: [card.purpose],
    asking: [card.purpose, ...extra],
    installing: extra,
    installed: extra,
    present: [],
    declined: ['You tapped Not now'],
    unanswered: [card.detail.startsWith('The user pressed Stop') ? 'Stopped' : 'No answer'],
    failed: [card.detail],
  }[card.phase].filter(Boolean)
  const tile = el(
    'span',
    'document-tile',
    icon('package'),
    ...(busy ? [el('span', 'chip-spinner')] : []),
  )
  const text = el(
    'div',
    'document-text',
    el('span', 'install-title', INSTALL_TITLES[card.phase](card.packages.join(', '))),
    ...notes.map((note) => el('span', 'install-note', note)),
  )
  const view = el('div', `install-card ${card.phase}${busy ? ' busy' : ''}`)
  if (card.added.length === 0) {
    view.append(el('div', 'install-head', tile, text))
  } else {
    const key = `install:${tool.id}`
    const { open, shown, motion } = disclose(key)
    const chevron = icon('chevronRight')
    if (motion !== undefined) {
      chevron.classList.add(motion.phase)
      chevron.style.animationDelay = `${motion.delay}ms`
    }
    const head = button('install-head', 'Show packages', tile, text, chevron)
    head.setAttribute('data-toggle', key)
    head.setAttribute('aria-expanded', String(open))
    view.append(head)
    if (shown) {
      const list = el(
        'div',
        'install-packages',
        ...card.added.map((name) =>
          el('span', `install-package${card.packages.includes(name) ? ' asked' : ''}`, name),
        ),
      )
      view.append(disclosure(list, key, motion))
    }
  }
  if (asking) {
    const later = button('secondary', 'Not now', 'Not now')
    later.setAttribute('data-install', tool.id)
    later.setAttribute('data-answer', 'no')
    const install = button('primary', 'Install', 'Install')
    install.setAttribute('data-install', tool.id)
    install.setAttribute('data-answer', 'yes')
    view.append(el('div', 'install-actions', later, install))
  }
  return view
}

/**
 * Transcript thumbnails by photo. The transcript is rebuilt every frame
 * while a reply streams; reusing a photo's element spares decoding a
 * multi-megabyte screenshot again each frame.
 *
 * @type {WeakMap<import('./conversation.js').WireImage, HTMLImageElement>}
 */
const thumbnails = new WeakMap()

/**
 * Photos of a transcript row, grouped so the CSS can lay them out as a
 * collage. Each carries `data-photo`, its index in the row, so a tap can
 * open it.
 *
 * @param {import('./conversation.js').WireImage[]} images
 * @returns {HTMLElement[]}
 */
const galleryOf = (images) =>
  images.length === 0
    ? []
    : [
        el(
          'div',
          'photo-gallery',
          ...images.map((image, i) => {
            const photo = thumbnails.get(image) ?? photoView(image)
            thumbnails.set(image, photo)
            photo.setAttribute('data-photo', String(i))
            return photo
          }),
        ),
      ]

/**
 * @param {ChatState} state
 * @param {Disclose} disclose
 * @returns {HTMLElement[]}
 */
const transcriptNodes = (state, disclose) => {
  const laid = segments(state.turns)
  const streaming = state.status === 'streaming'
  const session = state.sessionId ?? ''
  const copies = new Map(replyCopies(laid).map((copy) => [copy.after, copy.text]))
  const nodes = laid.flatMap((segment, i) => {
    const node = segmentView(segment, i, streaming && i === laid.length - 1, disclose)
    if (i === 0 || segment.kind === 'user' || laid[i - 1]?.kind === 'user') {
      node.classList.add('group-start')
    }
    const copy = copies.get(i)
    const answering = streaming && i === laid.length - 1
    if (copy === undefined || answering) return [entering(node, `seg:${session}:${i}`)]
    const copyButton = button('code-copy reply-copy', 'Copy reply', icon('copy'), icon('check'))
    copyButton.setAttribute('data-copy', copy)
    return [
      entering(node, `seg:${session}:${i}`),
      entering(el('div', 'reply-actions', copyButton), `seg:${session}:${i}:copy`),
    ]
  })
  const last = laid.at(-1)
  if (streaming && (last === undefined || last.kind !== 'activity')) {
    const live = el(
      'div',
      'activity-wrap',
      el('div', 'activity live', dots(), el('span', 'activity-label', 'Thinking…')),
    )
    nodes.push(entering(live, `seg:${session}:live`))
  }
  return [...nodes, ...queuedNodes(state.queued, session)]
}

/**
 * Messages sent mid-reply that the agent has not read yet: muted outlined
 * bubbles under the live row, each replaced by a real user turn once the
 * agent picks it up.
 *
 * @param {string[]} queued
 * @param {string} session
 * @returns {HTMLElement[]}
 */
const queuedNodes = (queued, session) =>
  queued.map((text, i) =>
    entering(
      el(
        'div',
        'message user queued group-start',
        el('span', 'queued-label', 'Queued · read at the next step'),
        el('div', 'bubble', el('span', 'msg-text', text)),
      ),
      `seg:${session}:queued:${i}:${text}`,
    ),
  )

/**
 * One transcript row. Messages carry `data-segment` (their index in
 * `segments`) so a long press can find their text.
 *
 * @param {import('./conversation.js').Segment} segment
 * @param {number} index
 * @param {boolean} live whether this is the in-flight activity row
 * @param {Disclose} disclose
 * @returns {HTMLElement}
 */
const segmentView = (segment, index, live, disclose) => {
  if (segment.kind === 'error') return el('div', 'message error', icon('alert'), segment.text)
  if (segment.kind === 'activity') return activityView(segment.steps, index, live, disclose)
  const node =
    segment.kind === 'user'
      ? el(
          'div',
          'message user surface',
          ...documentCards(segment.documents ?? []),
          ...galleryOf(segment.images ?? []),
          ...(segment.text === ''
            ? []
            : [el('div', 'bubble', el('span', 'msg-text', segment.text))]),
        )
      : el('div', 'message assistant md', ...markdownNodes(segment.text))
  node.setAttribute('data-segment', String(index))
  return node
}

/**
 * Sent documents, one card each, above the message they came with.
 *
 * @param {import('./documents.js').DocumentCard[]} documents
 * @returns {HTMLElement[]}
 */
const documentCards = (documents) =>
  documents.length === 0
    ? []
    : [el('div', 'document-list', ...documents.map((each) => documentCard(each.name, each.size)))]

/**
 * A document card: a file tile with the file's extension, its name and a
 * detail line (its size, or upload progress).
 *
 * @param {string} name
 * @param {string} detail
 * @returns {HTMLElement}
 */
const documentCard = (name, detail) => {
  const extension = name.includes('.') ? (name.split('.').pop() ?? '').slice(0, 4) : ''
  return el(
    'span',
    'document-card',
    el('span', 'document-tile', icon('file'), el('span', 'document-ext', extension.toUpperCase())),
    el(
      'span',
      'document-text',
      el('span', 'document-name', name),
      el('span', 'document-detail', detail),
    ),
  )
}

/**
 * What the composer row shows, without upload progress: rebuilt only when
 * this changes, so thumbnails are not re-created on every progress tick.
 *
 * @param {import('./state.js').ChatState} state
 * @returns {string}
 */
const composerRowKey = (state) =>
  [
    ...state.attachments.map((image, i) => `p${i}:${image.data.length}:${image.data.slice(-16)}`),
    ...state.photoJobs.map((job) => `j:${job.key}`),
    ...state.documents.map((each) => `d:${each.key}:${each.status}`),
  ].join('|')

/**
 * The composer's attachments: photos, photos still processing (their
 * original shown at once, with a loading ring), then documents.
 *
 * @param {import('./state.js').ChatState} state
 * @returns {HTMLElement[]}
 */
const composerChips = (state) => [
  ...state.attachments.map((image, i) => {
    const remove = button('photo-remove', 'Remove photo', icon('x'))
    remove.setAttribute('data-remove', String(i))
    const photo = photoView(image)
    photo.setAttribute('data-attachment', String(i))
    return el('span', 'photo-chip', photo, remove)
  }),
  ...state.photoJobs.map((job) => {
    const remove = button('photo-remove', 'Remove photo', icon('x'))
    remove.setAttribute('data-remove-job', job.key)
    const img = /** @type {HTMLImageElement} */ (el('img', 'photo'))
    img.decoding = 'async'
    img.alt = 'photo'
    img.src = job.url
    return el('span', 'photo-chip processing', img, el('span', 'chip-spinner'), remove)
  }),
  ...state.documents.map((each) => {
    const remove = button('document-remove', 'Remove document', icon('x'))
    remove.setAttribute('data-remove-document', each.key)
    const card = documentCard(each.name, each.size)
    card.classList.toggle('uploading', each.status === 'uploading')
    card.setAttribute('data-document', each.key)
    card.append(el('span', 'document-bar', el('i', '')), remove)
    return card
  }),
]

/**
 * Bring upload progress up to date in place: the bar and the detail line.
 *
 * @param {HTMLElement} row
 * @param {import('./state.js').ChatState} state
 */
const showUploadProgress = (row, state) => {
  for (const each of state.documents) {
    const card = row.querySelector(`[data-document="${CSS.escape(each.key)}"]`)
    if (card === null) continue
    const bar = /** @type {HTMLElement | null} */ (card.querySelector('.document-bar i'))
    if (bar !== null) bar.style.width = `${Math.round(each.progress * 100)}%`
    const detail = card.querySelector('.document-detail')
    if (detail !== null) {
      detail.textContent =
        each.status === 'uploading' ? `Uploading · ${Math.round(each.progress * 100)}%` : each.size
    }
  }
}

/**
 * Tag an element for an entrance animation; `applyEntrances` decides at
 * render time whether it is still entering.
 *
 * @param {HTMLElement} node
 * @param {string} key stable across rebuilds
 * @returns {HTMLElement}
 */
const entering = (node, key) => {
  node.setAttribute('data-enter', key)
  return node
}

/**
 * Mark the tagged transcript rows that are still entering, resuming each
 * animation where the previous rebuild left it.
 *
 * @param {HTMLElement[]} rows
 * @param {ReturnType<typeof createEntrances>} tracker
 * @param {number} now
 * @returns {void}
 */
const applyEntrances = (rows, tracker, now) => {
  const keyOf = (/** @type {HTMLElement} */ row) => row.getAttribute('data-enter') ?? ''
  const entering = tracker.frame(rows.map(keyOf), now)
  for (const row of rows) {
    const delay = entering.get(keyOf(row))
    if (delay === undefined) continue
    row.classList.add('entering')
    row.style.animationDelay = `${delay}ms`
  }
}

/**
 * `text` as nodes with the words `query` fuzzy-matches wrapped in <mark>.
 *
 * @param {string} text
 * @param {string} query
 * @returns {Array<Node | string>}
 */
const highlighted = (text, query) => {
  /** @type {Array<Node | string>} */
  const parts = []
  let at = 0
  for (const [from, to] of highlightRanges(text, query)) {
    if (from > at) parts.push(text.slice(at, from))
    parts.push(el('mark', '', text.slice(from, to)))
    at = to
  }
  if (at < text.length) parts.push(text.slice(at))
  return parts
}

/**
 * One chat in the search sheet: title, age and, for content matches, a
 * snippet — matched words highlighted.
 *
 * @param {{ id: string, title: string, modified: number, cwd?: string, snippet?: string }} hit
 * @param {string} query
 * @param {ChatState} state
 * @param {number} now
 * @returns {HTMLElement}
 */
const searchHitView = (hit, query, state, now) => {
  const isProject = hit.cwd !== undefined && hit.cwd !== '' && hit.cwd !== state.defaultWorkspace
  const picked = state.search.picked?.includes(hit.id) ?? false
  const item = el(
    'li',
    `search-hit${hit.id === heldChat(state) || picked ? ' held' : ''}`,
    ...(state.search.picked === null
      ? []
      : [el('span', `pick-mark${picked ? ' picked' : ''}`, ...(picked ? [icon('check')] : []))]),
    el(
      'span',
      'hit-body',
      el(
        'span',
        'hit-line',
        el('span', 'hit-title', ...highlighted(hit.title || 'Untitled', query)),
        ...(isProject ? [icon('code')] : []),
        el('span', 'hit-meta', relativeTime(hit.modified, now)),
      ),
      ...(hit.snippet ? [el('span', 'hit-snippet', ...highlighted(hit.snippet, query))] : []),
    ),
  )
  item.setAttribute('data-id', hit.id)
  item.setAttribute('data-cwd', hit.cwd ?? '')
  return item
}

/**
 * The search sheet's list: recent chats for an empty query, else the
 * results, else — once the query is answered — a no-match note.
 *
 * @param {ChatState} state
 * @param {number} now
 * @returns {HTMLElement[]}
 */
const searchRows = (state, now) => {
  const { query, results, answered } = state.search
  if (query.trim() === '') {
    return [
      el('li', 'picker-label', 'Recent'),
      ...state.recents.map((recent) => searchHitView(recent, '', state, now)),
    ]
  }
  if (results.length === 0) {
    return answered === query ? [el('li', 'search-empty', 'No chats match')] : []
  }
  return results.map((hit) => searchHitView(hit, query, state, now))
}

/**
 * The trash sheet's list: deleted chats, most recently deleted first, each
 * aged by when it was deleted, with check circles while picking; a note
 * when the trash is empty, nothing while it loads.
 *
 * @param {ChatState} state
 * @param {number} now
 * @returns {HTMLElement[]}
 */
const trashRows = (state, now) => {
  const chats = state.trash.chats
  if (chats === null) return []
  if (chats.length === 0) return [el('li', 'search-empty', 'Trash is empty')]
  const picking = state.trash.picked
  return chats.map((chat) => {
    const isProject = chat.cwd !== '' && chat.cwd !== state.defaultWorkspace
    const picked = picking?.includes(chat.id) ?? false
    const held = state.contextMenu?.kind === 'trashed' && state.contextMenu.id === chat.id
    const item = el(
      'li',
      `search-hit${held || picked ? ' held' : ''}`,
      ...(picking === null
        ? []
        : [el('span', `pick-mark${picked ? ' picked' : ''}`, ...(picked ? [icon('check')] : []))]),
      el(
        'span',
        'hit-body',
        el(
          'span',
          'hit-line',
          el('span', 'hit-title', chat.title || 'Untitled'),
          ...(isProject ? [icon('code')] : []),
          el('span', 'hit-meta', relativeTime(chat.trashedAt, now)),
        ),
      ),
    )
    item.setAttribute('data-id', chat.id)
    return item
  })
}

/** How long `.closing` exit animations run (app.css `--dur-exit`). */
const EXIT_MS = 200

/**
 * Scroll the home pane up and away as a chat takes its place: the pane
 * stays mounted, out of flow, for the length of the scroll (app.css
 * `canvas-out`), then hides. Reduced motion hides it at once. Going home
 * mid-scroll cancels the exit.
 *
 * @param {HTMLElement} pane
 * @returns {void}
 */
const leaveHome = (pane) => {
  if (pane.hidden || pane.classList.contains('leaving')) return
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true) {
    pane.hidden = true
    return
  }
  pane.classList.add('leaving')
  setTimeout(() => {
    if (!pane.classList.contains('leaving')) return
    pane.classList.remove('leaving')
    pane.hidden = true
  }, LEAVE_MS)
}

/**
 * Show or hide an overlay. Showing replays its CSS entrance (it leaves
 * `display: none`); hiding plays the `.closing` exit first, unless the
 * user asked the system for reduced motion.
 *
 * @param {HTMLElement} element
 * @param {boolean} open
 * @returns {void}
 */
const setPresence = (element, open) => {
  if (open) {
    element.classList.remove('closing')
    element.hidden = false
    return
  }
  if (element.hidden || element.classList.contains('closing')) return
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true) {
    element.hidden = true
    return
  }
  element.classList.add('closing')
  setTimeout(() => {
    if (!element.classList.contains('closing')) return
    element.classList.remove('closing')
    element.hidden = true
  }, EXIT_MS)
}

/**
 * One row of an action sheet.
 *
 * @param {string} action the `data-action` the app dispatches on
 * @param {import('./icons.js').IconName} iconName
 * @param {string} label
 * @param {boolean} [destructive]
 * @returns {HTMLButtonElement}
 */
const actionItem = (action, iconName, label, destructive = false) => {
  const item = button(
    `menu-item action${destructive ? ' destructive' : ''}`,
    label,
    icon(iconName),
    el('span', '', label),
  )
  item.setAttribute('data-action', action)
  return item
}

/**
 * Cancel / Delete buttons under a delete question.
 *
 * @param {string} question
 * @param {string} note
 * @returns {HTMLElement[]}
 */
const deleteQuestion = (question, note) => {
  const cancel = button('secondary', 'Cancel', 'Cancel')
  cancel.setAttribute('data-action', 'cancel')
  const confirm = button('danger', 'Delete', 'Delete')
  confirm.setAttribute('data-action', 'confirm-delete')
  return [
    el('div', 'action-title', question),
    el('p', 'action-note', note),
    el('div', 'action-row', cancel, confirm),
  ]
}

/**
 * The context sheet's contents for a long-pressed message or chat, or the
 * picked chats about to be deleted. Chats long-pressed in search can also
 * start picking.
 *
 * @param {import('./state.js').ContextMenu} menu
 * @param {boolean} inSearch
 * @returns {HTMLElement[]}
 */
const contextActions = (menu, inSearch) => {
  if (menu.kind === 'trashed') {
    return [
      el('div', 'action-title', menu.title || 'Untitled'),
      actionItem('restore', 'restore', 'Restore'),
      actionItem('pick-trashed', 'circleCheck', 'Select'),
    ]
  }
  if (menu.kind === 'chats') {
    const count = menu.ids.length
    return deleteQuestion(
      count === 1 ? 'Delete 1 chat?' : `Delete ${count} chats?`,
      `${count === 1 ? 'It moves' : 'They move'} to Trash, where ${count === 1 ? 'it' : 'they'} can be restored.`,
    )
  }
  const title = menu.title || 'Untitled'
  if (!menu.confirming) {
    return [
      el('div', 'action-title', title),
      ...(inSearch ? [actionItem('pick', 'circleCheck', 'Select')] : []),
      actionItem('delete', 'trash', 'Delete', true),
    ]
  }
  return deleteQuestion(`Delete “${title}”?`, 'It moves to Trash, where it can be restored.')
}

/**
 * Build the persistent skeleton inside the mount point. The composer is a
 * single element that moves between home and chat, so its draft and focus
 * survive the switch.
 *
 * @param {HTMLElement} root
 * @returns {Refs}
 */
export const buildSkeleton = (root) => {
  const menu = button('icon-button outlined', 'Open menu', icon('menu'))
  const title = el('h1', 'title', '')
  const subtitle = el('p', 'subtitle', '')
  const header = el('header', 'app-header surface bar', menu, el('div', 'heading', title, subtitle))
  const banner = el(
    'div',
    'banner hidden',
    el('span', 'banner-text'),
    button('dismiss', 'Dismiss', icon('x')),
  )

  const greetingEl = el('div', 'greeting', '')
  const homePane = el('main', 'home', el('div', 'home-center', logo(), greetingEl))

  const transcript = el('div', 'transcript')
  const jumpButton = button('round jump', 'Scroll to bottom', icon('arrowDown'))
  const chatHead = el('h2', 'chat-head', '')
  const pivotStrip = el(
    'div',
    'pivot-strip',
    ...Array.from({ length: PIVOT_COPIES }, (_, copy) =>
      PIVOTS.map((name) => {
        const pivot = button('pivot-name', name, name)
        pivot.setAttribute('data-pivot', name)
        if (copy !== 1) {
          pivot.setAttribute('aria-hidden', 'true')
          pivot.tabIndex = -1
        }
        return pivot
      }),
    ).flat(),
  )
  const pivotRow = el('nav', 'pivot-row', pivotStrip)
  /** @type {Refs['shownPivot']} */
  const shownPivot = { value: null }
  // the names were measured and placed in whatever font was ready; do both
  // again in the real one, and again when the viewport changes
  const refitPivotRow = () => {
    fitPivotRow(pivotRow, pivotStrip)
    if (shownPivot.value !== null) placeStrip(pivotStrip, restOf(shownPivot.value.pivot), false)
  }
  void document.fonts?.ready.then(refitPivotRow)
  window.addEventListener('resize', refitPivotRow)
  const chatTop = el('div', 'chat-top', chatHead, pivotRow)
  const mediaPage = el('div', 'pivot-page media-page')
  const artifactsPage = el('div', 'pivot-page artifacts-page')
  const usagePage = el('div', 'pivot-page usage-page')
  const chatPage = el('div', 'chat-page', transcript)
  const pivotPages = el('div', 'pivot-pages', chatPage, mediaPage, artifactsPage, usagePage)
  const chatPane = el('main', 'chat', chatTop, pivotPages)
  chatPane.hidden = true

  const textarea = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'))
  textarea.rows = 1
  textarea.placeholder = 'type a message'
  const photoRow = el('div', 'photo-row')
  const photoInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  photoInput.type = 'file'
  photoInput.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp'
  photoInput.multiple = true
  photoInput.hidden = true
  const documentInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  documentInput.type = 'file'
  documentInput.multiple = true
  documentInput.hidden = true
  const plus = button('round ghost', 'Add', icon('plus'))
  const sendButton = button('round send', 'Send', icon('arrowUp'))
  sendButton.type = 'submit'
  const tile = (/** @type {string} */ label, /** @type {Parameters<typeof icon>[0]} */ name) =>
    button('tray-tile', label, icon(name), el('span', '', label))
  const menuPhoto = tile('Photo', 'image')
  const menuDocument = tile('Document', 'file')
  const menuDirectory = tile('Folder', 'folder')
  const attachMenu = el('div', 'tray-tiles', menuPhoto, menuDocument, menuDirectory)
  const menuModelLabel = el('span', 'model-label', '')
  const menuModel = button(
    'tray-row model-row',
    'Switch model',
    icon('thought'),
    el('span', 'model-row-title', 'Model'),
    menuModelLabel,
    icon('chevronRight'),
  )
  const menuSheet = el(
    'div',
    'sheet',
    el('div', 'sheet-panel tray-sheet flyout', attachMenu, menuModel),
  )
  menuSheet.hidden = true
  const composer = /** @type {HTMLFormElement} */ (el('form', 'composer'))
  composer.append(
    jumpButton,
    el('div', 'composer-shell', photoRow, el('div', 'composer-bar', plus, textarea, sendButton)),
  )

  const drawerSearch = button('icon-button outlined', 'Search chats', icon('search'))
  const drawerTrash = button('icon-button outlined', 'Trash', icon('archive'))
  const drawerNew = button('drawer-new', 'New chat', icon('plus'), el('span', '', 'New chat'))
  const recentsList = el('ul', 'recents')
  const drawerMore = button('drawer-more', 'Show more chats', 'Show more')
  drawerMore.hidden = true
  const drawerPane = el(
    'aside',
    'drawer',
    el('div', 'drawer-brand', logo()),
    el('div', 'drawer-label', 'Recents'),
    el('div', 'drawer-scroll', recentsList, drawerMore),
    el('div', 'drawer-footer', el('div', 'drawer-tools', drawerSearch, drawerTrash), drawerNew),
  )
  drawerPane.hidden = true
  const scrim = el('div', 'scrim')

  const pickerTitle = el('span', 'tray-title', 'Recent folders')
  const pickerWhere = el('span', 'tray-where', '')
  const pickerExplore = button(
    'tray-pill',
    'Explore folders',
    icon('search'),
    el('span', '', 'Explore'),
  )
  const pickerSaved = el('ul', 'tray-rows picker-saved')
  const pickerList = el('ul', 'tray-rows picker-list')
  const newFolderInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  newFolderInput.placeholder = 'New folder'
  newFolderInput.autocomplete = 'off'
  newFolderInput.spellcheck = false
  newFolderInput.enterKeyHint = 'done'
  newFolderInput.className = 'tray-field'
  newFolderInput.hidden = true
  const createFolder = button('tray-round create', 'Create folder', icon('check'))
  createFolder.hidden = true
  const cancelFolder = button('tray-round', 'Cancel new folder', icon('chevronLeft'))
  cancelFolder.hidden = true
  const pickerUp = button('tray-round', 'Up one folder', icon('chevronLeft'))
  const pickerUse = button('tray-use', 'Use this directory', 'Use this directory')
  const newFolderButton = button('tray-round', 'New folder', icon('folderPlus'))
  // Naming a new folder swaps the bar in place: × · the name field · ✓
  // stand where ‹ · Use this directory · new folder were. No form of its
  // own: the tray sits inside the composer's form.
  const pickerActions = el(
    'div',
    'tray-bar',
    cancelFolder,
    pickerUp,
    newFolderInput,
    pickerUse,
    createFolder,
    newFolderButton,
  )
  const pickerPanel = el(
    'div',
    'tray-picker',
    el('div', 'tray-head', el('div', 'tray-heading', pickerTitle, pickerWhere), pickerExplore),
    pickerSaved,
    pickerList,
    pickerActions,
  )
  const pickerSheet = el('div', 'sheet', el('div', 'sheet-panel tray-sheet flyout', pickerPanel))
  pickerSheet.hidden = true
  const picker = pickerPanel

  const effortList = el('div', 'effort-list')
  const effortRow = el('div', 'effort-row', el('span', 'picker-label', 'Effort'), effortList)
  const modelList = el('ul', 'picker-list model-list')
  const modelSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel flyout',
      el('div', 'sheet-head', el('span', 'sheet-title', 'Switch model')),
      effortRow,
      modelList,
    ),
  )
  modelSheet.hidden = true

  const searchInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  searchInput.type = 'search'
  searchInput.placeholder = 'Search chats'
  searchInput.autocomplete = 'off'
  searchInput.spellcheck = false
  searchInput.enterKeyHint = 'search'
  const searchClose = button('icon-button outlined', 'Close search', icon('x'))
  const searchResults = el('ul', 'search-results')
  const pickClose = button('icon-button', 'Stop selecting', icon('x'))
  const pickCount = el('span', 'pick-count', '')
  const pickDelete = button('icon-button pick-delete', 'Delete selected', icon('trash'))
  const pickBar = el('div', 'pick-bar', pickClose, pickCount, pickDelete)
  pickBar.hidden = true
  const searchSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel search-panel',
      el(
        'div',
        'search-head',
        el('label', 'search-field', icon('search'), searchInput),
        searchClose,
      ),
      pickBar,
      searchResults,
    ),
  )
  searchSheet.hidden = true

  const trashClose = button('icon-button outlined', 'Close trash', icon('x'))
  const trashList = el('ul', 'search-results trash-results')
  const trashPickClose = button('icon-button', 'Stop selecting', icon('x'))
  const trashPickCount = el('span', 'pick-count', '')
  const trashPickRestore = button('icon-button', 'Restore selected', icon('restore'))
  const trashPickBar = el('div', 'pick-bar', trashPickClose, trashPickCount, trashPickRestore)
  trashPickBar.hidden = true
  const trashSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel search-panel',
      el('div', 'search-head', el('h2', 'trash-title', 'Trash'), trashClose),
      trashPickBar,
      trashList,
    ),
  )
  trashSheet.hidden = true

  const contextPanel = el('div', 'sheet-panel action-sheet flyout')
  const contextSheet = el('div', 'sheet', contextPanel)
  contextSheet.hidden = true

  const pickStatus = el('span', 'text-pick-status')
  const pickSwap = button(
    'text-pick-round',
    'Move the other end',
    icon('chevronLeft'),
    icon('chevronRight'),
  )
  const pickCopy = button('text-pick-round', 'Copy', icon('copy'))
  const pickAsk = button('text-pick-ask', 'Ask pi about this', 'Ask pi')
  const pickStrip = el(
    'div',
    'text-pick-strip',
    el('div', 'text-pick-panel surface', pickSwap, pickStatus, pickCopy, pickAsk),
  )
  pickStrip.hidden = true
  chatPane.append(pickStrip)

  const previewTrack = el('div', 'preview-track')
  const previewCount = el('div', 'preview-count')
  const previewClose = button('icon-button outlined', 'Close photo', icon('x'))
  const preview = el(
    'div',
    'preview',
    previewTrack,
    el('div', 'preview-head', el('span', 'icon-button-space'), previewCount, previewClose),
  )
  preview.hidden = true

  scrim.hidden = true
  root.replaceChildren(
    header,
    banner,
    homePane,
    chatPane,
    drawerPane,
    scrim,
    modelSheet,
    menuSheet,
    pickerSheet,
    searchSheet,
    trashSheet,
    contextSheet,
    preview,
  )
  homePane.append(composer)
  return {
    preview,
    previewTrack,
    previewCount,
    previewClose,
    shownPreview: { value: null },
    header,
    menu,
    title,
    subtitle,
    banner,
    homePane,
    greetingEl,
    chatPane,
    chatTop,
    chatPage,
    chatHead,
    transcript,
    jumpButton,
    composer,
    textarea,
    plus,
    photoRow,
    photoInput,
    menuPhoto,
    documentInput,
    menuDocument,
    shownRow: { value: null },
    menuModel,
    menuModelLabel,
    modelSheet,
    modelList,
    effortRow,
    effortList,
    sendButton,
    attachMenu,
    menuSheet,
    pickerSheet,
    menuDirectory,
    drawerPane,
    drawerNew,
    recentsList,
    scrim,
    picker,
    pickerPanel,
    pickerTitle,
    pickerWhere,
    pickerSaved,
    pickerExplore,
    pickerList,
    newFolderInput,
    createFolder,
    cancelFolder,
    pickerActions,
    pickerUp,
    pickerUse,
    newFolderButton,
    contextSheet,
    contextPanel,
    drawerSearch,
    drawerMore,
    pivotRow,
    pivotStrip,
    shownPivot,
    pivotPages,
    mediaPage,
    artifactsPage,
    usagePage,
    shownPages: { turns: null, media: null, artifacts: null, opened: '', usage: undefined },
    searchSheet,
    searchInput,
    searchClose,
    searchResults,
    drawerTrash,
    trashSheet,
    trashClose,
    trashList,
    trashPickBar,
    trashPickCount,
    trashPickClose,
    trashPickRestore,
    pickBar,
    pickCount,
    pickClose,
    pickDelete,
    pickStrip,
    pickSwap,
    pickStatus,
    pickCopy,
    pickAsk,
    entrances: createEntrances({ duration: ENTER_MS, burst: 2 }),
    disclosures: createDisclosures({ duration: ENTER_MS }),
    recentTitles: createEntrances({ duration: LAND_MS, burst: 1 }),
    shownTitle: { value: null },
    transcriptBuilt: { value: null },
  }
}

/**
 * A progress ring for a percentage; red from 90%. An empty ring draws no
 * fill at all, since a round line cap would still show a dot.
 *
 * @param {number} percent 0–100
 * @param {string} className
 * @returns {HTMLElement}
 */
const ring = (percent, className) => {
  const filled = Math.max(0, Math.min(100, Math.round(percent)))
  const span = el('span', `ring ${className}${filled >= 90 ? ' high' : ''}`)
  span.innerHTML =
    '<svg viewBox="0 0 36 36" aria-hidden="true">' +
    '<circle class="ring-track" cx="18" cy="18" r="15" pathLength="100"/>' +
    (filled === 0
      ? ''
      : `<circle class="ring-fill" cx="18" cy="18" r="15" pathLength="100" stroke-dasharray="${filled} 100" transform="rotate(-90 18 18)"/>`) +
    '</svg>'
  return span
}

/**
 * The folder picker's sheet: the recent folders, or the
 * folder browser with its bar; the folder the next chat will use is ticked.
 *
 * @param {Refs} refs
 * @param {ChatState} state
 */
const renderPicker = (refs, state) => {
  const { exploring, naming, path: browsed } = state.picker
  const here = browsed === null ? null : folderLabel(browsed, state.home)
  /** @param {HTMLElement} item @param {string} path */
  const tick = (item, path) => {
    const current = path === state.cwd
    item.classList.toggle('current', current)
    if (current) item.append(icon('check'))
    return item
  }
  refs.pickerPanel.classList.toggle('exploring', exploring)
  refs.pickerTitle.textContent = !exploring ? 'Recent folders' : (here?.name ?? '…')
  refs.pickerWhere.hidden = !exploring || browsed === null
  refs.pickerWhere.textContent =
    browsed === null || here === null || here.where === '' ? '' : tildePath(browsed, state.home)
  const saved = recentFolders(state)
  refs.pickerSaved.hidden = exploring || saved.length === 0
  refs.pickerSaved.replaceChildren(
    ...saved.map((path) => {
      const label = folderLabel(path, state.home)
      const item = el(
        'li',
        'tray-row',
        icon('folder'),
        el('span', 'name', label.name),
        el('span', 'where', label.where),
      )
      item.setAttribute('data-path', path)
      return tick(item, path)
    }),
  )
  refs.pickerExplore.hidden = exploring
  refs.pickerList.hidden = !exploring || naming
  refs.pickerActions.hidden = !exploring
  refs.pickerUp.hidden = naming
  refs.pickerUse.hidden = naming
  refs.newFolderButton.hidden = naming
  refs.cancelFolder.hidden = !naming
  refs.newFolderInput.hidden = !naming
  refs.createFolder.hidden = !naming
  refs.pickerUp.disabled = browsed === null || browsed === '/'
  refs.pickerUse.disabled = browsed === null
  refs.newFolderButton.disabled = browsed === null
  refs.pickerList.replaceChildren(
    ...state.picker.dirs.map((name) => {
      const path = joinWorkspacePath(browsed ?? '/', name)
      const current = path === state.cwd
      const item = el(
        'li',
        'tray-row',
        icon('folder'),
        el('span', 'name', name),
        ...(current ? [] : [icon('chevronRight')]),
      )
      item.setAttribute('data-dir', name)
      return tick(item, path)
    }),
  )
}

/**
 * The full-screen photo preview: one slide per photo of the set, the track
 * scrolled to the shown one, and its place in the set when there are
 * several. Slides are rebuilt only when the set changes, so a zoom or drag
 * the app applies to them survives renders.
 *
 * @param {Refs} refs
 * @param {import('./state.js').PhotoPreview | null} preview
 */
const renderPreview = (refs, preview) => {
  setPresence(refs.preview, preview !== null)
  if (preview === null) {
    refs.shownPreview.value = null
    return
  }
  if (refs.shownPreview.value !== preview.photos) {
    refs.shownPreview.value = preview.photos
    refs.previewTrack.replaceChildren(
      ...preview.photos.map((image) => {
        const photo = photoView(image)
        photo.className = 'preview-photo'
        return el('div', 'preview-slide', photo)
      }),
    )
  }
  refs.previewTrack.style.setProperty('--index', String(preview.index))
  const many = preview.photos.length > 1
  refs.previewCount.textContent = many ? `${preview.index + 1} / ${preview.photos.length}` : ''
}

/**
 * The usage sheet's contents: the context ring and pi's numbers for the chat.
 *
 * @param {import('./state.js').ChatUsage | null} usage
 * @returns {HTMLElement[]}
 */
const usageView = (usage) => {
  if (usage === null) return [el('div', 'action-title', 'Loading usage…')]
  const context = usage.context
  const percent = context?.percent ?? null
  const contextLine =
    context === null || context.tokens === null
      ? 'Not known until the next reply'
      : `${compactNumber(context.tokens)} of ${compactNumber(context.window)} tokens`
  /** @type {Array<[string, string]>} */
  const rows = [
    ['Input', compactNumber(usage.tokens.input)],
    ['Output', compactNumber(usage.tokens.output)],
    ['Cache read', compactNumber(usage.tokens.cacheRead)],
    ['Cache write', compactNumber(usage.tokens.cacheWrite)],
    ['Total tokens', compactNumber(usage.tokens.total)],
    ['Estimated cost', formatCost(usage.cost)],
    ['Messages', `${usage.messages.user} sent · ${usage.messages.assistant} model turns`],
    ['Tool calls', String(usage.toolCalls)],
  ]
  return [
    el(
      'div',
      'usage-top',
      el(
        'span',
        'usage-gauge',
        ring(percent ?? 0, 'large'),
        el('span', 'usage-percent', percent === null ? '–' : `${Math.round(percent)}%`),
      ),
      el(
        'span',
        'usage-context',
        el('span', 'usage-label', 'Context window'),
        el('span', '', contextLine),
      ),
    ),
    el(
      'dl',
      'usage-rows',
      ...rows.flatMap(([label, value]) => [el('dt', '', label), el('dd', '', value)]),
    ),
    el(
      'p',
      'action-note',
      "This chat, as pi reports it. Cost is estimated from pi's model prices.",
    ),
  ]
}

/**
 * The media pivot: the chat's photos as a grid, then its documents.
 *
 * @param {ReturnType<typeof chatMedia>} media
 * @returns {HTMLElement[]}
 */
const mediaView = ({ photos, documents }) => {
  if (photos.length === 0 && documents.length === 0) {
    return [el('p', 'pivot-empty', 'nothing shared yet')]
  }
  return [
    ...(photos.length === 0
      ? []
      : [
          el('h3', 'pivot-section', 'photos'),
          el(
            'div',
            'media-grid',
            ...photos.map((image, i) => {
              const photo = photoView(image)
              photo.setAttribute('data-media-photo', String(i))
              return photo
            }),
          ),
        ]),
    ...(documents.length === 0
      ? []
      : [el('h3', 'pivot-section', 'documents'), ...documentCards(documents)]),
  ]
}

/**
 * The artifacts pivot: each file pi made or changed, its edits' diffs shown
 * when opened.
 *
 * @param {import('./pivots.js').Artifact[]} artifacts
 * @param {string[]} expanded
 * @returns {HTMLElement[]}
 */
const artifactsView = (artifacts, expanded) => {
  if (artifacts.length === 0) return [el('p', 'pivot-empty', 'nothing made yet')]
  return artifacts.map((artifact) => {
    const cut = artifact.path.lastIndexOf('/')
    const open = expanded.includes(`artifact:${artifact.path}`)
    const row = button(
      'artifact-row',
      artifact.path,
      el('span', 'artifact-name', artifact.path.slice(cut + 1)),
      el(
        'span',
        'artifact-meta',
        ...(cut > 0 ? [el('span', 'artifact-dir', artifact.path.slice(0, cut))] : []),
        el('span', '', artifact.edits === 1 ? '1 edit' : `${artifact.edits} edits`),
        changeCounts(artifact),
      ),
    )
    row.setAttribute('data-artifact', artifact.path)
    row.setAttribute('aria-expanded', String(open))
    return el(
      'div',
      'artifact',
      row,
      ...(open ? artifact.diffs.map((lines) => diffView(lines)) : []),
    )
  })
}

/**
 * How many times the pivot names repeat along the strip: the middle copy is
 * where the current name rests, the copies either side are what a turn
 * slides through as the row wraps round.
 */
const PIVOT_COPIES = 3

/**
 * @param {import('./pivots.js').Pivot} pivot
 * @returns {number} where the pivot's name rests on the strip: its middle copy
 */
const restOf = (pivot) => PIVOTS.length + PIVOTS.indexOf(pivot)

/** Rows whose names were measured and spread across the row. */
const fittedRows = new WeakSet()

/**
 * Measure the four names and spread them across the row (--pivot-gap), so
 * exactly they fill it at rest and no fifth name peeks in. Runs once the row
 * has real width, again when the real font or the viewport changes it.
 *
 * @param {HTMLElement} row
 * @param {HTMLElement} strip
 * @returns {void}
 */
const fitPivotRow = (row, strip) => {
  const style = getComputedStyle(row)
  const rowWidth = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  if (rowWidth <= 0) return
  const names = [...strip.children]
    .slice(PIVOTS.length, PIVOTS.length * 2)
    .map((name) => /** @type {HTMLElement} */ (name).offsetWidth)
  strip.style.setProperty('--pivot-gap', `${pivotGap(rowWidth, names)}px`)
  fittedRows.add(row)
}

/**
 * Slide the pivot strip so its `index`th name sits at the row's left edge.
 * Reads that name's offset — one layout read per pivot turn, never per frame.
 *
 * @param {HTMLElement} strip
 * @param {number} index
 * @param {boolean} animate slide, or jump there at once
 * @returns {void}
 */
const placeStrip = (strip, index, animate) => {
  const name = /** @type {HTMLElement | undefined} */ (strip.children[index])
  if (name === undefined) return
  strip.style.transition = animate ? '' : 'none'
  strip.style.translate = `${-name.offsetLeft}px 0`
}

/**
 * Bring the current pivot's name to the left edge: a new chat places it at
 * once; a turn first jumps the row to the last name's middle copy, which
 * looks the same as wherever the last slide ended, then slides it the way
 * the turn went, into the wrapped copies when it passes either end.
 *
 * @param {Refs} refs
 * @param {ChatState} state
 * @returns {void}
 */
const slideHeaders = (refs, state) => {
  if (!fittedRows.has(refs.pivotRow)) fitPivotRow(refs.pivotRow, refs.pivotStrip)
  const last = refs.shownPivot.value
  refs.shownPivot.value = { pivot: state.pivot, session: state.sessionId }
  if (last === null || last.session !== state.sessionId) {
    placeStrip(refs.pivotStrip, restOf(state.pivot), false)
    return
  }
  if (last.pivot === state.pivot) return
  const steps = headerSteps(last.pivot, state.pivot, state.pivotWay)
  placeStrip(refs.pivotStrip, restOf(last.pivot), false)
  void refs.pivotStrip.offsetWidth
  placeStrip(refs.pivotStrip, restOf(last.pivot) + steps, true)
}

/**
 * Light the current pivot, slide the pages to it, and fill the pages whose
 * contents changed.
 *
 * @param {Refs} refs
 * @param {ChatState} state
 * @returns {void}
 */
const renderPivots = (refs, state) => {
  refs.chatPane.style.setProperty('--pivot-index', String(PIVOTS.indexOf(state.pivot)))
  for (const name of refs.pivotStrip.children) {
    const on = name.getAttribute('data-pivot') === state.pivot
    name.classList.toggle('on', on)
    name.setAttribute('aria-current', String(on))
  }
  slideHeaders(refs, state)
  const shown = refs.shownPages
  const opened = state.expanded.filter((key) => key.startsWith('artifact:')).join('\n')
  if (shown.turns !== state.turns) {
    const media = chatMedia(state.turns)
    const mediaKey = `${state.sessionId}:${media.photos.length}:${media.documents.length}`
    if (mediaKey !== shown.media) refs.mediaPage.replaceChildren(...mediaView(media))
    shown.media = mediaKey
  }
  if (shown.turns !== state.turns || opened !== shown.opened) {
    const artifacts = chatArtifacts(state.turns)
    const artifactsKey = JSON.stringify([
      state.sessionId,
      opened,
      artifacts.map((each) => [each.path, each.edits, each.added, each.removed]),
    ])
    if (artifactsKey !== shown.artifacts) {
      refs.artifactsPage.replaceChildren(...artifactsView(artifacts, state.expanded))
    }
    shown.artifacts = artifactsKey
    shown.opened = opened
  }
  shown.turns = state.turns
  if (shown.usage !== state.usage) refs.usagePage.replaceChildren(...usageView(state.usage))
  shown.usage = state.usage
}

/** How long a chat name takes to land (app.css `title-land`). */
const LAND_MS = 450

/**
 * Replay an element's `.landing` animation from the start.
 *
 * @param {HTMLElement} element
 * @param {number} [delay] ms, zero or negative to resume midway
 * @returns {void}
 */
const land = (element, delay = 0) => {
  element.classList.remove('landing')
  void element.offsetWidth
  element.classList.add('landing')
  element.style.animationDelay = `${delay}ms`
}

/** How long entrance animations run (app.css `--dur-enter`). */
const ENTER_MS = 320

/** How long the home pane's scroll away runs (app.css `--dur-canvas`). */
const LEAVE_MS = 450

/**
 * Text being picked in the chat: the pick painted on the text itself (the
 * CSS Highlight API, so it follows scrolling and layout with no
 * measuring), the anchor word underlined, the word at the moving end
 * tinted deeper, and the selection
 * strip standing in for the composer.
 *
 * @param {Refs} refs
 * @param {ChatState} state
 */
const paintTextPick = (refs, state) => {
  const picking = state.textPick !== null && state.view === 'chat'
  setPresence(refs.pickStrip, picking)
  refs.composer.classList.toggle('covered', picking)
  refs.transcript.classList.toggle('visual', picking)
  refs.header.parentElement?.classList.toggle('visual-mode', picking)
  const highlights = globalThis.CSS?.highlights
  if (!picking || state.textPick === null) {
    highlights?.delete('text-pick')
    highlights?.delete('text-pick-end')
    highlights?.delete('text-pick-anchor')
    return
  }
  const pick = state.textPick
  const map = buildTextMap(refs.transcript)
  const length = pick.to - pick.from
  const kind = pickedMarkdown(map, pick.from, pick.to) === null ? 'Visual' : 'Markdown'
  refs.pickStatus.textContent = `${kind} · ${length} character${length === 1 ? '' : 's'}`
  if (highlights === undefined) return
  const range = rangeOf(map, pick.from, pick.to)
  const endWord = wordAt(
    map.text,
    pick.moving === 'end' ? Math.max(pick.from, pick.to - 1) : pick.from,
  )
  const endRange =
    endWord === null
      ? null
      : rangeOf(
          map,
          pick.moving === 'end' ? Math.max(pick.from, endWord.from) : pick.from,
          pick.moving === 'end' ? pick.to : Math.min(pick.to, endWord.to),
        )
  if (range === null) highlights.delete('text-pick')
  else highlights.set('text-pick', new Highlight(range))
  if (endRange === null) highlights.delete('text-pick-end')
  else highlights.set('text-pick-end', new Highlight(endRange))
  const anchorRange = rangeOf(map, pick.anchor.from, pick.anchor.to)
  if (anchorRange === null) highlights.delete('text-pick-anchor')
  else highlights.set('text-pick-anchor', new Highlight(anchorRange))
}

/**
 * Render the state into the persistent skeleton.
 *
 * @param {Refs} refs
 * @param {ChatState} state
 * @param {{ pinned: boolean, holding?: boolean, greeting: string, now: number }} opts
 * @returns {void}
 */
export const renderApp = (refs, state, { pinned, holding = false, greeting, now }) => {
  const inChat = state.view === 'chat'
  if (inChat) {
    leaveHome(refs.homePane)
  } else {
    refs.homePane.classList.remove('leaving')
    refs.homePane.hidden = false
  }
  refs.chatPane.hidden = !inChat
  const pane = inChat ? refs.chatPage : refs.homePane
  if (refs.composer.parentElement !== pane) pane.append(refs.composer)
  const heading = headerText(state)
  refs.header.hidden = inChat
  refs.chatHead.textContent = heading.title
  refs.title.textContent = heading.title
  refs.subtitle.textContent = heading.subtitle
  const shown = {
    session: state.sessionId,
    title: heading.title,
    named: state.sessionTitle !== null && heading.title === state.sessionTitle,
  }
  if (titleLands(refs.shownTitle.value, shown)) land(refs.title)
  refs.shownTitle.value = shown
  if (inChat) renderPivots(refs, state)

  refs.banner.querySelector('.banner-text')?.replaceChildren(String(state.error ?? ''))
  refs.banner.classList.toggle('hidden', state.error === null)
  refs.greetingEl.textContent = greeting

  refs.menuModel.hidden = state.model === null
  refs.menuModelLabel.textContent = state.model?.name ?? ''
  renderPreview(refs, state.preview)
  refs.menuDirectory.hidden = inChat
  const stops = sendButtonMode(state) === 'stop'
  refs.sendButton.replaceChildren(icon(stops ? 'stop' : 'arrowUp'))
  refs.sendButton.setAttribute('aria-label', stops ? 'Stop' : 'Send')
  refs.sendButton.classList.toggle('stop', stops)
  refs.sendButton.classList.toggle('waiting', state.sendWaiting)
  refs.sendButton.disabled = state.sendWaiting

  if (!state.drawerOpen) {
    refs.drawerPane.classList.remove('held')
    refs.scrim.classList.remove('held')
  }
  setPresence(refs.drawerPane, state.drawerOpen)
  setPresence(refs.scrim, state.drawerOpen)
  const recentKey = (/** @type {{ id: string, title: string }} */ recent) =>
    `${recent.id}|${recent.title}`
  const { shown: drawerRecents, more } = visibleRecents(state)
  const landing = refs.recentTitles.frame(drawerRecents.map(recentKey), now)
  refs.drawerMore.hidden = !more
  refs.recentsList.replaceChildren(
    ...drawerRecents.map((recent) => {
      const isProject = recent.cwd !== undefined && recent.cwd !== state.defaultWorkspace
      const item = el(
        'li',
        `recent${recent.id === state.sessionId ? ' current' : ''}${recent.id === heldChat(state) ? ' held' : ''}`,
        el('span', 'recent-text', el('span', 'recent-title', recent.title || 'Untitled')),
        ...(isProject ? [icon('code')] : []),
      )
      item.setAttribute('data-id', recent.id)
      item.setAttribute('data-cwd', recent.cwd ?? '')
      const delay = landing.get(recentKey(recent))
      const title = /** @type {HTMLElement} */ (item.querySelector('.recent-title'))
      if (delay !== undefined) land(title, delay)
      return item
    }),
  )

  const rowKey = composerRowKey(state)
  refs.photoRow.hidden = rowKey === ''
  if (refs.shownRow.value !== rowKey) {
    refs.shownRow.value = rowKey
    refs.photoRow.replaceChildren(...composerChips(state))
  }
  showUploadProgress(refs.photoRow, state)
  setPresence(refs.modelSheet, state.modelSheet.open)
  const choices = state.modelSheet.list
  const shared = new Set(choices.map(({ model }) => model.provider)).size > 1
  const isDefault = (/** @type {import('./state.js').ModelInfo} */ model) => {
    const defaultModel = state.defaultModel
    return (
      defaultModel !== null &&
      defaultModel.provider === model.provider &&
      defaultModel.id === model.id
    )
  }
  refs.modelList.replaceChildren(
    ...(choices.length === 0
      ? [el('li', 'picker-label', 'Loading…')]
      : choices.map(({ model, level }) => {
          const current = model.id === state.model?.id
          const meta = [
            level === '' ? '' : level.charAt(0).toUpperCase() + level.slice(1),
            model.input.includes('image') ? '' : 'no photo',
            isDefault(model) ? 'default' : '',
            shared ? model.provider : '',
          ]
            .filter(Boolean)
            .join(' · ')
          const item = el(
            'li',
            `picker-item model${current ? ' current' : ''}`,
            el('span', 'model-text', el('span', '', model.name), el('span', 'model-meta', meta)),
            ...(current ? [icon('check')] : []),
          )
          item.setAttribute('data-model-id', model.id)
          return item
        })),
  )
  const levels = state.model?.thinkingLevels ?? []
  refs.effortRow.hidden = state.sessionId === null || levels.length < 2
  refs.effortList.replaceChildren(
    ...levels.map((level) => {
      const current = level === state.thinking
      const chip = button(
        `effort-chip${current ? ' current' : ''}`,
        `Effort ${level}`,
        el('span', '', level.charAt(0).toUpperCase() + level.slice(1)),
        ...(current ? [icon('check')] : []),
      )
      chip.setAttribute('data-level', level)
      return chip
    }),
  )
  setPresence(refs.menuSheet, state.menuOpen)
  // A closed picker keeps what it last showed while its sheet slides away.
  if (state.picker.open) renderPicker(refs, state)
  setPresence(refs.pickerSheet, state.picker.open)

  if (state.search.open) refs.searchResults.replaceChildren(...searchRows(state, now))
  else if (document.activeElement === refs.searchInput) refs.searchInput.blur()
  refs.pickBar.hidden = state.search.picked === null
  refs.pickCount.textContent = `${state.search.picked?.length ?? 0} selected`
  setPresence(refs.searchSheet, state.search.open)
  if (state.trash.open) refs.trashList.replaceChildren(...trashRows(state, now))
  refs.trashPickBar.hidden = state.trash.picked === null
  refs.trashPickCount.textContent = `${state.trash.picked?.length ?? 0} selected`
  setPresence(refs.trashSheet, state.trash.open)
  if (state.contextMenu !== null)
    refs.contextPanel.replaceChildren(...contextActions(state.contextMenu, state.search.open))
  setPresence(refs.contextSheet, state.contextMenu !== null)

  const session = state.sessionId ?? ''
  const moving = refs.disclosures.frame(
    state.expanded.map((key) => `${session}|${key}`),
    now,
  )
  /** @type {Disclose} */
  const disclose = (key) => {
    const open = state.expanded.includes(key)
    const motion = moving.get(`${session}|${key}`)
    return { open, shown: open || motion?.phase === 'closing', motion }
  }
  const closing = [...moving]
    .filter(([, motion]) => motion.phase === 'closing')
    .map(([key]) => key)
    .join()
  const inputs = transcriptInputs(state, closing)
  if (!sameTranscript(refs.transcriptBuilt.value, inputs)) {
    const nodes = transcriptNodes(state, disclose)
    applyEntrances(nodes, refs.entrances, now)
    refs.transcript.replaceChildren(...nodes)
    refs.transcriptBuilt.value = inputs
  }
  // after the transcript: a rebuilt transcript drops the old text nodes the
  // highlight's ranges pointed at
  paintTextPick(refs, state)
  refs.transcript.scrollTop = keepPinned(refs.transcript, pinned, holding)
}
