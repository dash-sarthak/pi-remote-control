import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isRich, toMarkdown } from '../public/pickmarkdown.js'

/** @typedef {import('../public/pickmarkdown.js').PickNode} PickNode */

/**
 * @param {string} selector tag, then classes: `div.message.assistant.md`
 * @param {Record<string, string> | (PickNode | string)[]} [attrs]
 * @param {(PickNode | string)[]} [children]
 * @returns {import("../public/pickmarkdown.js").PickElement}
 */
const h = (selector, attrs = {}, children = []) => {
  const [tag = 'div', ...classes] = selector.split('.')
  const kids = Array.isArray(attrs) ? attrs : children
  return {
    tag,
    classes,
    attrs: Array.isArray(attrs) ? {} : attrs,
    children: kids.map((kid) => (typeof kid === 'string' ? { text: kid } : kid)),
  }
}

/** @param {...(PickNode | string)} children */
const reply = (...children) => h('div.message.assistant.md', children)

/**
 * @param {string} code
 * @param {string} lang
 */
const codeBlock = (code, lang) =>
  h('div.code-block', { 'data-lang': lang }, [
    h('header', [h('span.code-lang', ['Python']), h('button.code-copy', ['Copy'])]),
    h('pre', [h('code', [h('span.tok-keyword', ['def']), code.slice(3)])]),
  ])

describe('a pick copied as markdown', () => {
  it('keeps a code block fenced with its language, without its header', () => {
    const md = toMarkdown([
      reply(h('p', ['Run this:']), codeBlock('def go():\n    pass', 'python'), h('p', ['Done.'])),
    ])
    assert.equal(md, 'Run this:\n\n```python\ndef go():\n    pass\n```\n\nDone.')
  })

  it('keeps inline styles, links and inline code', () => {
    const md = toMarkdown([
      reply(
        h('p', [
          h('strong', ['Bold']),
          ', ',
          h('em', ['soft']),
          ', ',
          h('code', ['x = 1']),
          ' and ',
          h('a.md-link', { href: 'https://example.com' }, ['a link']),
        ]),
      ),
    ])
    assert.equal(md, '**Bold**, *soft*, `x = 1` and [a link](https://example.com)')
  })

  it('keeps headings, lists, quotes and tables', () => {
    const md = toMarkdown([
      reply(
        h('h3', ['Plan']),
        h('ul', [h('li', ['one']), h('li', ['two'])]),
        h('ol', [h('li', ['first']), h('li', ['second'])]),
        h('blockquote', [h('p', ['said so'])]),
        h('div.table-scroll', [
          h('table', [
            h('thead', [h('tr', [h('th', ['name']), h('th', ['size'])])]),
            h('tbody', [h('tr', [h('td', ['a.txt']), h('td', ['2 kB'])])]),
          ]),
        ]),
      ),
    ])
    assert.equal(
      md,
      [
        '### Plan',
        '- one\n- two',
        '1. first\n2. second',
        '> said so',
        '| name | size |\n| --- | --- |\n| a.txt | 2 kB |',
      ].join('\n\n'),
    )
  })

  it('marks photos and documents where they were, and keeps the user message text', () => {
    const md = toMarkdown([
      reply(h('p', ['Here you go.'])),
      h('div.message.user', [
        h('div.document-list', [
          h('span.document-card', [
            h('span.document-tile', [h('span.document-ext', ['PDF'])]),
            h('span.document-text', [
              h('span.document-name', ['notes.pdf']),
              h('span.document-detail', ['2 MB']),
            ]),
          ]),
        ]),
        h('div.photo-gallery', [h('img.photo', { alt: 'photo' })]),
        h('div.bubble', [h('span.msg-text', ['what is this?\nsee above'])]),
      ]),
    ])
    assert.equal(md, 'Here you go.\n\n[notes.pdf]()\n\n![photo]()\n\nwhat is this?\nsee above')
  })

  it('leaves out chat chrome and tool activity, but keeps open thought text', () => {
    const md = toMarkdown([
      reply(h('p', ['Before.'])),
      h('div.activity', [
        h('button.activity-head', ['Worked for 3 steps']),
        h('ul.steps', [
          h('li.step', [
            h('button.step-head', ['Thought']),
            h('div.disclosure', [h('div.step-body.thinking-text', [h('p', ['I should check.'])])]),
          ]),
          h('li.step', [h('div.step-body', [h('pre.tool-output', ['ls output'])])]),
        ]),
      ]),
      h('div.reply-actions', [h('button', ['Copy reply'])]),
      reply(h('p', ['After.'])),
    ])
    assert.equal(md, 'Before.\n\nI should check.\n\nAfter.')
  })

  it('fences code with a longer fence when the code holds one', () => {
    const md = toMarkdown([reply(codeBlock('def ```x```', ''))])
    assert.equal(md, '````\ndef ```x```\n````')
  })
})

describe('a pick asked about in the same chat', () => {
  /**
   * @param {Record<string, string>} attrs
   */
  const photo = (attrs) => h('img.photo', attrs)

  it('refers to the photos by the message they came with, instead of sending them again', () => {
    const md = toMarkdown(
      [
        h('div.message.user', [
          h('div.photo-gallery', [
            photo({ 'data-photo': '0', 'data-photos': '1', 'data-message': 'why is it red?' }),
          ]),
        ]),
        h('div.message.user', [
          h('div.photo-gallery', [
            photo({ 'data-photo': '1', 'data-photos': '3', 'data-message': '' }),
          ]),
        ]),
      ],
      { refer: true },
    )
    assert.equal(
      md,
      '[the photo I sent with "why is it red?"]\n\n[photo 2 of the 3 I sent earlier]',
    )
  })

  it('refers to a tool screenshot and to documents by name', () => {
    const md = toMarkdown(
      [
        h('div.activity-wrap', [
          h('div.photo-gallery', [photo({ 'data-photo': '0', 'data-photos': '1' })]),
        ]),
        h('span.document-card', [h('span.document-name', ['notes.pdf'])]),
      ],
      { refer: true },
    )
    assert.equal(md, '[the image from your tool result]\n\n[my document notes.pdf, sent earlier]')
  })
})

describe('when a pick needs markdown', () => {
  it('when it reaches over a code block, a photo, a table or a document', () => {
    for (const node of [
      codeBlock('def x', 'python'),
      h('img.photo'),
      h('table', [h('tr', [h('td', ['a'])])]),
      h('span.document-card', ['a.pdf']),
    ]) {
      assert.equal(isRich([{ text: 'see ' }, node]), true, node.tag)
    }
  })

  it('not for prose, even with inline styles and lists', () => {
    assert.equal(
      isRich([
        h('p', [h('strong', ['bold']), ' text']),
        h('ul', [h('li', ['one'])]),
        h('code', ['inline']),
      ]),
      false,
    )
  })
})
