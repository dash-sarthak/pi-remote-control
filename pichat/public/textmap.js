/**
 * The chat's text as picking sees it: every message's visible text in
 * order, flattened to one string (blocks joined by a line break, table
 * cells by a tab), with the way back from string offsets to the page.
 *
 * @typedef {{ text: string, block: object, cell: object | null }} TextItem
 * @typedef {{ text: string, nodes: Text[], starts: number[] }} TextMap `starts[i]` is where
 *   `nodes[i]`'s text begins in `text`
 */

import { isRich, toMarkdown } from './pickmarkdown.js'

/** Where picking may land: a user's message text and pi's replies; thoughts copy whole, by long press. */
export const PICKABLE = '.message.user .msg-text, .message.assistant.md'

/** Text inside these is chrome, not message: code headers and buttons. */
const CHROME = 'button, .code-block > header, .reply-actions'

/** What counts as one block of text. */
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, pre, tr, blockquote, .msg-text, .message'

/**
 * Join text pieces into one string: as they are within a block, a tab
 * between table cells of one row, a line break between blocks. Empty
 * pieces add nothing.
 *
 * @param {TextItem[]} items
 * @returns {{ text: string, starts: number[] }} `starts[i]` is where item i begins
 */
export const flatten = (items) => {
  let text = ''
  /** @type {number[]} */
  const starts = []
  /** @type {TextItem | null} */
  let last = null
  for (const item of items) {
    if (item.text !== '' && last !== null) {
      if (item.block !== last.block) text += '\n'
      else if (item.cell !== last.cell) text += '\t'
    }
    starts.push(text.length)
    text += item.text
    if (item.text !== '') last = item
  }
  return { text, starts }
}

/**
 * Read the transcript's pickable text.
 *
 * @param {HTMLElement} transcript
 * @returns {TextMap}
 */
export const buildTextMap = (transcript) => {
  /** @type {Text[]} */
  const nodes = []
  /** @type {TextItem[]} */
  const items = []
  for (const root of transcript.querySelectorAll(PICKABLE)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement
      if (parent === null || parent.closest(CHROME) !== null) continue
      const text = /** @type {Text} */ (node)
      nodes.push(text)
      items.push({
        text: text.data,
        block: parent.closest(BLOCK) ?? root,
        cell: parent.closest('td, th'),
      })
    }
  }
  const { text, starts } = flatten(items)
  return { text, nodes, starts }
}

/**
 * The text node holding a flat offset, and the offset inside it. An offset
 * on a joining break belongs to the end of the piece before it.
 *
 * @param {TextMap} map
 * @param {number} offset
 * @returns {{ node: Text, offset: number } | null}
 */
const pointOf = (map, offset) => {
  for (let i = map.nodes.length - 1; i >= 0; i--) {
    const start = map.starts[i] ?? 0
    const node = map.nodes[i]
    if (node !== undefined && start <= offset) {
      return { node, offset: Math.min(offset - start, node.data.length) }
    }
  }
  return null
}

/**
 * The page range for a flat span.
 *
 * @param {TextMap} map
 * @param {number} from
 * @param {number} to
 * @returns {Range | null}
 */
export const rangeOf = (map, from, to) => {
  const start = pointOf(map, from)
  const end = pointOf(map, to)
  if (start === null || end === null) return null
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return range
}

/** The attributes markdown needs: a link's target, a code block's language, a photo's place. */
const KEPT_ATTRIBUTES = ['href', 'data-lang', 'data-photo']

/** How much of a message's words a reference to its photos quotes. */
const QUOTED_WORDS = 40

/**
 * What a reference to a sent photo needs beyond its index: how many
 * photos its message holds and, for the user's own, the message's words.
 *
 * @param {Element} photo
 * @returns {Record<string, string>}
 */
