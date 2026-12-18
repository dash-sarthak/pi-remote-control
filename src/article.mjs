/**
 * Reading a web page as an article: the metadata a page declares about
 * itself, the text a reader would see (as markdown, with the chrome around
 * it left out), and the signs that what is visible is only the free part.
 *
 * @typedef {import('./html.mjs').Node} Node
 *
 * @typedef {Object} Article
 * @property {string | null} title
 * @property {string | null} site
 * @property {string | null} byline
 * @property {string | null} published ISO 8601, or the page's own wording when it has no known format
 * @property {string | null} description
 * @property {string | null} lang
 * @property {boolean | null} free the page's own `isAccessibleForFree` claim; null when it makes none
 * @property {string} body the article as markdown
 * @property {number} chars characters of the whole article, whitespace excluded
 * @property {boolean} truncated whether `body` was cut at `maxChars`
 */

import {
  attr,
  classes,
  descendants,
  isInvisible,
  parseHtml,
  rawText,
  textContent,
} from './html.mjs'

/** The most article text one call returns. */
export const MAX_CHARS = 20_000

/** archive.today's snapshots wrap the saved page in a `#CONTENT` block under a toolbar of their own. */
const ARCHIVE_HOST = /(^|\.)archive\.(ph|is|today|li|fo|vn|md|cd|pt|ay|cs|lu|eu|mx|vc|nn)$/

/** schema.org types that carry an article's text. */
const ARTICLE_TYPES = new Set([
  'Article',
  'NewsArticle',
  'BlogPosting',
  'LiveBlogPosting',
  'ScholarlyArticle',
  'Report',
  'TechArticle',
  'AnalysisNewsArticle',
  'OpinionNewsArticle',
  'Speech',
  'SatiricalArticle',
  'AdvertiserContentArticle',
  'WebPage',
])

/** Elements that are never article text. */
const PRUNED = new Set([
  'nav',
  'aside',
  'form',
  'button',
  'select',
  'option',
  'optgroup',
  'label',
  'input',
  'textarea',
  'iframe',
  'canvas',
  'video',
  'audio',
  'object',
  'embed',
  'dialog',
  'menu',
  'menuitem',
  'map',
  'area',
  'frame',
  'frameset',
  'search',
])

/** Roles that are never article text. */
const PRUNED_ROLES = new Set([
  'navigation',
  'banner',
  'complementary',
  'search',
  'alert',
  'alertdialog',
])

/** Elements scored as paragraphs by tag. */
const PARAGRAPHS = new Set(['p', 'pre', 'td', 'th', 'blockquote'])

/** Elements that flow inside a line of text. */
const INLINE = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'big',
  'br',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'font',
  'i',
  'img',
  'ins',
  'kbd',
  'label',
  'mark',
  'meter',
  'output',
  'progress',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'time',
  'tt',
  'u',
  'var',
  'wbr',
])

/** Inline styles that make an element a block of its own. */
const BLOCK_STYLE = /display\s*:\s*(block|list-item|flex|grid|table-cell)/i

/**
 * Whether an element is a paragraph of prose: one by tag, or any block that
 * holds nothing but inline content (archive.today rewrites every `p` into a
 * styled `div`, and some sites never use `p` at all).
 *
 * @param {Node} node
 * @returns {boolean}
 */
const paragraph = (node) =>
  PARAGRAPHS.has(node.tag) ||
  ((BLOCKS.has(node.tag) || BLOCK_STYLE.test(attr(node, 'style') ?? '')) &&
    node.children.every((each) => each.tag === '#text' || INLINE.has(each.tag)))

/**
 * Class and id tokens that mark chrome whatever their size: a comments
 * section is never part of the article.
 */
const NOISE = new Set([
  'ad',
  'ads',
  'advert',
  'adverts',
  'advertisement',
  'advertisements',
  'banner',
  'breadcrumbs',
  'byline',
  'bylines',
  'comment',
  'comments',
  'consent',
  'cookie',
  'footer',
  'masthead',
  'menu',
  'menus',
  'nav',
  'navbar',
  'navigation',
  'newsletter',
  'newsletters',
  'promo',
  'promos',
  'related',
  'share',
  'sharing',
  'sidebar',
  'signup',
  'social',
  'sponsor',
  'sponsored',
  'subscribe',
  'subscription',
  'subscriptions',
  'toolbar',
  'widget',
  'widgets',
  'paywall',
])

