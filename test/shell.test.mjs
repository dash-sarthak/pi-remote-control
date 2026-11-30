import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')

describe('the static HTML shell', () => {
  it('declares charset and viewport so the WebView renders mobile-correctly', () => {
    assert.match(html, /<meta charset="utf-8"/)
    const viewport = /** @type {RegExpMatchArray} */ (
      html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/)
    )
    assert.ok(viewport, 'viewport meta must exist')
    const content = viewport[1] ?? ''
    for (const part of [
      'width=device-width',
      'initial-scale=1',
      'interactive-widget=resizes-content',
    ]) {
      assert.ok(content.includes(part), `viewport must include ${part}`)
    }
  })

  it('loads every script as an external module, never an inline body', () => {
    const scripts = html.match(/<script\b[^>]*>/g) ?? []
    assert.ok(scripts.length > 0, 'the shell must load at least one script')
    for (const tag of scripts) {
      assert.match(tag, /type="module"/, `${tag} must be a module script`)
      assert.match(tag, /src="/, `${tag} must load an external file`)
    }
  })

  it('links the design tokens before the stylesheet and mounts the app root', () => {
    assert.match(html, /<link rel="stylesheet" href="styles\/tokens.css"/)
    assert.match(html, /<link rel="stylesheet" href="styles\/app.css"/)
    assert.match(html, /<main id="app">/)
  })
})
