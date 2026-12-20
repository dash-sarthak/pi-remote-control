/**
 * A visual mode pick as markdown: the picked part of the chat, given as a
 * plain tree of the page's elements, written back as the markdown that
 * shows it, so code blocks, photos, tables and lists keep their shape
 * when it is pasted. Only message text counts: pi's replies, the user's
 * words, and the user's photos and documents as placeholders. Buttons,
 * code headers, thoughts and tool activity are left out — thoughts copy
 * whole, by long press.
 *
 * @typedef {{ tag: string, classes: string[], attrs: Record<string, string>, children: PickNode[] }} PickElement
 * @typedef {PickElement | { text: string }} PickNode
 */

/** Elements whose contents are message text. */
const TEXT_ROOTS = [['message', 'assistant', 'md'], ['msg-text']]

/**
 * @param {PickElement} node
 * @param {...string} classes
 * @returns {boolean}
 */
const has = (node, ...classes) => classes.every((each) => node.classes.includes(each))

/** @param {PickElement} node */
const isChrome = (node) =>
  node.tag === 'button' || node.tag === 'header' || has(node, 'reply-actions')

/**
 * Whether a pick has parts that plain text loses: a code block, a photo,
 * a table or a document.
 *
 * @param {PickNode[]} nodes
 * @returns {boolean}
 */
export const isRich = (nodes) =>
  nodes.some(
    (node) =>
      'tag' in node &&
      (has(node, 'code-block') ||
        (node.tag === 'pre' && !has(node, 'tool-output')) ||
        node.tag === 'table' ||
        (node.tag === 'img' && has(node, 'photo')) ||
        has(node, 'document-card') ||
        isRich(node.children)),
  )

/**
 * The first element under a node (or the node) carrying a class.
 *
 * @param {PickElement} node
 * @param {string} name
 * @returns {PickElement | undefined}
 */
