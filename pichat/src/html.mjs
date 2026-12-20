/**
 * A tolerant HTML parser: enough of a document tree to read a page's text.
 * It follows the HTML rules that decide where text belongs — a paragraph
 * ends when the next block opens, a list item when the next one opens — and
 * forgives everything else, the way browsers do: an end tag with no open
 * element is ignored, a truncated document closes what it left open.
 *
 * @typedef {Object} Node
 * @property {string} tag lower-case tag name; `#text` for text, `#document` for the root
 * @property {Record<string, string>} attrs attribute names lower-cased, values entity-decoded
 * @property {Node[]} children
 * @property {Node | null} parent
 * @property {string} [text] the node's text, on a `#text` node
 */

/** Elements that never have children. */
const VOID = new Set([
  'area',
  'base',
  'basefont',
  'bgsound',
  'br',
  'col',
  'embed',
  'frame',
  'hr',
  'img',
  'input',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** Elements whose content is text for a machine, not markup: kept whole as one text child. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript', 'iframe'])

/** Elements whose markup is dropped whole when their end tag exists. */
const DROPPED = new Set(['svg', 'math'])

/** Elements the reader never sees as text. */
const INVISIBLE = new Set([...RAW, 'template', 'head', ...DROPPED])

/** Start tags that end an open paragraph. */
const CLOSES_P = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'center',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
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
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
])

/** A paragraph ends at the nearest of these on the open-element stack. */
const P_SCOPE = new Set([
  'applet',
  'body',
  'caption',
  'html',
  'marquee',
  'object',
  'select',
  'table',
  'td',
  'template',
  'th',
])

/**
 * For a start tag, the elements it implicitly closes, and where that closure
 * stops: `li` closes an open `li` until a list is reached.
 *
 * @type {Record<string, { closes: string[], until: string[] }>}
 */
const IMPLIED_END = {
  li: { closes: ['li'], until: ['ul', 'ol', 'menu'] },
  dt: { closes: ['dt', 'dd'], until: ['dl'] },
  dd: { closes: ['dt', 'dd'], until: ['dl'] },
  tr: { closes: ['tr', 'td', 'th'], until: ['table', 'tbody', 'thead', 'tfoot'] },
  td: { closes: ['td', 'th'], until: ['tr', 'table'] },
  th: { closes: ['td', 'th'], until: ['tr', 'table'] },
  thead: { closes: ['tr', 'td', 'th'], until: ['table'] },
  tbody: { closes: ['tr', 'td', 'th', 'thead', 'tbody'], until: ['table'] },
  tfoot: { closes: ['tr', 'td', 'th', 'thead', 'tbody'], until: ['table'] },
  option: { closes: ['option'], until: ['select'] },
  optgroup: { closes: ['option', 'optgroup'], until: ['select'] },
}