/** Tokens that mark chrome only when what they hold is short. */
const NOISE_WHEN_SHORT = new Set([
  'caption',
  'meta',
  'metadata',
  'tools',
  'modal',
  'popup',
  'overlay',
  'register',
  'gate',
  'gated',
  'unlock',
  'upgrade',
  'login',
  'recommended',
])

/** Multi-word class and id names that mark chrome. */
const NOISE_PHRASE =
  /most-?(read|popular|shared|viewed)|read-?(more|next)|next-?(story|article|post)|also-?(read|in)|skip-?(to|link)|premium-?(cta|content|banner)|sign-?up|log-?in|sign-?in|article-?(footer|header)|story-?(footer|utilities)|infinite-?post/i

/** Class and id names that mark the article itself. */
const ARTICLE_HINT =
  /(^|[-_\s])(article|body|content|entry|hentry|main|page|post|story|text|blog|copy)([-_\s]|$)|post-body|article-body|story-body|entry-content|article-text/i

/** Elements that break the inline flow; markdown separates them by a blank line. */
const BLOCKS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'center',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'search',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
])

/** Paywall vendors' scripts, and the words pages use for their own walls. */
const WALL =
  /tinypass|piano\.io|piano-min|piano\.min|mypiano|poool|zephr|laterpay|amp-access|amp-subscriptions|subscribe\.google\.com|paywall|regwall|article-limit|artmeter/i

/** What a truncated article ends with: an invitation to pay. */
const PROMPT =
  /continue reading|continue to read|to (continue|keep) reading|already a (subscriber|member)|log ?in to (continue|read|keep|view|access)|sign in to (continue|read|keep|view|access)|subscribe (to|and|in order to) (continue|read|keep|unlock|view|access|get|enjoy|save)|subscription required|subscriptions? (are|is) required|unlock (this|the|full|unlimited|all) |for subscribers only|members only|(create|register for) (a |your )?(free )?account to (continue|read|access)|register to (continue|read|access)|support our journalism|become a (subscriber|member)|start your (free )?trial|(get|gain|enjoy|unlock) (full |unlimited |unrestricted |total )?access|read (the )?(full|rest|complete|entire) (article|story|piece|interview)|limited number of free articles|free articles (remaining|left)|(article|story) limit|premium content|subscribers (can|may) (continue|read)|upgrade (your account|to (a |premium|continue))|in order to (continue|read|access)|subscription options|subscribe now|subscribe today|from (just )?[$€£]\s?\d|[$€£]\d+(\.\d+)? ?(per|\/|a) (month|week|year)|cancel (anytime|any time)|billed (annually|monthly|yearly)|per (month|year)\b.{0,30}\b(subscri|billed|cancel)/i

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A non-blank string, or null.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
const str = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

/**
 * @param {unknown} value
 * @returns {string[]} the names in a schema.org author, creator or publisher field
 */
const names = (value) => {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()]
  if (Array.isArray(value)) return value.flatMap(names)
  if (isObject(value)) return names(value['name'])
  return []
}

/**
 * @param {Node} node
 * @returns {string} the node's id and class names, as written
 */
const nameOf = (node) => [attr(node, 'id') ?? '', ...classes(node)].join(' ')

/**
 * @param {Node} node
 * @returns {string[]} the node's id and class names, split into words
 */
const nameTokens = (node) =>
  nameOf(node)
    .toLowerCase()
    .split(/[-_\s]+/)
    .filter((each) => each !== '')

/**
 * Whether an element is named like page chrome.
 *
 * @param {Node} node
 * @returns {boolean}
 */
const noiseNamed = (node) =>
  NOISE_PHRASE.test(nameOf(node)) || nameTokens(node).some((token) => NOISE.has(token))

