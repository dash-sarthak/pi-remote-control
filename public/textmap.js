/**
 * The chat's text as picking sees it: every message's visible text in
 * order, flattened to one string (blocks joined by a line break, table
 * cells by a tab), with the way back from string offsets to the page.
 *
 * @typedef {{ text: string, block: object, cell: object | null }} TextItem
 * @typedef {{ text: string, nodes: Text[], starts: number[] }} TextMap `starts[i]` is where
 *   `nodes[i]`'s text begins in `text`
 */

/** Where picking may land: a user's message text and pi's replies. */
const PICKABLE = '.message.user .msg-text, .message.assistant.md'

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
 * The message (its `data-segment`) holding a flat offset.
 *
 * @param {TextMap} map
 * @param {number} offset
 * @returns {number | null}
 */
export const segmentAt = (map, offset) => {
  const point = pointOf(map, offset)
  const row = point?.node.parentElement?.closest('[data-segment]')
  return row === null || row === undefined ? null : Number(row.getAttribute('data-segment'))
}
