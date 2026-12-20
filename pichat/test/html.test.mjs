import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { attr, descendants, parseHtml, textContent } from '../src/html.mjs'

/**
 * A document whose body is `body`, parsed.
 *
 * @param {string} body
 */
const doc = (body) =>
  parseHtml(`<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`)

/**
 * @param {import('../src/html.mjs').Node} node
 * @param {string} tag
 */
const find = (node, tag) => descendants(node).find((each) => each.tag === tag)

describe('the html parser', () => {
  it('nests elements and text as the document does', () => {
    const body = find(doc('<div id="a"><p>Hello <b>world</b></p></div>'), 'body')
    assert.ok(body)
    const [div] = body.children
    assert.equal(div?.tag, 'div')
    assert.equal(attr(/** @type {any} */ (div), 'id'), 'a')
    const p = div?.children[0]
    assert.equal(p?.tag, 'p')
    assert.deepEqual(
      p?.children.map((each) => (each.tag === '#text' ? each.text : each.tag)),
      ['Hello ', 'b'],
    )
    assert.equal(textContent(/** @type {any} */ (p)), 'Hello world')
  })

  it('gives the document a single root with head and body', () => {
    const root = parseHtml(
      '<!doctype html><!-- c --><html lang="en"><head><meta charset="utf-8"><title>Hi</title></head><body></body></html>',
    )
    assert.equal(root.tag, '#document')
    const [html] = root.children
    assert.equal(html?.tag, 'html')
    assert.equal(attr(/** @type {any} */ (html), 'lang'), 'en')
    assert.deepEqual(
      html?.children.map((each) => each.tag),
      ['head', 'body'],
    )
  })

  it('closes a paragraph opened before the next block element', () => {
    const body = find(doc('<p>one<div>two</div>'), 'body')
    assert.ok(body)
    assert.deepEqual(
      body.children.map((each) => each.tag),
      ['p', 'div'],
    )
    assert.equal(textContent(body.children[0] ?? rootless()), 'one')
    assert.equal(textContent(body), 'onetwo')
  })

  it('closes a list item when the next one opens', () => {
    const ul = find(doc('<ul><li>a<li>b</ul><p>c'), 'ul')
    assert.ok(ul)
    assert.deepEqual(
      ul.children.map((each) => each.tag),
      ['li', 'li'],
    )
    assert.equal(textContent(ul.children[0] ?? rootless()), 'a')
  })

  it('reads a table by rows and cells', () => {
    const table = find(doc('<table><tr><td>a<td>b<tr><td>c</table>'), 'table')
    assert.ok(table)
    assert.deepEqual(
      table.children.map((each) => each.tag),
      ['tr', 'tr'],
    )
    assert.deepEqual(
      table.children[0]?.children.map((each) => textContent(each)),
      ['a', 'b'],
    )
  })

  it('keeps the text of a script as one raw child the reader never sees', () => {
    const script = find(doc('<script type="application/ld+json">{"a": "<p>"}</script>'), 'script')
    assert.ok(script)
    assert.deepEqual(
      script.children.map((each) => each.tag),
      ['#text'],
    )
    assert.equal(script.children[0]?.text, '{"a": "<p>"}')
    assert.equal(textContent(script), '')
  })

  it('treats void elements and self-closing tags as empty', () => {
    const div = find(doc('<div><br><img src="x.png" /><hr><em>x</em></div>'), 'div')
    assert.ok(div)
    assert.deepEqual(
      div.children.map((each) => each.tag),
      ['br', 'img', 'hr', 'em'],
    )
    assert.equal(attr(div.children[1] ?? rootless(), 'src'), 'x.png')
    assert.equal(div.children[1]?.children.length, 0)
    assert.equal(div.children[2]?.children.length, 0)
  })

  it('ignores an end tag with no matching open element', () => {
    const body = find(doc('</div><p>a</span>b</p>'), 'body')
    assert.ok(body)
    assert.deepEqual(
      body.children.map((each) => each.tag),
      ['p'],
    )
    assert.equal(textContent(body), 'ab')
  })

  it('drops svg markup and comments', () => {
    const body = find(doc('<svg width="10"><circle r="1"/></svg><p>x<!-- hidden --></p>'), 'body')
    assert.ok(body)
    assert.equal(find(body, 'svg'), undefined)
    assert.equal(find(body, 'circle'), undefined)
    assert.equal(textContent(body), 'x')
  })

  it('keeps reading after an svg that is never closed', () => {
    const body = find(doc('<p>a</p><svg><circle r="1"><p>b</p>'), 'body')
    assert.ok(body)
    assert.equal(textContent(body), 'ab')
  })

  it('decodes entities in text and attributes', () => {
    const p = find(
      doc(
        '<p title="Tom &amp; &quot;Jerry&quot;">Fish &amp; chips &#8212; yay &mdash; &nbsp;x&#x2026;</p>',
      ),
      'p',
    )
    assert.ok(p)
    assert.equal(attr(p, 'title'), 'Tom & "Jerry"')
    assert.equal(textContent(p), 'Fish & chips — yay — \u00a0x…')
  })

  it('reads attributes written with any quoting style', () => {
    const a = find(doc("<a href=/x data-n=7 class='c d'>e</a>"), 'a')
    assert.ok(a)
    assert.equal(attr(a, 'href'), '/x')
    assert.equal(attr(a, 'data-n'), '7')
    assert.equal(attr(a, 'class'), 'c d')
  })

  it('keeps a greater-than sign inside a quoted attribute', () => {
    const img = find(doc('<img alt="a > b" src="x">'), 'img')
    assert.ok(img)
    assert.equal(attr(img, 'alt'), 'a > b')
    assert.equal(attr(img, 'src'), 'x')
  })

  it('treats a stray less-than sign as text', () => {
    const body = find(doc('<p>5 < 6</p>'), 'body')
    assert.ok(body)
    assert.equal(textContent(body), '5 < 6')
  })

  it('closes what a truncated document left open', () => {
    const body = find(doc('<div><p>never ended'), 'body')
    assert.ok(body)
    assert.equal(textContent(body), 'never ended')
    assert.equal(body.children[0]?.children[0]?.tag, 'p')
  })
})

/** A node that can never be found; makes an impossible index fail loudly. */
const rootless = () => {
  throw new Error('no such node')
}