/** A heading start tag closes a heading that is the innermost open element. */
const HEADING = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/** The HTML 4 named entities and the HTML 5 ones pages lean on. */
const NAMED = {
  AElig: '\u00c6',
  Aacute: '\u00c1',
  Acirc: '\u00c2',
  Agrave: '\u00c0',
  Alpha: '\u0391',
  Aring: '\u00c5',
  Atilde: '\u00c3',
  Auml: '\u00c4',
  Beta: '\u0392',
  Ccedil: '\u00c7',
  Chi: '\u03a7',
  Dagger: '\u2021',
  Delta: '\u0394',
  ETH: '\u00d0',
  Eacute: '\u00c9',
  Ecirc: '\u00ca',
  Egrave: '\u00c8',
  Epsilon: '\u0395',
  Eta: '\u0397',
  Euml: '\u00cb',
  Gamma: '\u0393',
  Iacute: '\u00cd',
  Icirc: '\u00ce',
  Igrave: '\u00cc',
  Iota: '\u0399',
  Iuml: '\u00cf',
  Kappa: '\u039a',
  Lambda: '\u039b',
  Mu: '\u039c',
  Ntilde: '\u00d1',
  Nu: '\u039d',
  OElig: '\u0152',
  Oacute: '\u00d3',
  Ocirc: '\u00d4',
  Ograve: '\u00d2',
  Omega: '\u03a9',
  Omicron: '\u039f',
  Oslash: '\u00d8',
  Otilde: '\u00d5',
  Ouml: '\u00d6',
  Phi: '\u03a6',
  Pi: '\u03a0',
  Prime: '\u2033',
  Psi: '\u03a8',
  Rho: '\u03a1',
  Scaron: '\u0160',
  Sigma: '\u03a3',
  THORN: '\u00de',
  Tau: '\u03a4',
  Theta: '\u0398',
  Uacute: '\u00da',
  Ucirc: '\u00db',
  Ugrave: '\u00d9',
  Upsilon: '\u03a5',
  Uuml: '\u00dc',
  Xi: '\u039e',
  Yacute: '\u00dd',
  Yuml: '\u0178',
  Zeta: '\u0396',
  aacute: '\u00e1',
  acirc: '\u00e2',
  acute: '\u00b4',
  aelig: '\u00e6',
  agrave: '\u00e0',
  alefsym: '\u2135',
  alpha: '\u03b1',
  amp: '&',
  and: '\u2227',
  ang: '\u2220',
  apos: "'",
  aring: '\u00e5',
  asymp: '\u2248',
  atilde: '\u00e3',
  auml: '\u00e4',
  bdquo: '\u201e',
  beta: '\u03b2',
  brvbar: '\u00a6',
  bull: '\u2022',
  cap: '\u2229',
  ccedil: '\u00e7',
  cedil: '\u00b8',
  cent: '\u00a2',
  chi: '\u03c7',
  circ: '\u02c6',
  clubs: '\u2663',
  cong: '\u2245',
  copy: '\u00a9',
  crarr: '\u21b5',
  cup: '\u222a',
  curren: '\u00a4',
  dArr: '\u21d3',
  dagger: '\u2020',
  darr: '\u2193',
  deg: '\u00b0',
  delta: '\u03b4',
  diams: '\u2666',
  divide: '\u00f7',
  eacute: '\u00e9',
  ecirc: '\u00ea',
  egrave: '\u00e8',
  empty: '\u2205',
  emsp: '\u2003',
  ensp: '\u2002',
  epsilon: '\u03b5',
  equiv: '\u2261',
  eta: '\u03b7',
  eth: '\u00f0',
  euml: '\u00eb',
  euro: '\u20ac',
  exist: '\u2203',
  fnof: '\u0192',
  forall: '\u2200',
  frac12: '\u00bd',
  frac14: '\u00bc',
  frac34: '\u00be',
  frasl: '\u2044',
  gamma: '\u03b3',
  ge: '\u2265',
  gt: '>',
  hArr: '\u21d4',
  harr: '\u2194',
  hearts: '\u2665',
  hellip: '\u2026',
  iacute: '\u00ed',
  icirc: '\u00ee',
  iexcl: '\u00a1',
  igrave: '\u00ec',
  image: '\u2111',
  infin: '\u221e',
  int: '\u222b',
  iota: '\u03b9',
  iquest: '\u00bf',
  isin: '\u2208',
  iuml: '\u00ef',
  kappa: '\u03ba',
  lArr: '\u21d0',
  lambda: '\u03bb',
  lang: '\u2329',
  laquo: '\u00ab',
  larr: '\u2190',
  lceil: '\u2308',
  ldquo: '\u201c',
  le: '\u2264',
  lfloor: '\u230a',
  lowast: '\u2217',
  loz: '\u25ca',
  lrm: '\u200e',
  lsaquo: '\u2039',
  lsquo: '\u2018',
  lt: '<',
  macr: '\u00af',
  mdash: '\u2014',
  micro: '\u00b5',
  middot: '\u00b7',
  minus: '\u2212',
  mu: '\u03bc',
  nabla: '\u2207',
  nbsp: '\u00a0',
  ndash: '\u2013',
  ne: '\u2260',
  ni: '\u220b',
  not: '\u00ac',
  notin: '\u2209',
  nsub: '\u2284',
  ntilde: '\u00f1',
  nu: '\u03bd',
  oacute: '\u00f3',
  ocirc: '\u00f4',
  oelig: '\u0153',
  ograve: '\u00f2',
  oline: '\u203e',
  omega: '\u03c9',
  omicron: '\u03bf',
  oplus: '\u2295',
  or: '\u2228',
  ordf: '\u00aa',
  ordm: '\u00ba',
  oslash: '\u00f8',
  otilde: '\u00f5',
  otimes: '\u2297',
  ouml: '\u00f6',
  para: '\u00b6',
  part: '\u2202',
  permil: '\u2030',
  perp: '\u22a5',
  phi: '\u03c6',
  pi: '\u03c0',
  piv: '\u03d6',
  plusmn: '\u00b1',
  pound: '\u00a3',
  prime: '\u2032',
  prod: '\u220f',
  prop: '\u221d',
  psi: '\u03c8',
  quot: '"',
  rArr: '\u21d2',
  radic: '\u221a',
  rang: '\u232a',
  raquo: '\u00bb',
  rarr: '\u2192',
  rceil: '\u2309',
  rdquo: '\u201d',
  real: '\u211c',
  reg: '\u00ae',
  rfloor: '\u230b',
  rho: '\u03c1',
  rlm: '\u200f',
  rsaquo: '\u203a',
  rsquo: '\u2019',
  sbquo: '\u201a',
  scaron: '\u0161',
  sdot: '\u22c5',
  sect: '\u00a7',
  shy: '\u00ad',
  sigma: '\u03c3',
  sigmaf: '\u03c2',
  sim: '\u223c',
  spades: '\u2660',
  sub: '\u2282',
  sube: '\u2286',
  sum: '\u2211',
  sup: '\u2283',
  sup1: '\u00b9',
  sup2: '\u00b2',
  sup3: '\u00b3',
  supe: '\u2287',
  szlig: '\u00df',
  tau: '\u03c4',
  there4: '\u2234',
  theta: '\u03b8',
  thetasym: '\u03d1',
  thinsp: '\u2009',
  thorn: '\u00fe',
  tilde: '\u02dc',
  times: '\u00d7',
  trade: '\u2122',
  uArr: '\u21d1',
  uacute: '\u00fa',
  uarr: '\u2191',
  ucirc: '\u00fb',
  ugrave: '\u00f9',
  uml: '\u00a8',
  upsih: '\u03d2',
  upsilon: '\u03c5',
  uuml: '\u00fc',
  weierp: '\u2118',
  xi: '\u03be',
  yacute: '\u00fd',
  yen: '\u00a5',
  yuml: '\u00ff',
  zeta: '\u03b6',
  zwj: '\u200d',
  zwnj: '\u200c',
}