/**
 * @param {Node} node
 * @returns {boolean} whether an element carries a chrome word that only matters for short content
 */
const shortNoiseNamed = (node) => nameTokens(node).some((token) => NOISE_WHEN_SHORT.has(token))

/**
 * Take a node out of its parent's children.
 *
 * @param {Node} node
 */
const detach = (node) => {
  const parent = node.parent
  if (parent === null) return
  const index = parent.children.indexOf(node)
  if (index !== -1) parent.children.splice(index, 1)
}

/**
 * @param {Node} node
 * @param {string} tag
 * @returns {boolean} whether an ancestor has the tag
 */
const within = (node, tag) => {
  for (let up = node.parent; up !== null; up = up.parent) if (up.tag === tag) return true
  return false
}

/**
 * The schema.org thing describing the page's article, from the first
 * `application/ld+json` script that declares one.
 *
 * @param {Node} root
 * @returns {Record<string, unknown> | null}
 */
const readJsonLd = (root) => {
  for (const node of descendants(root)) {
    if (node.tag !== 'script') continue
    if (!/^application\/ld\+json/i.test((attr(node, 'type') ?? '').trim())) continue
    let data
    try {
      data = JSON.parse(node.children[0]?.text ?? '')
    } catch {
      continue
    }
    const thing = pickArticleThing(data)
    if (thing !== null) return thing
  }
  return null
}

/**
 * @param {unknown} data
 * @returns {Record<string, unknown> | null}
 */
const pickArticleThing = (data) => {
  /** @type {Record<string, unknown>[]} */
  const things = []
  /** @param {unknown} value */
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const each of value) walk(each)
      return
    }
    if (!isObject(value)) return
    things.push(value)
    if (Array.isArray(value['@graph'])) for (const each of value['@graph']) walk(each)
  }
  walk(data)
  return (
    things.find((thing) => {
      const type = thing['@type']
      const types = Array.isArray(type) ? type : type === undefined ? [] : [type]
      return types.some((each) => typeof each === 'string' && ARTICLE_TYPES.has(each))
    }) ?? null
  )
}

/**
 * The page's `<meta>` tags by their property, name or itemprop.
 *
 * @param {Node | null} head
 * @returns {Map<string, string>}
 */
const readMeta = (head) => {
  /** @type {Map<string, string>} */
  const meta = new Map()
  for (const node of head ? descendants(head) : []) {
    if (node.tag !== 'meta') continue
    const key = attr(node, 'property') ?? attr(node, 'name') ?? attr(node, 'itemprop')
    const content = attr(node, 'content')
    if (key !== undefined && content !== undefined && !meta.has(key.toLowerCase())) {
      meta.set(key.toLowerCase(), content)
    }
  }
  return meta
}

/**
 * A date as the page wrote it, in ISO 8601 when its format is known.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
const normalizeDate = (value) => {
  const text = str(value)
  if (text === null) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const time = Date.parse(text)
  return Number.isNaN(time) ? text : new Date(time).toISOString()
}

/**
 * @param {string} url
 * @returns {string | null} the host, without its `www.`
 */
const siteOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

/**
 * @param {string} base
 * @param {string} href
 * @returns {string | null} the absolute address, or null when `href` is not one
 */