const photoPlace = (photo) => {
  const count = { 'data-photos': String(photo.parentElement?.childElementCount ?? 1) }
  const message = photo.closest('.message.user')
  if (message === null) return count
  const words = (message.querySelector('.msg-text')?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const quoted = words.length > QUOTED_WORDS ? `${words.slice(0, QUOTED_WORDS).trimEnd()}…` : words
  return { ...count, 'data-message': quoted }
}

/**
 * The part of a page node inside a range, as a plain tree for markdown.
 * Read from the page in place, never cloned: a cloned photo would decode
 * its image again.
 *
 * @param {Node} node
 * @param {Range} range whose ends sit in text nodes
 * @returns {import('./pickmarkdown.js').PickNode[]}
 */
const treeIn = (node, range) => {
  if (!range.intersectsNode(node)) return []
  if (node instanceof Text) {
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.data.length
    return [{ text: node.data.slice(start, end) }]
  }
  if (!(node instanceof Element)) return []
  return [
    { ...shellOf(node), children: [...node.childNodes].flatMap((child) => treeIn(child, range)) },
  ]
}

/**
 * An element without its children.
 *
 * @param {Element} element
 * @returns {import('./pickmarkdown.js').PickElement}
 */
const shellOf = (element) => ({
  tag: element.tagName.toLowerCase(),
  classes: [...element.classList],
  attrs: {
    ...Object.fromEntries(
      KEPT_ATTRIBUTES.flatMap((name) => {
        const value = element.getAttribute(name)
        return value === null ? [] : [[name, value]]
      }),
    ),
    ...(element.matches('img.photo') ? photoPlace(element) : {}),
  },
  children: [],
})

/**
 * A flat span as markdown, when it reaches over something plain text
 * loses (a code block, a photo, a table, a document); null when plain
 * text keeps it whole. The elements around the span come with it, so a
 * span inside a list item still reads as one.
 *
 * @param {TextMap} map
 * @param {number} from
 * @param {number} to
 * @param {{ refer?: boolean }} [placing] `refer`: photos and documents as
 *   references to where they were sent, for asking pi in the same chat
 * @returns {string | null}
 */
export const pickedMarkdown = (map, from, to, placing = {}) => {
  const range = rangeOf(map, from, to)
  if (range === null) return null
  const common = range.commonAncestorContainer
  const picked =
    common instanceof Element
      ? [...common.childNodes].flatMap((child) => treeIn(child, range))
      : treeIn(common, range)
  if (!isRich(picked)) return null
  let nodes = picked
  for (
    let around = common instanceof Element ? common : common.parentElement;
    around !== null && !around.classList.contains('transcript');
    around = around.parentElement
  ) {
    nodes = [{ ...shellOf(around), children: nodes }]
  }
  return toMarkdown(nodes, placing)
}

/**
 * The flat offset of the character under a point, or the nearest one in
 * the message there. Measured per character, only in the touched message:
 * a long press asks once.
 *
 * @param {TextMap} map
 * @param {number} x
 * @param {number} y
 * @returns {number | null} null when the point is on no message
 */
export const offsetFromPoint = (map, x, y) => {
  const hit = document.elementFromPoint(x, y)
  const root = hit?.closest(PICKABLE) ?? hit?.querySelector(PICKABLE)
  if (root === null || root === undefined) return null
  const range = document.createRange()
  let best = null
  let bestDistance = Infinity
  map.nodes.forEach((node, i) => {
    if (!root.contains(node)) return
    for (let at = 0; at < node.data.length; at++) {
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      for (const rect of range.getClientRects()) {
        const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
        const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
        const distance = dy * 1000 + dx
        if (distance < bestDistance) {
          bestDistance = distance
          best = (map.starts[i] ?? 0) + at
        }
        if (distance === 0) return
      }
    }
  })
  return best
}

/**
 * The characters of the chat's text from a flat offset on, one way: their
 * offsets with the text node and place each sits in. Joining breaks have
 * no character on the page and are passed over.
 *
 * @param {TextMap} map
 * @param {number} from
 * @param {1 | -1} step
 * @returns {Generator<{ offset: number, node: Text, at: number }>}
 */
function* charsFrom(map, from, step) {
  let i = map.nodes.length - 1
  while (i > 0 && (map.starts[i] ?? 0) > from) i--
  let at = from - (map.starts[i] ?? 0)
  for (; i >= 0 && i < map.nodes.length; i += step) {
    const node = /** @type {Text} */ (map.nodes[i])
    const start = map.starts[i] ?? 0
    if (at >= node.data.length) at = step > 0 ? node.data.length : node.data.length - 1
    for (; at >= 0 && at < node.data.length; at += step) yield { offset: start + at, node, at }
    const next = map.nodes[i + step]
    at = step > 0 ? 0 : (next?.data.length ?? 0) - 1
  }
}

/** How far a line step looks before giving up, in characters. */
const LINE_SCAN = 6000

/**
 * The flat offset of the character on the next line up or down from
 * `from` whose middle is nearest `x`: what moving a selection end by one
 * line lands on. Measured per character, only until that line is passed.
 *
 * @param {TextMap} map
 * @param {number} from the offset whose line to leave
 * @param {1 | -1} direction down (1) or up (-1)
 * @param {number} x the column to keep, in client px
 * @returns {number | null} null at the first or last line
 */
export const lineOffset = (map, from, direction, x) => {
  const range = document.createRange()
  /** @param {Text} node @param {number} at */
  const rectOf = (node, at) => {
    range.setStart(node, at)
    range.setEnd(node, at + 1)
    return range.getClientRects()[0] ?? null
  }
  /** @type {DOMRect | null} */
  let base = null
  /** @type {{ top: number, bottom: number } | null} */
  let line = null
  let best = null
  let bestDistance = Infinity
  let seen = 0
  for (const char of charsFrom(map, from, direction)) {
    if (++seen > LINE_SCAN) break
    const rect = rectOf(char.node, char.at)
    if (rect === null || rect.height === 0) continue
    if (base === null) {
      base = rect
      continue
    }
    const beyond = direction > 0 ? rect.top >= base.bottom - 2 : rect.bottom <= base.top + 2
    if (!beyond) continue
    if (line === null) line = { top: rect.top, bottom: rect.bottom }
    else if (rect.top >= line.bottom - 2 || rect.bottom <= line.top + 2) break
    const distance = Math.abs(rect.left + rect.width / 2 - x)
    if (distance < bestDistance) {
      bestDistance = distance
      best = char.offset
    }
  }
  return best
}

/**
 * Where the caret of a selection end sits on screen: right after the last
 * picked character for the end, right before the first for the start.
 *
 * @param {TextMap} map
 * @param {number} offset
 * @param {'start' | 'end'} side
 * @returns {DOMRect | null}
 */
export const caretRect = (map, offset, side) => {
  const char = charsFrom(
    map,
    side === 'end' ? Math.max(0, offset - 1) : offset,
    side === 'end' ? -1 : 1,
  ).next().value
  if (char === undefined) return null
  const range = document.createRange()
  range.setStart(char.node, char.at)
  range.setEnd(char.node, char.at + 1)
  return range.getClientRects()[0] ?? null
}