/** Named entities browsers decode even without their semicolon. */
const LEGACY = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg'])

/** Numeric references 128–159 name Windows-1252 characters, not controls. */
const WINDOWS_1252 = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039,
  0x0152, 0x8d, 0x017d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc,
  0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
]

const ENTITY = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*)(;?)/g

/**
 * Decode the character references a browser would.
 *
 * @param {string} text
 * @returns {string}
 */
export const decodeEntities = (text) =>
  text.includes('&')
    ? text.replace(ENTITY, (whole, /** @type {string} */ name, /** @type {string} */ semicolon) => {
        if (name[0] === '#') {
          const point =
            name[1] === 'x' || name[1] === 'X'
              ? parseInt(name.slice(2), 16)
              : parseInt(name.slice(1), 10)
          if (!Number.isFinite(point) || point > 0x10ffff) return '\ufffd'
          const mapped = point >= 0x80 && point <= 0x9f ? WINDOWS_1252[point - 0x80] : point
          try {
            return String.fromCodePoint(mapped ?? 0xfffd)
          } catch {
            return '\ufffd'
          }
        }
        const known = Object.hasOwn(NAMED, name)
          ? NAMED[/** @type {keyof typeof NAMED} */ (name)]
          : undefined
        if (known === undefined) return whole
        if (semicolon === '' && !LEGACY.has(name)) return whole
        return known
      })
    : text