const resolve = (base, href) => {
  const trimmed = href.trim()
  if (trimmed === '' || /^(javascript:|data:|mailto:|#)/i.test(trimmed)) return null
  try {
    return new URL(trimmed, base).href
  } catch {
    return null
  }
}

/**
 * @typedef {{ chars: number, linkChars: number }} Weight
 */

/**
 * Measure every element under `node`: the visible characters it holds and
 * how many of them are inside links.
 *
 * @param {Node} node
 * @param {boolean} inLink
 * @param {Map<Node, Weight>} weights
 * @returns {Weight}
 */
const measure = (node, inLink, weights) => {
  if (isInvisible(node.tag)) return { chars: 0, linkChars: 0 }
  if (node.tag === '#text') {
    const chars = (node.text ?? '').replace(/\s+/g, '').length
    return { chars, linkChars: inLink ? chars : 0 }
  }
  const weight = { chars: 0, linkChars: 0 }
  weights.set(node, weight)
  for (const child of node.children) {
    const each = measure(child, inLink || node.tag === 'a', weights)
    weight.chars += each.chars
    weight.linkChars += each.linkChars
  }
  return weight
}

/**
 * @param {Node} node
 * @param {Map<Node, Weight>} weights
 * @returns {number} the share of the node's characters that sit inside links
 */
const linkDensity = (node, weights) => {
  const weight = weights.get(node)
  return weight === undefined || weight.chars === 0 ? 1 : weight.linkChars / weight.chars
}

/**
 * Drop the elements that are never article text.
 *
 * @param {Node} body
 */
const prune = (body) => {
  /** @type {Set<Node>} */
  const gone = new Set()
  const cut = (/** @type {Node} */ node) => {
    for (let up = node.parent; up !== null; up = up.parent) if (gone.has(up)) return true
    return false
  }
  for (const node of descendants(body)) {
    if (node === body || cut(node)) continue
    const role = attr(node, 'role') ?? ''
    const chrome =
      PRUNED.has(node.tag) ||
      PRUNED_ROLES.has(role) ||
      ((node.tag === 'header' || node.tag === 'footer') && !within(node, 'article')) ||
      attr(node, 'aria-hidden') === 'true' ||
      /^(sr-only|visually-hidden|screen-reader)/.test(nameOf(node))
    if (chrome) {
      detach(node)
      gone.add(node)
    }
  }
}

/**
 * The element a paragraph's score belongs to: its parent, unless the parent
 * is a wrapper holding nothing but the paragraph's own line of wrappers —
 * a design system renders each paragraph as a component of its own — in
 * which case the nearest ancestor that holds more than one element. The
 * body itself never takes a score.
 *
 * @param {Node} node a paragraph
 * @returns {Node | null}
 */
const holderOf = (node) => {
  let up = node.parent
  while (
    up !== null &&
    up.tag !== 'body' &&
    up.parent !== null &&
    up.parent.tag !== 'body' &&
    up.children.filter((each) => each.tag !== '#text').length === 1
  ) {
    up = up.parent
  }
  return up
}

/**
 * The page's article: a score for each element that holds paragraphs, the
 * best one, and the siblings that hold the rest of the text (Readability's
 * approach, lightened).
 *
 * @param {Node} body
 * @param {Map<Node, Weight>} weights
 * @returns {Node[]} the elements holding the article, in document order
 */
const select = (body, weights) => {
  /** @type {Map<Node, number>} */
  const score = new Map()
  const add = (/** @type {Node | null} */ node, /** @type {number} */ points) => {
    if (node === null || node === body) return
    score.set(node, (score.get(node) ?? 0) + points)
  }
  for (const node of descendants(body)) {
    if (!paragraph(node)) continue
    const text = textContent(node).replace(/\s+/g, ' ')
    if (text.length < 25) continue
    const points = 1 + (text.match(/[,，、]/g) ?? []).length + Math.min(text.length / 100, 3)
    const holder = holderOf(node)
    add(holder, points)
    add(holder?.parent ?? null, points / 2)
  }
  let top = null
  let topScore = 0
  for (const [node, points] of score) {
    const total = points + (noiseNamed(node) ? -25 : 0) + (ARTICLE_HINT.test(nameOf(node)) ? 25 : 0)
    score.set(node, total)
    if (top === null || total > topScore) {
      top = node
      topScore = total
    }
  }
  if (top === null || top.parent === null) return fallback(body, weights)
  /** @type {Node[]} */
  const roots = []
  for (const sibling of top.parent.children) {
    if (sibling === top) {
      roots.push(sibling)
      continue
    }
    const weight = weights.get(sibling)
    if (weight === undefined || weight.chars === 0) continue
    if (noiseNamed(sibling) || shortNoiseNamed(sibling) || PRUNED.has(sibling.tag)) continue
    const dense = linkDensity(sibling, weights)
    if (sibling.tag === 'p' && weight.chars > 20 && dense < 0.25) roots.push(sibling)
    else if ((score.get(sibling) ?? 0) >= Math.max(10, topScore * 0.2) && dense < 0.5) {
      roots.push(sibling)
    }
  }
  return roots
}

/**
 * A page with no scored paragraphs: the element named like the article, or
 * the page body itself.
 *
 * @param {Node} body
 * @param {Map<Node, Weight>} weights
 * @returns {Node[]}
 */
const fallback = (body, weights) => {
  const whole = weights.get(body)?.chars ?? 0
  if (whole === 0) return []
  let best = body
  let bestChars = whole * 0.4
  for (const node of descendants(body)) {
    const named =
      node.tag === 'article' ||
      attr(node, 'role') === 'main' ||
      ARTICLE_HINT.test(nameOf(node)) ||
      (node.tag === 'main' && nameOf(node) === '')
    if (!named) continue
    const chars = weights.get(node)?.chars ?? 0
    if (chars >= bestChars) {
      best = node
      bestChars = chars
    }
  }
  return [best]
}

/**
 * Take the chrome out of the selected article.
 *
 * @param {Node[]} roots
 * @param {Map<Node, Weight>} weights
 */
const clean = (roots, weights) => {
  const keep = new Set(roots)
  for (const root of roots) {
    for (const node of descendants(root)) {
      if (keep.has(node) || node.parent === null) continue
      if (noiseNamed(node)) detach(node)
      else if (shortNoiseNamed(node) && (weights.get(node)?.chars ?? 0) < 500) detach(node)
    }
  }
}

/**
 * The text of an element with its whitespace collapsed to single spaces.
 *
 * @param {Node} node
 * @returns {string}
 */
const line = (node) => textContent(node).replace(/\s+/g, ' ').trim()

/**
 * Wrap text in an inline mark, leaving its edge spaces outside.
 *
 * @param {string} inner
 * @param {string} mark
 * @returns {string}
 */
const wrap = (inner, mark) => {
  const core = inner.trim()
  if (core === '') return ''
  return `${inner.slice(0, inner.length - inner.trimStart().length)}${mark}${core}${mark}${inner.slice(inner.trimEnd().length)}`
}

/**
 * Render an element as markdown; blocks come out separated by blank lines,
 * and a newline inside a code block is held as `\x01` until the blocks are
 * told apart.
 *
 * @param {Node} node
 * @param {string} base the page's address, for relative links
 * @returns {string}
 */
const render = (node, base) => {
  const tag = node.tag
  if (isInvisible(tag)) return ''
  if (tag === '#text') return (node.text ?? '').replace(/[ \t\r\n\f]+/g, ' ')
  if (tag === 'br') return '\n'
  if (tag === 'hr') return '\n\n---\n\n'
  if (tag === 'img') {
    const src = attr(node, 'src') ?? ''
    if (src === '' || src.startsWith('data:')) return ''
    return `![${(attr(node, 'alt') ?? '').trim()}](${resolve(base, src) ?? src})`
  }
  if (tag === 'a') return link(node, base)
  if (tag === 'strong' || tag === 'b') return wrap(renderChildren(node, base), '**')
  if (tag === 'em' || tag === 'i' || tag === 'cite' || tag === 'var' || tag === 'dfn') {
    return wrap(renderChildren(node, base), '*')
  }
  if (tag === 'del' || tag === 's' || tag === 'strike')
    return wrap(renderChildren(node, base), '~~')
  if (tag === 'q') return wrap(renderChildren(node, base), '"')
  if (tag === 'code' && node.parent?.tag !== 'pre') return wrap(renderChildren(node, base), '`')
  if (tag === 'pre') {
    const code = textContent(node)
      .replace(/^\n+|\n+$/g, '')
      .replace(/\n/g, '\x01')
    return code === '' ? '' : `\n\n\`\`\`\n${code}\n\`\`\`\n\n`
  }
  if (/^h[1-6]$/.test(tag)) {
    const text = renderChildren(node, base)
      .replace(/[\n*`]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return text === '' ? '' : `\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n`
  }
  if (tag === 'blockquote') {
    const inner = blocks(renderChildren(node, base))
      .map((each) => each.replace(/^/gm, '> '))
      .join('\n>\n')
    return inner === '' ? '' : `\n\n${inner}\n\n`
  }
  if (tag === 'ul' || tag === 'ol') {
    const items = listItems(node, base, 1)
    return items === '' ? '' : `\n\n${items}\n\n`
  }
  if (tag === 'table') return table(node)
  if (tag === 'dl') {
    const lines = node.children
      .filter((each) => each.tag === 'dt' || each.tag === 'dd')
      .map((each) => (each.tag === 'dt' ? wrap(line(each), '**') : line(each)))
      .filter((each) => each !== '')
    return lines.length === 0 ? '' : `\n\n${lines.join('\n')}\n\n`
  }
  if (tag === 'figcaption') {
    const text = wrap(renderChildren(node, base).replace(/\s+/g, ' '), '*')
    return text === '' ? '' : `\n\n${text}\n\n`
  }
  const inner = renderChildren(node, base)
  return BLOCKS.has(tag) ? `\n\n${inner}\n\n` : inner
}

/**
 * A link as markdown; a link whose text is its own address stays bare.
 *
 * @param {Node} node
 * @param {string} base
 * @returns {string}
 */
const link = (node, base) => {
  const inner = renderChildren(node, base)
  const core = inner.trim()
  if (core === '') return ''
  const href = attr(node, 'href')
  const url = href === undefined ? null : resolve(base, href)
  if (url === null) return inner
  const lead = inner.slice(0, inner.length - inner.trimStart().length)
  const tail = inner.slice(inner.trimEnd().length)
  return core === href?.trim() || core === url
    ? `${lead}${url}${tail}`
    : `${lead}[${core}](${url})${tail}`
}

/**
 * A table as a GFM table; every row gets as many cells as the widest one.
 *
 * @param {Node} node
 * @returns {string}
 */
const table = (node) => {
  const rows = descendants(node)
    .filter((each) => each.tag === 'tr')
    .map((row) => row.children.filter((each) => each.tag === 'td' || each.tag === 'th'))
    .filter((cells) => cells.length > 0)
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((cells) => cells.length))
  const cell = (/** @type {Node | undefined} */ each) =>
    each === undefined ? ' ' : line(each).replace(/\|/g, '\\|') || ' '
  const row = (/** @type {(Node | undefined)[]} */ cells) =>
    `| ${Array.from({ length: width }, (_, i) => cell(cells[i])).join(' | ')} |`
  const rule = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`
  return `\n\n${row(rows[0] ?? [])}\n${rule}\n${rows.slice(1).map(row).join('\n')}\n\n`
}

/**
 * @param {Node} node
 * @param {string} base
 * @returns {string}
 */
const renderChildren = (node, base) => node.children.map((each) => render(each, base)).join('')

/**
 * A list's items as markdown, nested lists indented.
 *
 * @param {Node} list
 * @param {string} base
 * @param {number} depth
 * @returns {string}
 */
const listItems = (list, base, depth) => {
  const indent = '  '.repeat(depth - 1)
  let count = 0
  /** @type {string[]} */
  const out = []
  for (const item of list.children) {
    if (item.tag !== 'li') continue
    count += 1
    const own = item.children
      .filter((each) => each.tag !== 'ul' && each.tag !== 'ol')
      .map((each) => render(each, base))
      .join('')
      .replace(/\s*\n\s*/g, ' ')
      .trim()
    if (own !== '') out.push(`${indent}${list.tag === 'ol' ? `${count}. ` : '- '}${own}`)
    for (const each of item.children) {
      if (each.tag === 'ul' || each.tag === 'ol') {
        const nested = listItems(each, base, depth + 1)
        if (nested !== '') out.push(nested)
      }
    }
  }
  return out.join('\n')
}

/**
 * Split rendered markdown into its blocks: blank lines separate them.
 *
 * @param {string} markdown
 * @returns {string[]}
 */
const blocks = (markdown) =>
  markdown
    .split(/\n{2,}/)
    .map((each) =>
      each
        .replace(/\*{4,}/g, '**')
        .replace(/\*{3}/g, '**')
        .trim(),
    )
    .filter((each) => each !== '')

/**
 * A line a page scatters through its article that says nothing: an ad
 * marker, a share prompt, the heading over the related links. Matched whole.
 */
const CHROME_LINE =
  /^(?:advertisement|ad(?:vert)?\.?|(?:story|article|post) continues after (?:the )?(?:advertisement|ad)|skip (?:to (?:main |article )?content|advertisement|ad|nav)|sponsored(?: (?:content|story|post|links?|by .{0,30}))?|related(?: (?:content|articles?|stories|coverage|posts?))?|most (?:read|viewed|popular|shared)(?: .{0,30})?|more (?:from|on|stories|news|coverage|by)(?: .{0,40})?|read (?:more|next)(?: .{0,40})?|see also|recommended(?: (?:for you|reading|stories))?|you may (?:also )?like(?: .{0,30})?|share (?:this|the|article|story|page|via|now|it)?(?: .{0,40})?|follow (?:us|me|the|on)(?: .{0,40})?|comments?(?: \(\d+\)| \d+| are closed)?|view comments|leave a comment|add (?:a )?comment|send (?:us )?(?:a )?(?:tip|letter|message)(?: .{0,40})?|we (?:want|'d like|need|invite you) to hear from you(?: .{0,30})?|was this (?:article|story|page) helpful\??|thanks for reading(?: .{0,30})?|reprints?|all rights reserved\.?|© .{0,60}|photo(?:graph)?(?: by)? .{0,60}|credit: .{0,60}|illustration .{0,60}|get (?:the|our) .{0,40}(?:newsletter|briefing)(?: .{0,40})?|sign up (?:for|to|here).{0,50}|subscribe (?:to|for|here|now|today).{0,50}|support (?:our|the) (?:journalism|newsroom)|listen (?:to|here).{0,40}|listen.{0,20}|play (?:the|this) .{0,30})$/i

/**
 * @param {string} block
 * @returns {boolean} whether the block is one of those lines
 */
/**
 * @param {string} block
 * @returns {boolean} whether the block is one of those lines; a subscription
 *   prompt stays, as the sign that the text is cut short
 */
const chromeLine = (block) =>
  !PROMPT.test(block) && block.length <= 120 && CHROME_LINE.test(block.replace(/^#+\s*/, '').trim())

/**
 * Whether a block is a heading repeating the title.
 *
 * @param {string} block
 * @param {string | null} title
 * @returns {boolean}
 */
const repeatsTitle = (block, title) => {
  if (title === null || !/^#{1,6} /.test(block)) return false
  const plain = (/** @type {string} */ text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '')
  return plain(block.replace(/^#+ /, '')) === plain(title)
}

/**
 * The element the article lives under: the body, or archive.today's
 * `#CONTENT` block.
 *
 * @param {Node} root
 * @param {string} url
 * @returns {Node}
 */
const articleRoot = (root, url) => {
  const body = descendants(root).find((node) => node.tag === 'body') ?? root
  if (!ARCHIVE_HOST.test(siteOf(url) ?? '')) return body
  return descendants(body).find((node) => attr(node, 'id') === 'CONTENT') ?? body
}

/**
 * The page's own claim about access, from `isAccessibleForFree` on the
 * article or on a part of it.
 *
 * @param {Record<string, unknown> | null} ld
 * @returns {boolean | null}
 */
const freeClaim = (ld) => {
  const claim = (/** @type {unknown} */ value) =>
    value === true || value === 'true' ? true : value === false || value === 'false' ? false : null
  if (ld === null) return null
  const own = claim(ld['isAccessibleForFree'])
  if (own !== null) return own
  const parts = ld['hasPart']
  if (!Array.isArray(parts)) return null
  for (const part of parts) {
    if (isObject(part)) {
      const each = claim(part['isAccessibleForFree'])
      if (each !== null) return each
    }
  }
  return null
}

/**
 * @param {Node} body
 * @returns {string | null} the first heading's text
 */
const firstHeading = (body) => {
  const heading = descendants(body).find((node) => /^h[1-6]$/.test(node.tag))
  return heading === undefined ? null : line(heading) || null
}

/**
 * @param {Node} body
 * @returns {string | null} the text of the first `rel="author"` link
 */
const authorLink = (body) => {
  const found = descendants(body).find((node) => /\bauthor\b/.test(attr(node, 'rel') ?? ''))
  return found === undefined ? null : line(found) || null
}

/**
 * Read a page.
 *
 * @param {string} html
 * @param {string} url the page's final address
 * @param {{ maxChars?: number, base?: string }} [options] `base` is the address relative links resolve against: the page's own for an archive's copy of it
 * @returns {Article}
 */
export const extractArticle = (html, url, { maxChars = MAX_CHARS, base = url } = {}) => {
  const root = parseHtml(html)
  const nodes = descendants(root)
  const head = nodes.find((node) => node.tag === 'head') ?? null
  const meta = readMeta(head)
  const ld = readJsonLd(root)
  const titleTag = head
    ? rawText(descendants(head).find((node) => node.tag === 'title') ?? noNode())
        .replace(/\s+/g, ' ')
        .trim()
    : ''
  const body = articleRoot(root, url)
  prune(body)
  /** @type {Map<Node, Weight>} */
  const weights = new Map()
  measure(body, false, weights)
  const roots = select(body, weights)
  clean(roots, weights)
  const fromMarkup = blocks(roots.map((each) => render(each, base)).join(''))
  const structured = str(ld?.['articleBody']) ?? ''
  const plain = (/** @type {string[]} */ parts) => parts.join('\n\n').replace(/\s+/g, '').length
  const useStructured =
    plain(blocks(structured)) > plain(fromMarkup) + 200 &&
    plain(fromMarkup) < plain(blocks(structured)) * 0.6
  const all = useStructured ? blocks(structured) : fromMarkup
  const title =
    str(ld?.['headline']) ??
    str(meta.get('og:title')) ??
    str(meta.get('twitter:title')) ??
    (titleTag === '' ? null : titleTag) ??
    firstHeading(body)
  const article = all
    .filter((each, index) => !(index === 0 && repeatsTitle(each, title)))
    .filter((each) => !chromeLine(each))
  /** @type {string[]} */
  const kept = []
  let size = 0
  let truncated = false
  for (const block of article) {
    if (kept.length > 0 && size + block.length > maxChars) {
      truncated = true
      break
    }
    kept.push(block)
    size += block.length + 2
  }
  return {
    title,
    site: names(ld?.['publisher'])[0] ?? str(meta.get('og:site_name')) ?? siteOf(url),
    byline:
      [...names(ld?.['author']), ...names(ld?.['creator'])].join(', ') ||
      str(meta.get('author')) ||
      authorLink(body),
    published: normalizeDate(
      ld?.['datePublished'] ??
        meta.get('article:published_time') ??
        meta.get('date') ??
        meta.get('dc.date') ??
        meta.get('pubdate'),
    ),
    description:
      str(ld?.['description']) ?? str(meta.get('og:description')) ?? str(meta.get('description')),
    lang: str(attr(nodes.find((node) => node.tag === 'html') ?? noNode(), 'lang')),
    free: freeClaim(ld),
    body: kept.join('\n\n').replace(/\x01/g, '\n'),
    chars: plain(article),
    truncated,
  }
}

/** @returns {Node} a node that is nothing */
const noNode = () => ({ tag: '#text', attrs: {}, children: [], parent: null, text: '' })

/**
 * Whether the page's machinery includes a paywall: a vendor's script, or the
 * word in what the page calls its own elements. The article's prose does not
 * count — an article about paywalls is not behind one.
 *
 * @param {string} html
 * @returns {boolean}
 */
export const paywallScriptIn = (html) =>
  WALL.test(
    html.replace(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)|>[^<]*</gi, (_, script) => script ?? '><'),
  )

/**
 * Whether the end of a text asks the reader to pay: a truncated article
 * says so in its last lines.
 *
 * @param {string} text
 * @returns {boolean}
 */
export const subscriptionPrompt = (text) => PROMPT.test(text.slice(-600))
