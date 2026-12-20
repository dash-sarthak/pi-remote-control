import * as md from './markdown.js'
import {
  activityChanges,
  activityLabel,
  artifactOf,
  commandOf,
  editDiff,
  liveLabel,
  showsThinking,
  replyCopies,
  reusedRows,
  segmentPhotos,
  segments,
  shellOutcome,
  toolSummary,
} from './conversation.js'
import { relativeTime } from './format.js'
import { highlightRanges } from './fuzzy.js'
import { highlight, languageLabel } from './highlight.js'
import { LOGO_PATH, icon } from './icons.js'
import { waitMarkSvg } from './wait-mark.js'
import { installCard } from './installs.js'
import { PLAN, sameChoice } from './model-plan.js'
import { buildTextMap, pickedMarkdown, rangeOf } from './textmap.js'
import { wordAt } from './textpick.js'
import { sessionGroups } from './sessions.js'
import { tabDirection } from './tabswipe.js'
import { usageSummary } from './usage.js'
import { composerMorphsHeight, createDisclosures, createEntrances, titleLands } from './motion.js'
import { keepPinned } from './scroll.js'
import {
  chipLabel,
  choiceMode,
  choicesFor,
  composerMode,
  currentChoice,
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
  activeTab,
  showsTabs,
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
 *   usageButton: HTMLButtonElement, usageSheet: HTMLElement, usagePanel: HTMLElement,
 *   tabBar: HTMLElement, tabChat: HTMLButtonElement, tabSearch: HTMLButtonElement,
 *   tabTrash: HTMLButtonElement,
 *   drawerMore:HTMLButtonElement, composerLayout: { value: 'compact' | 'expanded' | null },
 *   composerFocus: { value: boolean | null },
 *   homePane: HTMLElement, greetingEl: HTMLElement, chatPane: HTMLElement, transcript: HTMLElement,
 *   jumpButton: HTMLButtonElement,
 *   composer: HTMLFormElement, textarea: HTMLTextAreaElement, plus: HTMLButtonElement,
 *   photoRow: HTMLElement, photoInput: HTMLInputElement, menuPhoto: HTMLButtonElement,
 *   documentInput: HTMLInputElement, menuDocument: HTMLButtonElement, shownRow: { value: string | null },
 *   modelChip: HTMLButtonElement, modelLabel: HTMLElement,
 *   composerShell: HTMLElement, shellWhere: HTMLElement,
 *   modelSheet: HTMLElement, modelList: HTMLElement,
 *   mic: HTMLButtonElement, voiceNote: HTMLElement,
 *   waveform: HTMLElement, dictationText: HTMLElement, dictationCancel: HTMLButtonElement,
 *   voiceSheet: HTMLElement, voiceBody: HTMLElement, voiceSetup: HTMLButtonElement,
 *   voiceLog: HTMLElement,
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
 *   searchSheet: HTMLElement, searchInput: HTMLInputElement,
 *   drawerTrash: HTMLButtonElement, trashSheet: HTMLElement,
 *   trashList: HTMLElement, trashPickBar: HTMLElement, trashPickCount: HTMLElement,
 *   trashPickClose: HTMLButtonElement, trashPickRestore: HTMLButtonElement,
 *   searchResults: HTMLElement, pickBar: HTMLElement, pickCount: HTMLElement,
 *   pickClose: HTMLButtonElement, pickDelete: HTMLButtonElement,
 *   pickStrip: HTMLElement, pickSwap: HTMLButtonElement,
 *   pickStatus: HTMLElement, pickCopy: HTMLButtonElement, pickAsk: HTMLButtonElement,
 *   preview: HTMLElement, previewTrack: HTMLElement, previewCount: HTMLElement,
 *   previewClose: HTMLButtonElement,
 *   shownPreview: { value: import('./conversation.js').WireImage[] | null },
 *   viewer: HTMLElement, viewerTitle: HTMLElement, viewerClose: HTMLButtonElement,
 *   viewerHost: HTMLElement, shownViewer: { value: string | null },
 *   entrances: ReturnType<typeof createEntrances>, disclosures: ReturnType<typeof createDisclosures>,
 *   recentTitles: ReturnType<typeof createEntrances>,
 *   shownTitle: { value: import('./motion.js').ShownTitle | null },
 *   shownTab: { value: import('./tabswipe.js').Tab },
 *   transcriptBuilt: { value: import('./state.js').TranscriptInputs | null },
 *   transcriptRows: { value: Array<{ print: string, nodes: HTMLElement[] }> },
 * }} Refs
 */

/**
 * @param {string} tag
 * @param {string} className
 * @param {...(Node | string)} children
 * @returns {HTMLElement}
 */