const ATTRIBUTE = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

/**
 * @param {string} text the part of a start tag after the tag name
 * @returns {Record<string, string>}
 */
const parseAttributes = (text) => {
  /** @type {Record<string, string>} */
  const attrs = {}
  for (const match of text.matchAll(ATTRIBUTE)) {
    const name = match[1]
    if (name === undefined || Object.hasOwn(attrs, name)) continue
    attrs[name.toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attrs
}

/**
 * Find the end of a start tag that opens at `from`, after its name.
 *
 * @param {string} html
 * @param {number} from index just past the tag name
 * @returns {{ attrs: string, selfClosing: boolean, end: number }} `end` is just past `>`
 */
const readTag = (html, from) => {
  let quote = ''
  let i = from
  for (; i < html.length; i++) {
    const char = html[i]
    if (quote !== '') {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '>') break
  }
  const body = html.slice(from, i)
  return {
    attrs: body.endsWith('/') ? body.slice(0, -1) : body,
    selfClosing: body.endsWith('/'),
    end: i + 1,
  }
}

const START_TAG = /^<([a-zA-Z][^\s/>]*)/

/**
 * @param {string} tag
 * @param {Record<string, string>} attrs
 * @param {Node | null} parent
 * @returns {Node}
 */
const element = (tag, attrs, parent) => ({ tag, attrs, children: [], parent })

/**
 * @param {Node} parent
 * @param {string} text
 * @returns {Node}
 */
const textNode = (parent, text) => ({ tag: '#text', attrs: {}, children: [], parent, text })

/**
 * Parse a document.
 *
 * @param {string} html
 * @returns {Node} the `#document` node
 */
export const parseHtml = (html) => {
  const root = element('#document', {}, null)
  /** @type {Node[]} */
  const stack = [root]
  const top = () => stack[stack.length - 1] ?? root
  /**
   * @param {string} tag
   * @param {Record<string, string>} attrs
   * @returns {Node}
   */
  const open = (tag, attrs) => {
    const node = element(tag, attrs, top())
    top().children.push(node)
    return node
  }
  /**
   * @param {string} text
   */
  const addText = (text) => {
    if (text !== '') top().children.push(textNode(top(), decodeEntities(text)))
  }
  /**
   * Close the innermost matching element and everything opened after it.
   *
   * @param {string} tag
   */
  const close = (tag) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i]?.tag === tag) {
        stack.length = i
        return
      }
    }
  }
  /**
   * Close what a start tag implicitly closes.
   *
   * @param {string} tag
   */
  const closeImplied = (tag) => {
    const rule = IMPLIED_END[tag]
    if (rule !== undefined) {
      for (let i = stack.length - 1; i > 0; i--) {
        const opened = stack[i]?.tag ?? ''
        if (rule.until.includes(opened)) break
        if (rule.closes.includes(opened)) stack.length = i
      }
      return
    }
    if (HEADING.has(tag) && HEADING.has(top().tag)) {
      stack.pop()
      return
    }
    if (!CLOSES_P.has(tag)) return
    for (let i = stack.length - 1; i > 0; i--) {
      const open = stack[i]?.tag ?? ''
      if (P_SCOPE.has(open)) break
      if (open === 'p') {
        stack.length = i
        break
      }
    }
  }

  let i = 0
  const n = html.length
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      addText(html.slice(i))
      break
    }
    if (lt > i) addText(html.slice(i, lt))
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end === -1 ? n : end + 3
      continue
    }
    if (html.startsWith('</', lt)) {
      const tag = readTag(html, lt + 2)
      const name = (tag.attrs.split(/\s/, 1)[0] ?? '').toLowerCase()
      i = tag.end
      if (name !== 'br' && name !== '') close(name)
      continue
    }
    const next = html[lt + 1]
    if (next === '!' || next === '?') {
      const end = html.indexOf('>', lt)
      i = end === -1 ? n : end + 1
      continue
    }
    const match = START_TAG.exec(html.slice(lt, lt + 64))
    if (match === null || match[1] === undefined) {
      addText('<')
      i = lt + 1
      continue
    }
    const name = match[1].toLowerCase()
    const tag = readTag(html, lt + 1 + match[1].length)
    i = tag.end
    closeImplied(name)
    const node = open(name, parseAttributes(tag.attrs))
    if (tag.selfClosing || VOID.has(name)) continue
    if (name === 'plaintext') {
      addText(html.slice(i))
      break
    }
    if (RAW.has(name)) {
      const close = findEndTag(html, i, name)
      if (close === null) {
        node.children.push(textNode(node, html.slice(i)))
        i = n
      } else {
        node.children.push(textNode(node, html.slice(i, close.start)))
        i = close.end
      }
      continue
    }
    if (DROPPED.has(name)) {
      const close = findEndTag(html, i, name)
      top().children.pop()
      if (close !== null) i = close.end
      continue
    }
    stack.push(node)
  }
  return root
}

