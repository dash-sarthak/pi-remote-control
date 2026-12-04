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
      'viewport-fit=cover',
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

describe('drawing under the system bars', () => {
  const css = (/** @type {string} */ name) =>
    readFile(new URL(`../public/styles/${name}`, import.meta.url), 'utf8')

  it('reads bar insets from the shell or the browser, whichever is larger', async () => {
    const tokens = await css('tokens.css')
    assert.match(
      tokens,
      /--inset-top: max\(env\(safe-area-inset-top, 0px\), var\(--shell-inset-top, 0px\)\)/,
    )
    assert.match(
      tokens,
      /--inset-bottom: max\(env\(safe-area-inset-bottom, 0px\), var\(--shell-inset-bottom, 0px\)\)/,
    )
  })

  it('pads through those tokens, never raw env(), which Android WebView leaves at zero', async () => {
    assert.doesNotMatch(await css('app.css'), /env\(safe-area-inset/)
  })
})

describe('text selection', () => {
  it('is off across the UI, like a native app, except where the user selects on purpose', async () => {
    const app = await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
    assert.match(app, /body \{[^}]*user-select: none;/)
    assert.match(app, /\.selectable,\s*input,\s*textarea \{[^}]*user-select: text;/)
  })
})

describe('following the keyboard', () => {
  const source = (/** @type {string} */ path) =>
    readFile(new URL(`../public/${path}`, import.meta.url), 'utf8')

  it('sizes the app by css alone, so it shrinks in the same frame as the window', async () => {
    assert.match(await source('styles/app.css'), /#app \{[^}]*height: 100dvh;/)
    assert.doesNotMatch(
      await source('app.js'),
      /root\.style\.height/,
      'a measured pixel height lags the window by a frame; the WebView then centres the focused composer',
    )
  })

  it('never lets the document itself scroll', async () => {
    assert.match(await source('styles/app.css'), /html,\s*body \{[^}]*overflow: hidden;/)
  })

  it('keeps a pinned transcript at the bottom whenever its box resizes', async () => {
    assert.match(await source('app.js'), /new ResizeObserver\(/)
  })
})

describe('the plain chat layout', () => {
  it('morphs the composer without animating its height while the keyboard comes or goes', async () => {
    const render = await readFile(new URL('../public/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /if \(composerMorphsHeight\(focusChanged\)[^)]*\) \{\s*shell\.style\.overflow/,
    )
  })

  it('draws home and chat flat under the header, not as a rounded card', async () => {
    const css = await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
    const panes = /** @type {RegExpMatchArray} */ (css.match(/\.home,\s*\.chat \{([^}]*)\}/))
    assert.doesNotMatch(panes[1] ?? '', /border-radius/)
  })
})

describe('the floating header', () => {
  const css = async (/** @type {string} */ name) =>
    (await readFile(new URL(`../public/styles/${name}`, import.meta.url), 'utf8')).replace(
      /\s+/g,
      ' ',
    )
  const block = (/** @type {string} */ text, /** @type {RegExp} */ selector) => {
    const match = /** @type {RegExpMatchArray} */ (text.match(selector))
    assert.ok(match, `no rule matches ${selector}`)
    return match[1] ?? ''
  }

  it('floats over the transcript instead of stacking above it', async () => {
    const app = await css('app.css')
    assert.match(block(app, /#app \{([^}]*)\}/), /position: relative/)
    const header = block(app, /\.app-header \{([^}]*)\}/)
    for (const part of ['position: absolute', 'top: 0', 'left: 0', 'right: 0', 'z-index: 5']) {
      assert.ok(header.includes(part), `the header must declare ${part}`)
    }
  })

  it('settles its height once from the status-bar inset, like any design constant', async () => {
    const tokens = await css('tokens.css')
    assert.match(tokens, /--header-h: calc\(4\.5rem \+ var\(--inset-top\)\)/)
    // a later duplicate in :root silently wins (a stale 3.25rem shrank the tint off the subtitle)
    assert.equal(
      tokens.match(/--header-h:/g)?.length,
      1,
      '--header-h must be declared exactly once',
    )
    const header = block(await css('app.css'), /\.app-header \{([^}]*)\}/)
    assert.match(header, /height: var\(--header-h\)/)
    assert.doesNotMatch(
      header,
      /min-height/,
      'a min-height would let the header grow under content',
    )
  })

  it('is a surface: nothing at rest, the decided look only while raised', async () => {
    const app = await css('app.css')
    assert.doesNotMatch(block(app, /\.app-header \{([^}]*)\}/), /background/, 'nothing at rest')
    assert.match(
      block(app, /\.surface\.raised \{([^}]*)\}/),
      /background: rgb\(var\(--surface-tint\) \/ var\(--surface-alpha\)\)/,
      'a flat rgb from channels: color-mix() silently fails on this WebView',
    )
    assert.match(app, /\.surface\.raised::after, \.surface\.raised::before \{ opacity: 1; \}/)
  })

  it('keeps the decided surface look (header-fade round8/3) in tokens', async () => {
    const tokens = await css('tokens.css')
    for (const token of [
      '--surface-tint: 8 8 9;',
      '--surface-alpha: 98%;',
      '--surface-line: #27272a;',
      '--surface-line-width: 1px;',
      '--surface-shadow: 45%;',
      '--surface-shadow-size: 20px;',
    ]) {
      assert.ok(tokens.includes(token), `the surface must keep ${token}`)
      assert.equal(tokens.split(token.split(':')[0] + ':').length, 2, `${token} declared once`)
    }
  })

  it('draws the line on the edge facing the chat and the shadow past it', async () => {
    const app = await css('app.css')
    const line = block(app, /\.surface::after \{([^}]*)\}/)
    for (const part of [
      'bottom: 0',
      'height: var(--surface-line-width)',
      'background: var(--surface-line)',
    ]) {
      assert.ok(line.includes(part), `the line must declare ${part}`)
    }
    assert.match(block(app, /\} \.surface::before \{([^}]*)\}/), /top: 100%/)
    assert.match(block(app, /\.surface\.edge-top::after \{([^}]*)\}/), /top: 0; bottom: auto/)
    assert.match(block(app, /\.surface\.edge-top::before \{([^}]*)\}/), /bottom: 100%/)
    const layers = block(app, /\.surface::after, \.surface::before \{([^}]*)\}/)
    for (const part of ['opacity: 0', 'pointer-events: none']) {
      assert.ok(layers.includes(part), `the surface layers must declare ${part}`)
    }
  })

  it('is worn by the header and, edge up, by the composer', async () => {
    const render = await readFile(new URL('../public/render.js', import.meta.url), 'utf8')
    assert.match(render, /'app-header surface'/)
    assert.match(render, /'composer surface edge-top'/)
    assert.match(block(await css('app.css'), /\.composer \{([^}]*)\}/), /position: relative/)
  })

  it('gives the transcript room to scroll under it', async () => {
    const transcript = block(
      await css('app.css'),
      /\.transcript \{ flex: 1; min-height: 0; overflow-y: auto;([^}]*)\}/,
    )
    assert.match(
      transcript,
      /padding: calc\(var\(--header-h\) \+ var\(--space-4\)\) var\(--space-4\) var\(--space-6\)/,
    )
  })

  it('centres home below itself', async () => {
    assert.match(await css('app.css'), /\.home \{ padding-top: var\(--header-h\); \}/)
  })

  it('stands in for the header while the error banner shows', async () => {
    const app = await css('app.css')
    assert.match(
      block(app, /\.banner:not\(\.hidden\) \{([^}]*)\}/),
      /margin-top: var\(--header-h\)/,
    )
    assert.match(block(app, /\.banner:not\(\.hidden\) ~ \.home \{([^}]*)\}/), /padding-top: 0/)
    assert.match(
      block(app, /\.banner:not\(\.hidden\) ~ \.chat \.transcript \{([^}]*)\}/),
      /padding-top: var\(--space-4\)/,
      'the banner already occupies the space under the header',
    )
  })
})