const findClass = (node, name) => {
  if (has(node, name)) return node
  for (const child of node.children) {
    const found = 'tag' in child ? findClass(child, name) : undefined
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * All the text under some nodes, as it reads.
 *
 * @param {PickNode[]} nodes
 * @returns {string}
 */
const textOf = (nodes) =>
  nodes.map((node) => ('text' in node ? node.text : textOf(node.children))).join('')

/**
 * Inline markdown for a run of nodes: styles, code and links.
 *
 * @param {PickNode[]} nodes
 * @returns {string}
 */
const inline = (nodes) =>
  nodes
    .map((node) => {
      if ('text' in node) return node.text
      if (isChrome(node)) return ''
      const inner = inline(node.children)
      if (inner === '' && node.tag !== 'br') return ''
      if (node.tag === 'strong' || node.tag === 'b') return `**${inner}**`
      if (node.tag === 'em' || node.tag === 'i') return `*${inner}*`
      if (node.tag === 'code') return `\`${inner}\``
      if (node.tag === 'a') return `[${inner}](${node.attrs.href ?? ''})`
      if (node.tag === 'br') return '\n'
      return inner
    })
    .join('')

/**
 * A fenced code block, its fence longer than any backtick run inside.
 *
 * @param {string} code
 * @param {string} lang
 * @returns {string}
 */
const fenced = (code, lang) => {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((run) => run[0].length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${lang}\n${code.replace(/\n$/, '')}\n${fence}`
}

/**
 * A table's rows as a markdown table, the first row as its head.
 *
 * @param {PickElement} table
 * @returns {string}
 */
const tableOf = (table) => {
  /** @type {string[][]} */
  const rows = []
  /** @param {PickNode[]} nodes */
  const collect = (nodes) => {
    for (const node of nodes) {
      if (!('tag' in node)) continue
      if (node.tag === 'tr') {
        rows.push(
          node.children.flatMap((cell) =>
            'tag' in cell && (cell.tag === 'td' || cell.tag === 'th')
              ? [inline(cell.children).trim()]
              : [],
          ),
        )
      } else collect(node.children)
    }
  }
  collect([table])
  const width = Math.max(0, ...rows.map((row) => row.length))
  const line = (/** @type {string[]} */ cells) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`
  const [head, ...body] = rows
  if (head === undefined) return ''
  return [line(head), line(Array(width).fill('---')), ...body.map(line)].join('\n')
}

/**
 * How a photo or document reads in the pick: a markdown placeholder for
 * the clipboard, or, asking pi in the same chat, a reference to where it
 * was sent, which pi already has in its context.
 *
 * @typedef {{ refer: boolean }} Placing
 */

/**
 * A photo as the pick shows it. A sent photo's element carries its index
 * in the message (`data-photo`), the message's photo count
 * (`data-photos`) and, for the user's own, the message's words
 * (`data-message`).
 *
 * @param {PickElement} node
 * @param {Placing} placing
 * @returns {string}
 */
const photoOf = (node, placing) => {
  if (!placing.refer) return '![photo]()'
  const words = node.attrs['data-message']
  const count = Number(node.attrs['data-photos'] ?? '1')
  const which = Number(node.attrs['data-photo'] ?? '0') + 1
  if (words === undefined) {
    return count > 1
      ? `[image ${which} of the ${count} from your tool result]`
      : '[the image from your tool result]'
  }
  const sent = words === '' ? 'I sent earlier' : `I sent with "${words}"`
  return count > 1 ? `[photo ${which} of the ${count} ${sent}]` : `[the photo ${sent}]`
}

/**
 * The markdown blocks under some nodes.
 *
 * @param {PickNode[]} nodes
 * @param {boolean} inText whether the nodes sit inside message text
 * @param {Placing} placing
 * @returns {string[]}
 */
const blocksOf = (nodes, inText, placing) => {
  /** @type {string[]} */
  const blocks = []
  /** @type {PickNode[]} */
  let run = []
  const flush = () => {
    const text = inline(run).trim()
    if (text !== '') blocks.push(text)
    run = []
  }
  for (const node of nodes) {
    if ('text' in node || !isBlock(node)) {
      if (inText) run.push(node)
      continue
    }
    flush()
    blocks.push(...blockOf(node, inText, placing))
  }
  flush()
  return blocks
}

/** Inline elements: they continue the text around them. */
const INLINE = new Set(['strong', 'b', 'em', 'i', 'code', 'a', 'br', 'span'])

/** @param {PickElement} node */
const isBlock = (node) =>
  !INLINE.has(node.tag) ||
  has(node, 'msg-text') ||
  has(node, 'document-card') ||
  (node.tag === 'img' && has(node, 'photo'))

/**
 * The markdown blocks of one block element.
 *
 * @param {PickElement} node
 * @param {boolean} inText
 * @param {Placing} placing
 * @returns {string[]}
 */
const blockOf = (node, inText, placing) => {
  if (isChrome(node)) return []
  if (node.tag === 'img') return has(node, 'photo') ? [photoOf(node, placing)] : []
  if (has(node, 'document-card')) {
    const name = textOf([findClass(node, 'document-name') ?? node])
    return [placing.refer ? `[my document ${name}, sent earlier]` : `[${name}]()`]
  }
  const inside = inText || TEXT_ROOTS.some((classes) => has(node, ...classes))
  if (!inside) return blocksOf(node.children, false, placing)
  if (has(node, 'msg-text')) {
    const text = textOf(node.children).trim()
    return text === '' ? [] : [text]
  }
  if (has(node, 'code-block')) {
    const pre = node.children.find((child) => 'tag' in child && child.tag === 'pre')
    return pre === undefined ? [] : [fenced(textOf([pre]), node.attrs['data-lang'] ?? '')]
  }
  if (node.tag === 'pre') return has(node, 'tool-output') ? [] : [fenced(textOf([node]), '')]
  const heading = /^h([1-6])$/.exec(node.tag)
  if (heading !== null) {
    const text = inline(node.children).trim()
    return text === '' ? [] : [`${'#'.repeat(Number(heading[1]))} ${text}`]
  }
  if (node.tag === 'ul' || node.tag === 'ol' || node.tag === 'li') {
    const items = node.tag === 'li' ? [node] : node.children
    const lines = items.flatMap((item, i) => {
      if (!('tag' in item)) return []
      const text = blocksOf(item.children, true, placing).join(' ')
      return text === '' ? [] : [`${node.tag === 'ol' ? `${i + 1}.` : '-'} ${text}`]
    })
    return lines.length === 0 ? [] : [lines.join('\n')]
  }
  if (node.tag === 'table') {
    const table = tableOf(node)
    return table === '' ? [] : [table]
  }
  if (node.tag === 'blockquote') {
    const quoted = blocksOf(node.children, true, placing).join('\n\n')
    return quoted === '' ? [] : [quoted.replace(/^/gm, '> ').replace(/^> $/gm, '>')]
  }
  return blocksOf(node.children, true, placing)
}

/**
 * A pick as markdown.
 *
 * @param {PickNode[]} nodes the picked part of the chat, with the elements around it
 * @param {Partial<Placing>} [placing] `refer`: photos and documents as
 *   references to where they were sent, for asking pi in the same chat
 * @returns {string}
 */
export const toMarkdown = (nodes, { refer = false } = {}) =>
  blocksOf(nodes, false, { refer }).join('\n\n')
