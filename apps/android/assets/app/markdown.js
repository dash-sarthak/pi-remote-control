/**
 * Minimal markdown parser producing a plain AST the DOM layer renders
 * safely. No HTML is ever produced, so untrusted model output cannot
 * inject markup.
 *
 * @typedef {Object} Block
 * @property {'paragraph' | 'heading' | 'list' | 'code' | 'table'} type
 * @property {string} [text]
 * @property {string} [lang] fence language tag, '' when untagged
 * @property {number} [level]
 * @property {boolean} [ordered]
 * @property {string[]} [items]
 * @property {('left' | 'center' | 'right')[]} [align] table alignment per column
 * @property {string[][]} [rows] table cells per row; rows[0] is the header
 * @typedef {Object} Inline
 * @property {'text' | 'bold' | 'italic' | 'code' | 'link'} type
 * @property {string} text
 * @property {string} [url]
 */

/**
 * Split one table line into cells, dropping optional outer pipes.
 *
 * @param {string} line
 * @returns {string[]}
 */
const splitCells = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());

/**
 * Parse a table delimiter row (e.g. `| --- | :---: | ---: |`) into one
 * alignment per column, or null when the line is not a delimiter row.
 *
 * @param {string} line
 * @returns {('left' | 'center' | 'right')[] | null}
 */
const delimiterRow = (line) => {
  if (!line.includes('|')) return null;
  /** @type {('left' | 'center' | 'right')[]} */
  const align = [];
  for (const cell of splitCells(line)) {
    if (/^:?-+:?$/.test(cell) !== true) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    align.push(left && right ? 'center' : right ? 'right' : 'left');
  }
  return align;
};

/**
 * Parse block structure: paragraphs, headings, lists, fenced code, tables.
 *
 * @param {string} source
 * @returns {Block[]}
 */
export const parseMarkdown = (source) => {
  /** @type {Block[]} */
  const blocks = [];
  const lines = source.split('\n');
  let paragraph = /** @type {string[]} */ ([]);
  let fence = /** @type {string[] | null} */ (null);
  let lang = '';
  /** @type {Block | null} */
  let list = null;
  /** @type {Block | null} */
  let table = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list !== null) {
      blocks.push(list);
      list = null;
    }
  };
  const flushTable = () => {
    if (table !== null) {
      blocks.push(table);
      table = null;
    }
  };

  for (const line of lines) {
    if (fence !== null) {
      if (line.trim() === '```') {
        blocks.push({ type: 'code', lang, text: fence.join('\n') });
        fence = null;
      } else {
        fence.push(line);
      }
      continue;
    }
    if (/^```/.test(line.trim())) {
      flushParagraph();
      flushList();
      flushTable();
      fence = [];
      lang = line.trim().slice(3).trim().toLowerCase();
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
      flushList();
      flushTable();
      continue;
    }
    if (table !== null && line.includes('|')) {
      table.rows?.push(splitCells(line));
      continue;
    }
    flushTable();
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading !== null) {
      flushParagraph();
      flushList();
      blocks.push({ type: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' });
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet !== null) {
      flushParagraph();
      if (list === null || list.ordered) {
        flushList();
        list = { type: 'list', ordered: false, items: [] };
      }
      list.items?.push(bullet[1] ?? '');
      continue;
    }
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered !== null) {
      flushParagraph();
      if (list === null || !list.ordered) {
        flushList();
        list = { type: 'list', ordered: true, items: [] };
      }
      list.items?.push(ordered[1] ?? '');
      continue;
    }
    flushList();
    const align = delimiterRow(line);
    const lastLine = paragraph[paragraph.length - 1];
    const header =
      align !== null && paragraph.length > 0 && lastLine !== undefined && lastLine.includes('|')
        ? splitCells(lastLine)
        : null;
    if (align !== null && header !== null && header.length === align.length) {
      paragraph.pop();
      flushParagraph();
      table = { type: 'table', align, rows: [header] };
      continue;
    }
    paragraph.push(line);
  }
  if (fence !== null) blocks.push({ type: 'code', lang, text: fence.join('\n') });
  flushParagraph();
  flushList();
  flushTable();
  return blocks;
};

/**
 * Parse inline markup: **bold**, *italic*, `code`, [text](url).
 *
 * @param {string} text
 * @returns {Inline[]}
 */
export const parseInline = (text) => {
  /** @type {Inline[]} */
  const parts = [];
  const pattern = /(\*\*([^*]+)\*\*)|(\*([^*]+)\*)|(`([^`]+)`)|(\[([^\]]+)\]\(([^)]+)\))/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ type: 'text', text: text.slice(cursor, index) });
    if (match[2] !== undefined) parts.push({ type: 'bold', text: match[2] });
    else if (match[4] !== undefined) parts.push({ type: 'italic', text: match[4] });
    else if (match[6] !== undefined) parts.push({ type: 'code', text: match[6] });
    else if (match[8] !== undefined)
      parts.push({ type: 'link', text: match[8], url: match[9] ?? '' });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts;
};