describe('the photo preview dismissal', () => {
  it('eases the fading layers on release and follows the finger 1:1 while dragging', async () => {
    const css = (
      await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    for (const layer of [
      /\.preview::before \{([^}]*)\}/,
      /\.preview::after \{([^}]*)\}/,
      /\.preview-head \{ z-index: 1;([^}]*)\}/,
    ]) {
      const layerBlock = /** @type {RegExpMatchArray} */ (css.match(layer))
      assert.ok(layerBlock, `no rule matches ${layer}`)
      assert.match(
        layerBlock[1] ?? '',
        /transition: opacity var\(--dur-enter\) var\(--ease-enter\)/,
        'a release must ease the layer, not snap it',
      )
    }
    assert.match(
      css,
      /\.preview\.dragging \.preview-track, \.preview\.dragging \.preview-photo, \.preview\.dragging::before, \.preview\.dragging::after, \.preview\.dragging \.preview-head \{ transition: none; \}/,
      'a drag must move the layers with the finger, no easing',
    )
  })
  it('hides the head chrome while the reader is in the photo, tap brings it back', async () => {
    const css = (
      await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    assert.match(css, /\.preview\.bare \.preview-head \{ opacity: 0; \}/)
  })
})

describe('the vendored fonts', () => {
  it('load relative to the stylesheet, so fixture pages under /public get them too', async () => {
    const tokensUrl = new URL('../public/styles/tokens.css', import.meta.url)
    const css = await readFile(tokensUrl, 'utf8')
    const urls = [...css.matchAll(/url\('([^']+)'\)/g)].map((match) => match[1] ?? '')
    assert.ok(urls.length > 0, 'tokens.css declares its fonts')
    for (const url of urls) {
      assert.ok(!url.startsWith('/'), `${url} must not be root-absolute`)
      await readFile(new URL(url, tokensUrl))
    }
  })
})