export const el = (tag, className, ...children) => {
  const node = document.createElement(tag)
  node.className = className
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

/**
 * A photo from its wire shape (base64 data with a mime type). The wire
 * carries no dimensions, so landscape orientation is learned at load and
 * marked for the collage CSS.
 *
 * @param {import('./conversation.js').WireImage} image
 * @returns {HTMLImageElement}
 */
const photoView = (image) => {
  const img = /** @type {HTMLImageElement} */ (el('img', 'photo'))
  img.src = `data:${image.mimeType};base64,${image.data}`
  img.alt = 'photo'
  img.addEventListener(
    'load',
    () => img.classList.toggle('wide', img.naturalWidth > img.naturalHeight),
    { once: true },
  )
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
export const logo = () => {
  const span = el('span', 'logo')
  span.innerHTML = `<svg viewBox="0 0 4 4" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>`
  return span
}

/** @returns {HTMLElement} the animated three-dot loading mark */
const dots = () => el('span', 'dots', el('i', ''), el('i', ''), el('i', ''))

/**
 * The π mark with a light sweeping its pixels (Pi RC, wait-mark.js): how
 * the app shows it is waiting on the laptop, in its own shape and no words;
 * screen readers hear `label`.
 *
 * @param {'page' | 'row' | 'inline'} size centred in the card, in a list, or beside a row's text
 * @param {string} label what is being waited for, for assistive technology only
 * @returns {HTMLElement}
 */
const waitMark = (size, label) => {
  const span = el('span', `wait-mark ${size}`)
  span.innerHTML = waitMarkSvg()
  span.setAttribute('role', 'status')
  span.setAttribute('aria-label', label)
  return span
}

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
  if (step.name === 'bash') {
    // the step's key is `a<row>:<step>`; its command's own line folds under `c<row>:<step>`
    const commandKey = `c${key.slice(1)}`
    body.append(
      shellRun({
        ...shellOutcome(step),
        command: commandOf(step),
        commandKey,
        commandOpen: disclose(commandKey).open,
        cancelled: false,
        running: step.status === 'running' || step.status === 'pending',
        durationMs: step.durationMs,
      }),
    )
    item.append(disclosure(body, key, motion))
    return item
  }
  if (diff !== null) body.append(diffView(diff.lines))
  else if (step.output !== '')
    body.append(el('pre', `tool-output${step.status === 'error' ? ' error' : ''}`, step.output))
  body.append(el('div', 'tool-meta', toolStatus(step)))
  item.append(disclosure(body, key, motion))
  return item
}

/**
 * Retire a finished opening: the phase class and its delay leave the node,
 * which then rests in its base state — a rebuild that re-inserts the node
 * must not find an animation to replay. The closing phase keeps its class:
 * it holds the box shut (fill both) until the rebuild that remakes the row.
 *
 * @param {HTMLElement} node the animated element
 * @param {string} animation the animation name whose end settles the phase
 * @returns {void}
 */
const settleAtAnimationEnd = (node, animation) => {
  node.addEventListener('animationend', (/** @type {AnimationEvent} */ event) => {
    if (event.target !== node || event.animationName !== animation) return
    node.classList.remove('opening')
    node.style.animationDelay = ''
  })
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
  if (motion !== undefined) {
    box.style.animationDelay = `${motion.delay}ms`
    if (motion.phase === 'opening') settleAtAnimationEnd(box, 'disclose-open')
  }
  return box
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
    if (motion.phase === 'opening') settleAtAnimationEnd(chevron, 'chevron-open')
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
  wrap.append(...steps.flatMap((step) => artifactCardsOf(artifactOf(step))))
  return wrap
}

/**
 * The artifact card a finished `artifact` step shows: tap it to open the
 * artifact in the viewer; an empty list for a step that made none.
 *
 * @param {ReturnType<typeof artifactOf>} artifact
 * @returns {HTMLElement[]}
 */
const artifactCardsOf = (artifact) => (artifact === null ? [] : [artifactCard(artifact)])

/**
 * A tappable card for one artifact: its tile, its name and what it is.
 *
 * @param {{ id: string, title: string, language: string }} artifact
 * @returns {HTMLElement}
 */
const artifactCard = (artifact) => {
  const card = button(
    'document-card artifact-card',
    `Open ${artifact.title}`,
    el('span', 'document-tile', icon('file')),
    el(
      'span',
      'document-text',
      el('span', 'document-name', artifact.title),
      el(
        'span',
        'document-detail',
        `${artifact.language === 'react' ? 'React' : 'HTML'} — tap to open and interact`,
      ),
    ),
  )
  card.setAttribute('data-artifact', artifact.id)
  card.setAttribute('data-artifact-title', artifact.title)
  card.setAttribute('data-artifact-lang', artifact.language)
  return card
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
      if (motion.phase === 'opening') settleAtAnimationEnd(chevron, 'chevron-open')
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
/**
 * One transcript row's nodes and what they show. `print` is the row's
 * visible content (`transcriptPrint`): the rebuild keeps a row whose
 * print is unchanged and remakes only the rest, so a streaming delta
 * remakes one row instead of the whole transcript.
 *
 * @typedef {{ print: string, nodes: HTMLElement[] }} TranscriptRow
 */

/**
 * @param {ChatState} state
 * @param {Disclose} disclose
 * @param {TranscriptRow[]} previousRows the last build's rows, to keep from
 * @param {import('./conversation.js').Segment[]} laid the rows from `segments`
 * @param {string[]} prints the rows' prints from `transcriptPrint`
 * @param {boolean[]} reuse from `reusedRows`, aligned with `prints`
 * @returns {TranscriptRow[]}
 */
const transcriptRows = (state, disclose, previousRows, laid, prints, reuse) => {
  const streaming = state.status === 'streaming'
  const session = state.sessionId ?? ''
  const copies = new Map(replyCopies(laid).map((copy) => [copy.after, copy.text]))
  return laid.map((segment, i) => {
    const kept = reuse[i] === true ? previousRows[i] : undefined
    if (kept !== undefined) return kept
    const live = streaming && i === laid.length - 1
    const node = entering(segmentView(segment, i, live, disclose), `seg:${session}:${i}`)
    const copy = copies.get(i)
    if (copy === undefined || live) return { print: prints[i] ?? '', nodes: [node] }
    const copyButton = button('code-copy reply-copy', 'Copy reply', icon('copy'), icon('check'))
    copyButton.setAttribute('data-copy', copy)
    return {
      print: prints[i] ?? '',
      nodes: [node, entering(el('div', 'reply-actions', copyButton), `seg:${session}:${i}:copy`)],
    }
  })
}

/**
 * The waiting mark while an opened chat's transcript is on its way,
 * the live "Thinking…" row while a reply streams, and the messages queued
 * behind it.
 *
 * @param {ChatState} state
 * @param {import('./conversation.js').Segment[]} laid the rows from `segments`
 * @param {string} session
 * @returns {HTMLElement[]}
 */
const trailingNodes = (state, laid, session) => {
  const nodes = []
  // Pi RC: a chat's transcript comes over the network; say so instead of showing an empty page.
  if (state.opening && laid.length === 0) nodes.push(waitMark('page', 'Loading chat'))
  if (showsThinking(state.status === 'streaming', laid)) {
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
        'message user queued',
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
  if (segment.kind === 'shell') {
    const commandKey = `s${index}`
    return shellRun({ ...segment, commandKey, commandOpen: disclose(commandKey).open })
  }
  if (segment.kind === 'activity') {
    const node = activityView(segment.steps, index, live, disclose)
    node.setAttribute('data-segment', String(index))
    return node
  }
  const node =
    segment.kind === 'user'
      ? el(
          'div',
          'message user',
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
 * A shell command and how it ended: a card headed by the command — one
 * line until that line is tapped, then all of it — and how it ended, then
 * its output, with "Running…" standing where the output goes until it
 * arrives. A command run from the composer and a command the agent ran
 * both draw with it; only a failure is ever red, so the command and what
 * it printed always read apart from it.
 *
 * @param {{
 *   command: string,
 *   commandKey: string,
 *   commandOpen: boolean,
 *   output: string,
 *   exitCode: number | null,
 *   cancelled: boolean,
 *   running: boolean,
 *   durationMs?: number | null,
 *   excluded?: boolean,
 * }} run `commandKey` is the disclosure key of the command's own line
 * @returns {HTMLElement}
 */
const shellRun = (run) => {
  const failed = !run.running && !run.cancelled && run.exitCode !== 0
  const took = typeof run.durationMs === 'number' ? `${(run.durationMs / 1000).toFixed(1)}s` : ''
  const status = run.running
    ? null
    : run.cancelled
      ? el('span', 'shell-status failed', 'stopped')
      : failed
        ? el(
            'span',
            'shell-status failed',
            [run.exitCode === null ? 'failed' : `exit ${run.exitCode}`, took]
              .filter((part) => part !== '')
              .join(' · '),
          )
        : took === ''
          ? null
          : el('span', 'shell-status', took)
  const command = el('code', 'shell-command', run.command)
  command.setAttribute('data-toggle', run.commandKey)
  command.setAttribute('aria-expanded', String(run.commandOpen))
  const output =
    run.output !== ''
      ? el('pre', 'shell-output', run.output)
      : run.running
        ? el('p', 'shell-waiting', 'Running…')
        : null
  return el(
    'div',
    `shell-run${run.commandOpen ? ' command-open' : ''}`,
    el('div', 'shell-head', icon('terminal'), command, ...(status === null ? [] : [status])),
    ...(output === null ? [] : [output]),
    ...(run.excluded ? [el('p', 'shell-note', 'Not shared with pi')] : []),
  )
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
    if (delay === undefined) {
      // kept rows outlive their entrance window: clear what the last
      // build tagged, a full rebuild never had to
      row.classList.remove('entering')
      row.style.animationDelay = ''
      continue
    }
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
 * The sessions page's list: every recent chat grouped by day for an empty
 * query, else the search results, else — once the query is answered — a
 * no-match note, and the waiting mark until then.
 *
 * @param {ChatState} state
 * @param {number} now
 * @returns {HTMLElement[]}
 */
const searchRows = (state, now) => {
  const { query, results, answered } = state.search
  if (query.trim() === '') {
    return sessionGroups(state.recents, now).flatMap((group) => [
      el('li', 'picker-label', group.label),
      ...group.sessions.map((recent) => searchHitView(recent, '', state, now)),
    ])
  }
  if (results.length === 0) {
    // Pi RC: results come over the network; say so while they do.
    return answered === query
      ? [el('li', 'search-empty', 'No chats match')]
      : [el('li', 'list-wait', waitMark('row', 'Searching'))]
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
  const menu = button('icon-button filled', 'Open menu', icon('menu'))
  const title = el('h1', 'title', '')
  const subtitle = el('p', 'subtitle', '')
  const usageButton = button('icon-button filled usage-button', 'Usage')
  usageButton.hidden = true
  const header = el(
    'header',
    'app-header',
    menu,
    el('div', 'heading', title, subtitle),
    usageButton,
  )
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
  const chatPane = el('main', 'chat', transcript)
  chatPane.hidden = true

  const tabChat = button('tab', 'Chat', icon('chat'))
  const tabSearch = button('tab', 'Sessions', icon('sessions'))
  const tabTrash = button('tab', 'Trash', icon('archive'))
  const tabBar = el('nav', 'tab-bar', tabChat, tabSearch, tabTrash)

  const textarea = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'))
  textarea.rows = 1
  textarea.placeholder = 'Message pi…'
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
  const plus = button('round ghost composer-plus', 'Add', icon('plus'))
  const modelLabel = el('span', 'model-label', '')
  const modelChip = button('model-chip', 'Switch model', icon('thought'), modelLabel)
  const shellWhere = el('span', 'shell-where', '')
  const shellBanner = el(
    'div',
    'shell-banner',
    icon('terminal'),
    el('span', 'shell-name', 'Shell'),
    shellWhere,
  )
  const sendButton = button('round send', 'Send', icon('arrowUp'))
  sendButton.type = 'submit'
  const mic = button('round ghost mic', 'Dictate', icon('mic'))
  mic.type = 'button'
  const waveform = el('div', 'waveform', el('div', 'tape'))
  waveform.hidden = true
  const dictationCancel = button('round ghost dictation-cancel', 'Discard dictation', icon('x'))
  dictationCancel.type = 'button'
  dictationCancel.hidden = true
  const dictationText = el('div', 'dictation-text')
  dictationText.hidden = true
  const voiceNote = el('div', 'voice-note', '')
  voiceNote.hidden = true
  const voiceBody = el('p', 'voice-about', '')
  const voiceSetup = button('voice-setup', 'Set up voice input')
  const voiceLog = el('ol', 'voice-log')
  const voiceSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel flyout',
      el('div', 'sheet-head', el('span', 'sheet-title', 'Voice input')),
      voiceBody,
      voiceSetup,
      voiceLog,
    ),
  )
  voiceSheet.hidden = true
  const tile = (/** @type {string} */ label, /** @type {Parameters<typeof icon>[0]} */ name) =>
    button('tray-tile', label, icon(name), el('span', '', label))
  const menuPhoto = tile('Photo', 'image')
  const menuDocument = tile('Document', 'file')
  const menuDirectory = tile('Folder', 'folder')
  const attachMenu = el('div', 'tray-tiles', menuPhoto, menuDocument, menuDirectory)
  const menuSheet = el('div', 'sheet', el('div', 'sheet-panel tray-sheet flyout', attachMenu))
  menuSheet.hidden = true
  const composer = /** @type {HTMLFormElement} */ (el('form', 'composer'))
  const composerShell = el(
    'div',
    'composer-shell surface',
    shellBanner,
    photoRow,
    textarea,
    dictationText,
    voiceNote,
    el(
      'div',
      'composer-bar',
      plus,
      dictationCancel,
      modelChip,
      waveform,
      el('span', 'spacer'),
      mic,
      sendButton,
    ),
  )
  composer.append(jumpButton, composerShell)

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

  const modelList = el('ul', 'picker-list model-list')
  const modelSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel flyout',
      el('div', 'sheet-head', el('span', 'sheet-title', 'Model')),
      modelList,
    ),
  )
  modelSheet.hidden = true

  const usagePanel = el('div', 'usage-body')
  const usageSheet = el(
    'div',
    'sheet',
    el(
      'div',
      'sheet-panel flyout usage-panel',
      el('div', 'sheet-head', el('span', 'sheet-title', 'Usage')),
      usagePanel,
    ),
  )
  usageSheet.hidden = true

  const searchInput = /** @type {HTMLInputElement} */ (document.createElement('input'))
  searchInput.type = 'search'
  searchInput.placeholder = 'Search sessions'
  searchInput.autocomplete = 'off'
  searchInput.spellcheck = false
  searchInput.enterKeyHint = 'search'
  const searchResults = el('ul', 'search-results')
  const pickClose = button('icon-button', 'Stop selecting', icon('x'))
  const pickCount = el('span', 'pick-count', '')
  const pickDelete = button('icon-button pick-delete', 'Delete selected', icon('trash'))
  const pickBar = el('div', 'pick-bar', pickClose, pickCount, pickDelete)
  pickBar.hidden = true
  const searchSheet = el(
    'div',
    'sheet page',
    el(
      'div',
      'sheet-panel search-panel',
      pickBar,
      searchResults,
      el('div', 'search-head', el('label', 'search-field', icon('search'), searchInput)),
    ),
  )
  searchSheet.hidden = true

  const trashList = el('ul', 'search-results trash-results')
  const trashPickClose = button('icon-button', 'Stop selecting', icon('x'))
  const trashPickCount = el('span', 'pick-count', '')
  const trashPickRestore = button('icon-button', 'Restore selected', icon('restore'))
  const trashPickBar = el('div', 'pick-bar', trashPickClose, trashPickCount, trashPickRestore)
  trashPickBar.hidden = true
  const trashSheet = el(
    'div',
    'sheet page',
    el('div', 'sheet-panel search-panel', trashPickBar, trashList),
  )
  trashSheet.hidden = true

  const contextPanel = el('div', 'sheet-panel flyout action-sheet card-menu')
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

  const viewerTitle = el('span', 'viewer-title')
  const viewerClose = button('icon-button outlined', 'Close artifact', icon('x'))
  const viewerHost = el('div', 'viewer-host')
  const viewer = el('div', 'viewer', el('div', 'viewer-head', viewerTitle, viewerClose), viewerHost)
  viewer.hidden = true

  scrim.hidden = true
  root.replaceChildren(
    header,
    banner,
    homePane,
    chatPane,
    tabBar,
    drawerPane,
    scrim,
    modelSheet,
    menuSheet,
    pickerSheet,
    searchSheet,
    trashSheet,
    usageSheet,
    contextSheet,
    voiceSheet,
    preview,
    viewer,
  )
  homePane.append(composer)
  /** The bench's named surfaces: every place a test can point a gesture at. */
  const components = {
    header,
    menu,
    home: homePane,
    chat: chatPane,
    transcript,
    jump: jumpButton,
    composer,
    'composer-field': textarea,
    plus,
    send: sendButton,
    drawer: drawerPane,
    recents: recentsList,
    'model-sheet': modelSheet,
    'menu-sheet': menuSheet,
    'picker-sheet': pickerSheet,
    'search-sheet': searchSheet,
    'trash-sheet': trashSheet,
    'usage-sheet': usageSheet,
    tabs: tabBar,
    usage: usageButton,
    'context-sheet': contextSheet,
    'pick-strip': pickStrip,
    'voice-sheet': voiceSheet,
    preview,
    viewer,
  }
  for (const [name, node] of Object.entries(components)) {
    node.setAttribute('data-component', name)
  }
  return {
    preview,
    previewTrack,
    previewCount,
    previewClose,
    shownPreview: { value: null },
    viewer,
    viewerTitle,
    viewerClose,
    viewerHost,
    shownViewer: { value: null },
    header,
    menu,
    title,
    subtitle,
    banner,
    homePane,
    greetingEl,
    chatPane,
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
    modelChip,
    composerShell,
    shellWhere,
    modelLabel,
    modelSheet,
    modelList,
    mic,
    waveform,
    dictationText,
    dictationCancel,
    voiceNote,
    voiceSheet,
    voiceBody,
    voiceSetup,
    voiceLog,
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
    usageButton,
    usageSheet,
    usagePanel,
    tabBar,
    tabChat,
    tabSearch,
    tabTrash,
    searchSheet,
    searchInput,
    searchResults,
    drawerTrash,
    trashSheet,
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
    shownTab: { value: 'chat' },
    composerLayout: { value: null },
    transcriptBuilt: { value: null },
    transcriptRows: { value: [] },
    composerFocus: { value: null },
  }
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

/** How long the composer takes to morph between its layouts. */
const MORPH_MS = 260

/** The composer's morph easing (app.css `--ease-standard`). */
const MORPH_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/**
 * Lay the composer out compact (one row) or expanded (text over the bar).
 * A change morphs locally, never touching the rest of the page: the
 * composer's parts slide from where they were to where they now sit
 * (FLIP), its height animates, and the model chip fades in. The page around
 * it follows the height through ordinary layout. Without motion it
 * switches. A change that coincides with a focus change (the keyboard is
 * coming or going) skips the height animation; the slides and fade still
 * run.
 *
 * @param {Refs} refs
 * @param {'compact' | 'expanded'} layout
 * @param {boolean} focusChanged whether the change coincides with a composer
 *   focus change
 * @returns {void}
 */
const setComposerLayout = (refs, layout, focusChanged) => {
  const previous = refs.composerLayout.value
  if (previous === layout) return
  refs.composerLayout.value = layout
  const switchLayout = () => refs.composer.classList.toggle('compact', layout === 'compact')
  const calm = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  const shell = /** @type {HTMLElement | null} */ (refs.composer.querySelector('.composer-shell'))
  if (previous === null || calm || shell === null || typeof shell.animate !== 'function') {
    switchLayout()
    return
  }
  const moving = [refs.plus, refs.textarea, refs.sendButton]
  const before = moving.map((part) => part.getBoundingClientRect())
  const fromHeight = shell.getBoundingClientRect().height
  switchLayout()
  const toHeight = shell.getBoundingClientRect().height
  const timing = { duration: MORPH_MS, easing: MORPH_EASE }
  moving.forEach((part, i) => {
    const was = before[i]
    const now = part.getBoundingClientRect()
    if (was === undefined) return
    const dx = was.left - now.left
    const dy = was.top - now.top
    if (dx === 0 && dy === 0) return
    part.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], timing)
  })
  if (composerMorphsHeight(focusChanged) && fromHeight !== toHeight) {
    shell.style.overflow = 'hidden'
    shell
      .animate([{ height: `${fromHeight}px` }, { height: `${toHeight}px` }], timing)
      .finished.then(
        () => (shell.style.overflow = ''),
        () => (shell.style.overflow = ''),
      )
  }
  if (layout === 'expanded') refs.modelChip.animate([{ opacity: 0 }, { opacity: 1 }], timing)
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
 * The full-screen artifact viewer: a sandboxed frame over `/view/<id>`,
 * rebuilt only when a different artifact opens and emptied on close so a
 * closed artifact stops running.
 *
 * @param {Refs} refs
 * @param {import('./state.js').ArtifactView | null} viewer
 */
const renderViewer = (refs, viewer) => {
  setPresence(refs.viewer, viewer !== null)
  if (viewer === null) {
    if (refs.shownViewer.value !== null) {
      refs.shownViewer.value = null
      refs.viewerHost.replaceChildren()
    }
    return
  }
  if (refs.shownViewer.value !== viewer.id) {
    refs.shownViewer.value = viewer.id
    refs.viewerTitle.textContent = viewer.title
    const frame = document.createElement('iframe')
    frame.className = 'viewer-frame'
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('title', viewer.title)
    frame.src = `view/${viewer.id}`
    refs.viewerHost.replaceChildren(frame)
  }
}

/**
 * The header's small context ring; red from 90%. An empty ring draws no
 * fill at all, since a round line cap would still show a dot.
 *
 * @param {number} percent 0–100
 * @returns {HTMLElement}
 */
const ring = (percent) => {
  const filled = Math.max(0, Math.min(100, Math.round(percent)))
  const span = el('span', `ring${filled >= 90 ? ' high' : ''}`)
  span.innerHTML =
    '<svg viewBox="0 0 36 36" aria-hidden="true">' +
    '<circle class="ring-track" cx="18" cy="18" r="14" pathLength="100"/>' +
    (filled === 0
      ? ''
      : `<circle class="ring-fill" cx="18" cy="18" r="14" pathLength="100" stroke-dasharray="${filled} 100" transform="rotate(-90 18 18)"/>`) +
    '</svg>'
  return span
}

/**
 * The usage sheet's contents: the context window as one line over a slim
 * meter, then the four rows of `usageSummary`.
 *
 * @param {import('./state.js').ChatUsage | null} usage
 * @returns {HTMLElement[]}
 */
const usageView = (usage) => {
  if (usage === null) return [el('p', 'usage-loading', 'Loading…')]
  const summary = usageSummary(usage)
  const percent = summary.percent ?? 0
  const fill = el('span', `usage-meter-fill${percent >= 90 ? ' high' : ''}`)
  fill.style.width = `${Math.min(100, percent)}%`
  return [
    el(
      'div',
      'usage-context',
      el('span', 'usage-label', 'Context'),
      el('span', 'usage-value', summary.context),
      el('span', 'usage-percent', summary.percent === null ? '–' : `${summary.percent}%`),
    ),
    el('span', 'usage-meter', fill),
    el(
      'dl',
      'usage-rows',
      ...summary.rows.flatMap(([label, value]) => [el('dt', '', label), el('dd', '', value)]),
    ),
  ]
}

/** tokens.css `--tab-slide`: how long a change of tab takes. */
const TAB_SLIDE_MS = 300

/** tokens.css `--tab-shift` to the left: where the chat's content drifts as it fades. */
const TAB_SHIFTED = 'translateX(-1.875rem)'

/** tokens.css `--ease-standard`, the pages' easing, so the chat moves in step. */
const TAB_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/**
 * The chat's content leaving on the shared axis (app.css `axis-out-left`):
 * faded and drifted left by 30% of the way, then held there.
 */
const CHAT_OUT = [
  { opacity: 1, transform: 'none' },
  { offset: 0.3, opacity: 0, transform: TAB_SHIFTED },
  { opacity: 0, transform: TAB_SHIFTED },
]

/** The chat's content coming back (app.css `axis-in-left`): waits out 30%, then glides in. */
const CHAT_IN = [
  { opacity: 0, transform: TAB_SHIFTED },
  { offset: 0.3, opacity: 0 },
  { opacity: 1, transform: 'none' },
]

/**
 * Animate a change of tab along the bar. The app root carries the
 * direction, which app.css reads to move the pages on a shared axis. The
 * chat is no page: its card stays put and its content moves the same way
 * here, on the left of every page.
 *
 * @param {Refs} refs
 * @param {import('./tabswipe.js').Tab} tab the tab now open
 * @param {ChatState['view']} view which of home and chat shows under the pages
 * @returns {void}
 */
const slideTabs = (refs, tab, view) => {
  const direction = tabDirection(refs.shownTab.value, tab)
  const from = refs.shownTab.value
  refs.shownTab.value = tab
  if (direction === null) return
  refs.tabBar.parentElement?.setAttribute('data-tab-motion', direction)
  refs.tabBar.parentElement?.setAttribute(
    'data-tab-span',
    tab !== 'chat' && from !== 'chat' ? 'pages' : 'chat',
  )
  if (tab !== 'chat' && from !== 'chat') return
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true) return
  const content = view === 'home' ? refs.greetingEl.parentElement : refs.transcript
  content?.animate(direction === 'next' ? CHAT_OUT : CHAT_IN, {
    duration: TAB_SLIDE_MS,
    easing: TAB_EASE,
  })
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
 * A moment as the phone's clock shows it, such as 01:01.
 *
 * @param {number} at ms epoch
 * @returns {string}
 */
const clockTime = (at) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

/**
 * The model sheet's rows: a line saying what the ranking is for (or that
 * the quota is used up, and when it is back), then each ranked choice with
 * what it is for and what it costs against the default. The choice in
 * force is filled; every row dims while the plan is out of quota.
 *
 * @param {ChatState} state
 * @param {number} now
 * @returns {HTMLElement[]}
 */
const choiceRows = (state, now) => {
  const choices = choicesFor(state)
  const spentAt = state.out[PLAN.provider] ?? 0
  const backAt = spentAt > now ? spentAt : null
  const lead =
    backAt !== null
      ? `${PLAN.name}'s limit is used up · back at ${clockTime(backAt)}`
      : choiceMode(state) === 'project'
        ? 'Best for project work first'
        : 'Best for conversations first'
  const current = currentChoice(state)
  return [
    el('li', 'picker-label', lead),
    ...choices.map((choice, index) => {
      const item = el(
        'li',
        [
          'picker-item',
          'choice',
          current !== null && sameChoice(current, choice) ? 'current' : '',
          backAt === null ? '' : 'out',
          state.modelSheet.applying === index ? 'applying' : '',
        ]
          .filter(Boolean)
          .join(' '),
        el(
          'span',
          'recent-text',
          el('span', 'recent-title', choice.label),
          el('span', 'recent-meta', choice.note),
        ),
        // Pi RC: the laptop applies the choice over the network; mark it until it answers.
        ...(state.modelSheet.applying === index ? [waitMark('inline', 'Applying')] : []),
      )
      item.setAttribute('data-choice', String(index))
      return item
    }),
  ]
}

/**
 * Scroll positions of the transcript's scrollable blocks — tables, code
 * listings, tool outputs — keyed by row and order within it, per session.
 * A rebuild creates fresh elements scrolled to zero; the reader's place
 * is captured before one and handed back after.
 *
 * @type {{ session: string | null, positions: Map<string, [number, number]> }}
 */
const across = { session: null, positions: new Map() }

/** The transcript's scrollable blocks. */
const ACROSS = '.table-scroll, pre'

/**
 * Remember where each scrollable block of the built transcript is
 * scrolled, keyed by its row's `data-segment` and its order in the row.
 *
 * @param {HTMLElement} transcript
 * @param {string | null} session
 * @returns {void}
 */
const captureAcross = (transcript, session) => {
  if (across.session !== session) {
    across.session = session
    across.positions.clear()
  }
  /** @type {Map<string, number>} */
  const ordinals = new Map()
  for (const node of transcript.querySelectorAll(ACROSS)) {
    const row = node.closest('[data-segment]')
    if (row === null || (node.scrollLeft === 0 && node.scrollTop === 0)) continue
    const seg = row.getAttribute('data-segment') ?? ''
    const ordinal = ordinals.get(seg) ?? 0
    ordinals.set(seg, ordinal + 1)
    across.positions.set(`${seg}:${ordinal}`, [node.scrollLeft, node.scrollTop])
  }
}

/**
 * Hand the remembered scroll positions back to the freshly built blocks.
 *
 * @param {HTMLElement} transcript
 * @returns {void}
 */
const restoreAcross = (transcript) => {
  if (across.positions.size === 0) return
  /** @type {Map<string, number>} */
  const ordinals = new Map()
  for (const node of transcript.querySelectorAll(ACROSS)) {
    const row = node.closest('[data-segment]')
    if (row === null) continue
    const seg = row.getAttribute('data-segment') ?? ''
    const ordinal = ordinals.get(seg) ?? 0
    ordinals.set(seg, ordinal + 1)
    const position = across.positions.get(`${seg}:${ordinal}`)
    if (position === undefined) continue
    node.scrollLeft = position[0]
    node.scrollTop = position[1]
  }
}

/**
 * Render the state into the persistent skeleton.
 *
 * @param {Refs} refs
 * @param {ChatState} state
 * @param {{ pinned: boolean, holding?: boolean, greeting: string, now: number, frozen?: boolean }} opts
 *   `frozen`: a finger is on the transcript or a pick is in progress —
 *   rebuilding it would drop the touch's target or the pick's text, so
 *   the transcript waits for the gesture to end; everything else renders
 * @returns {void}
 */
export const renderApp = (
  refs,
  state,
  { pinned, holding = false, greeting, now, frozen = false },
) => {
  const inChat = state.view === 'chat'
  refs.homePane.hidden = inChat
  refs.chatPane.hidden = !inChat
  const pane = inChat ? refs.chatPane : refs.homePane
  if (refs.composer.parentElement !== pane) pane.append(refs.composer)
  const heading = headerText(state)
  refs.title.textContent = heading.title
  refs.subtitle.textContent = heading.subtitle
  const shown = {
    session: state.sessionId,
    title: heading.title,
    named: state.sessionTitle !== null && heading.title === state.sessionTitle,
  }
  if (titleLands(refs.shownTitle.value, shown)) land(refs.title)
  refs.shownTitle.value = shown
  refs.usageButton.hidden =
    state.view !== 'chat' || state.sessionId === null || activeTab(state) !== 'chat'
  refs.usageButton.replaceChildren(ring(state.usage?.context?.percent ?? 0))
  if (state.usageOpen) refs.usagePanel.replaceChildren(...usageView(state.usage))
  setPresence(refs.usageSheet, state.usageOpen)
  const tabs = showsTabs(state)
  refs.tabBar.hidden = !tabs
  refs.tabBar.parentElement?.classList.toggle('with-tabs', tabs)
  const active = activeTab(state)
  slideTabs(refs, active, state.view)
  refs.tabChat.classList.toggle('active', active === 'chat')
  refs.tabSearch.classList.toggle('active', active === 'sessions')
  refs.tabTrash.classList.toggle('active', active === 'trash')

  refs.banner.querySelector('.banner-text')?.replaceChildren(String(state.error ?? ''))
  refs.banner.classList.toggle('hidden', state.error === null)
  refs.greetingEl.textContent = greeting

  const chip = chipLabel(state)
  refs.modelChip.hidden = chip === ''
  refs.modelLabel.textContent = chip
  refs.composerShell.classList.toggle('shell-mode', state.composer.shell !== null)
  refs.shellWhere.textContent =
    state.composer.shell === 'private' ? 'output stays with you' : 'output goes to pi'
  const focusChanged = state.composer.focused !== refs.composerFocus.value
  refs.composerFocus.value = state.composer.focused
  renderPreview(refs, state.preview)
  renderViewer(refs, state.viewer)
  refs.menuDirectory.hidden = inChat
  const stops = sendButtonMode(state) === 'stop'
  refs.sendButton.replaceChildren(icon(stops ? 'stop' : 'arrowUp'))
  refs.sendButton.setAttribute('aria-label', stops ? 'Stop' : 'Send')
  refs.sendButton.classList.toggle('stop', stops)
  refs.sendButton.classList.toggle('waiting', state.sendWaiting)
  refs.sendButton.classList.toggle('held', state.voice.phase !== 'idle')
  refs.sendButton.disabled = state.sendWaiting || state.voice.phase !== 'idle'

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
  // Pi RC: the first list comes over the network; say so until it arrives.
  const loadingRecents =
    !state.recentsLoaded && drawerRecents.length === 0
      ? [el('li', 'list-wait', waitMark('row', 'Loading chats'))]
      : []
  refs.recentsList.replaceChildren(
    ...loadingRecents,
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
  if (state.modelSheet.open) refs.modelList.replaceChildren(...choiceRows(state, now))
  const recording = state.voice.phase === 'recording'
  const transcribing = state.voice.phase === 'transcribing'
  const dictating = recording || transcribing
  refs.mic.replaceChildren(icon(recording ? 'stop' : 'mic'))
  refs.mic.setAttribute('aria-label', recording ? 'Stop dictation' : 'Dictate')
  refs.mic.classList.toggle('recording', recording)
  refs.mic.classList.toggle('busy', transcribing)
  refs.composer.classList.toggle('dictating', dictating)
  refs.waveform.classList.toggle('decoding', transcribing)
  refs.waveform.hidden = !dictating
  refs.dictationCancel.hidden = !dictating
  refs.textarea.readOnly = dictating
  refs.voiceNote.hidden = state.voice.error === null
  refs.voiceNote.textContent = state.voice.error ?? ''
  setPresence(refs.voiceSheet, state.voice.open)
  if (state.voice.open) {
    refs.voiceBody.textContent =
      state.voice.status === 'ready'
        ? 'Voice input is ready. Tap the mic, talk, tap stop — the words land in the composer.'
        : 'PiChat hears you through Parakeet, built and run on this phone by whisper.cpp — nothing leaves it. Setting it up downloads the source, builds it and fetches the model (about 700 MB); it takes a few minutes.'
    refs.voiceSetup.hidden = state.voice.status === 'ready'
    refs.voiceSetup.disabled = state.voice.settingUp
    refs.voiceSetup.textContent = state.voice.settingUp ? 'Setting up…' : 'Set up voice input'
    refs.voiceLog.replaceChildren(...state.voice.log.map((line) => el('li', '', line)))
  }
  setPresence(refs.menuSheet, state.menuOpen)
  // A closed picker keeps what it last showed while its sheet slides away.
  if (state.picker.open) renderPicker(refs, state)
  setPresence(refs.pickerSheet, state.picker.open)
  setComposerLayout(refs, composerMode(state), focusChanged)

  if (state.search.open) refs.searchResults.replaceChildren(...searchRows(state, now))
  else if (document.activeElement === refs.searchInput) refs.searchInput.blur()
  refs.pickBar.hidden = state.search.picked === null
  refs.pickCount.textContent = `${state.search.picked?.length ?? 0} selected`
  setPresence(refs.searchSheet, state.search.open)
  if (!state.search.open && document.activeElement === refs.searchInput) refs.searchInput.blur()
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
    .map(([key]) => key.slice(session.length + 1))
    .join()
  const inputs = transcriptInputs(state, closing)
  if (!frozen && !sameTranscript(refs.transcriptBuilt.value, inputs)) {
    captureAcross(refs.transcript, state.sessionId)
    const laid = segments(state.turns)
    const reuse = reusedRows(refs.transcriptBuilt.value, inputs)
    const rows = transcriptRows(
      state,
      disclose,
      refs.transcriptRows.value,
      laid,
      inputs.print,
      reuse,
    )
    const session = state.sessionId ?? ''
    rows.forEach((row, i) => {
      // kept rows may have shifted: the tags carry the row's place
      row.nodes[0]?.setAttribute('data-segment', String(i))
      row.nodes[0]?.setAttribute('data-enter', `seg:${session}:${i}`)
      row.nodes[1]?.setAttribute('data-enter', `seg:${session}:${i}:copy`)
    })
    const trailing = trailingNodes(state, laid, session)
    applyEntrances([...rows.flatMap((row) => row.nodes), ...trailing], refs.entrances, now)
    refs.transcript.replaceChildren(...rows.flatMap((row) => row.nodes), ...trailing)
    restoreAcross(refs.transcript)
    refs.transcriptBuilt.value = inputs
    refs.transcriptRows.value = rows
  }
  // after the transcript: a rebuilt transcript drops the old text nodes the
  // highlight's ranges pointed at
  paintTextPick(refs, state)
  refs.transcript.scrollTop = keepPinned(refs.transcript, pinned, holding)
}