/**
 * Find an element's end tag.
 *
 * @param {string} html
 * @param {number} from
 * @param {string} name
 * @returns {{ start: number, end: number } | null} the end tag's own start, and just past its `>`
 */
const findEndTag = (html, from, name) => {
  const pattern = new RegExp(`</${name}(?=[\\s/>])`, 'gi')
  pattern.lastIndex = from
  const match = pattern.exec(html)
  if (match === null) return null
  const tag = readTag(html, match.index + 2 + name.length)
  return { start: match.index, end: tag.end }
}

/**
 * The text a reader sees under `node`: invisible subtrees left out,
 * nothing normalized.
 *
 * @param {Node} node
 * @returns {string}
 */
export const textContent = (node) => {
  if (node.tag === '#text') return node.text ?? ''
  if (INVISIBLE.has(node.tag)) return ''
  let out = ''
  for (const child of node.children) out += textContent(child)
  return out
}

/**
 * Whether an element's content is never shown to a reader: scripts, styles,
 * templates and the like.
 *
 * @param {string} tag
 * @returns {boolean}
 */
export const isInvisible = (tag) => INVISIBLE.has(tag)

/**
 * The text under `node` as the source spells it, invisible subtrees
 * included: what a `title` or `script` element holds.
 *
 * @param {Node} node
 * @returns {string}
 */
export const rawText = (node) => {
  if (node.tag === '#text') return node.text ?? ''
  let out = ''
  for (const child of node.children) out += rawText(child)
  return out
}

/**
 * Every node under `node`, in document order, `node` itself first.
 *
 * @param {Node} node
 * @returns {Node[]}
 */
export const descendants = (node) => {
  /** @type {Node[]} */
  const out = [node]
  for (const child of node.children) out.push(...descendants(child))
  return out
}

/**
 * An element's attribute, by its lower-case name.
 *
 * @param {Node} node
 * @param {string} name
 * @returns {string | undefined}
 */
export const attr = (node, name) => node.attrs[name]

/**
 * The element's class names.
 *
 * @param {Node} node
 * @returns {string[]}
 */
export const classes = (node) =>
  (node.attrs['class'] ?? '').split(/\s+/).filter((each) => each !== '')

/**
 * @param {Node} node
 * @returns {node is import('./html.mjs').Node & { text: string }}
 */
export const isText = (node) => node.tag === '#text'
