// Markdown AST → DOM, lifted from PiChat's render.js (its markdownNodes,
// inlineNodes and codeBlock), over our verbatim copies of markdown.js and
// highlight.js. Only the AST survives; model output can never inject markup.
import * as md from './markdown.js';
import { highlight, languageLabel } from './highlight.js';
import { el } from './render.js';
import { icon } from './icons.js';

/** PiChat's button builder (render.js). */
const button = (className, label, ...children) => {
  const node = /** @type {HTMLButtonElement} */ (el('button', className, ...children));
  node.type = 'button';
  node.setAttribute('aria-label', label);
  return node;
};

/** One fenced code block: its language, a copy button, the highlighted listing. */
const codeBlock = (code, lang) => {
  const copy = button('code-copy', 'Copy code', icon('copy'), icon('check'));
  copy.setAttribute('data-copy', code);
  const listing = el(
    'code',
    '',
    ...highlight(code, lang).map((token) =>
      token.kind === 'plain' ? token.text : el('span', `tok-${token.kind}`, token.text),
    ),
  );
  const block = el(
    'div',
    'code-block',
    el('header', '', el('span', 'code-lang', languageLabel(lang)), copy),
    el('pre', '', listing),
  );
  block.setAttribute('data-lang', lang);
  return block;
};

const inlineNodes = (parts) =>
  parts.map((part) => {
    if (part.type === 'bold') return el('strong', '', part.text);
    if (part.type === 'italic') return el('em', '', part.text);
    if (part.type === 'code') return el('code', '', part.text);
    if (part.type === 'link') {
      const a = document.createElement('a');
      a.href = part.url ?? '';
      a.textContent = part.text;
      a.className = 'md-link';
      return a;
    }
    return document.createTextNode(part.text);
  });

/**
 * Renders markdown into DOM nodes. Modes:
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
export const markdownNodes = (source, mode = 'full') =>
  md.parseMarkdown(source).flatMap((block) => {
    if (block.type === 'paragraph')
      return [el('p', '', ...inlineNodes(md.parseInline(block.text ?? '')))];
    if (block.type === 'heading') return [el('h3', '', block.text ?? '')];
    if (block.type === 'code' && mode !== 'full')
      return [el('pre', '', el('code', '', block.text ?? ''))];
    if (block.type === 'code') return [codeBlock(block.text ?? '', block.lang ?? '')];
    if (block.type === 'table' && mode === 'basic') {
      return (block.rows ?? []).map((row) => el('p', '', row.join(' · ')));
    }
    if (block.type === 'table') {
      const align = block.align ?? [];
      const [headerRow, ...bodyRows] = block.rows ?? [];
      /**
       * @param {string} tag
       * @param {number} i column index for alignment
       * @param {...(Node | string)} children
       * @returns {HTMLElement}
       */
      const cell = (tag, i, ...children) => {
        const node = el(tag, '', ...children);
        node.style.textAlign = align[i] ?? 'left';
        return node;
      };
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
              ...(bodyRows ?? []).map((row) =>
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
      ];
    }
    if (block.type === 'list') {
      const tag = block.ordered ? 'ol' : 'ul';
      return [
        el(
          tag,
          '',
          ...(block.items ?? []).map((item) => el('li', '', ...inlineNodes(md.parseInline(item)))),
        ),
      ];
    }
    return [];
  });

/** Wires every code-copy button in `root` to the shell's clipboard. */
export const wireCopyButtons = (root) => {
  root.querySelectorAll('.code-copy').forEach((node) => {
    node.addEventListener('click', () => {
      const code = node.getAttribute('data-copy') ?? '';
      shellBridge.copy(code);
      node.classList.add('copied');
      setTimeout(() => node.classList.remove('copied'), 1200);
    });
  });
};
