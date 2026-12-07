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
    assert.match(app, /\binput,\s*textarea \{[^}]*user-select: text;/)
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

  it('measures the chat box after every render, since moving it into a chat may not resize it', async () => {
    assert.match(await source('app.js'), /renderApp\([\s\S]*?\)\s*\n\s*fitComposerClearance\(\)/)
  })

  it('keeps a pinned transcript at the bottom as its rows grow after a render (photos, fonts, openings)', async () => {
    assert.match(await source('app.js'), /rowsObserver\.observe\(/)
  })

  it('leaves the transcript alone on renders that changed nothing in it', async () => {
    assert.match(await source('render.js'), /sameTranscript\(/)
  })
})

describe('the drawer swipe', () => {
  const source = (/** @type {string} */ path) =>
    readFile(new URL(`../public/${path}`, import.meta.url), 'utf8')

  it('holds the drawer and scrim still under the finger, with no slide or fade fighting it', async () => {
    assert.match(
      await source('styles/app.css'),
      /\.drawer\.held,\s*\.scrim\.held \{[^}]*animation: none;/,
    )
  })

  it('follows its touch on the element the touch began on, which a render may have taken out of the page', async () => {
    assert.match(await source('app.js'), /touchTarget\.addEventListener\(\s*'touchmove'/)
  })

  it('lets go of a held drawer as it closes, so its exit plays from where the finger left it', async () => {
    assert.match(await source('render.js'), /classList\.remove\('held'\)/)
  })
})

describe('the steps of an activity row', () => {
  const css = (/** @type {string} */ name) =>
    readFile(new URL(`../public/styles/${name}`, import.meta.url), 'utf8')
  const block = (/** @type {string} */ text, /** @type {RegExp} */ selector) => {
    const found = selector.exec(text)
    return found?.[1] ?? ''
  }

  it('groups steps on the bare chat surface, never in a card of their own', async () => {
    const steps = block(await css('app.css'), /\.steps \{([^}]*)\}/)
    for (const card of ['background', 'border', 'border-radius']) {
      assert.ok(!steps.includes(card), `the steps list must not draw a card: no ${card}`)
    }
  })

  it('connects the steps with a timeline rail that expanded bodies span exactly', async () => {
    const rail = block(await css('app.css'), /\.step:not\(:last-child\)::before \{([^}]*)\}/)
    for (const part of ['width: 1px', 'bottom: 0', 'background: var(--border)']) {
      assert.ok(rail.includes(part), `the rail must declare ${part}`)
    }
    const icon = block(await css('app.css'), /\.step-head \.icon \{([^}]*)\}/)
    assert.match(icon, /background: var\(--background\)/, 'each icon masks the rail')
  })

  it('lays thought text bare like a message, keeping tool output a card', async () => {
    const app = await css('app.css')
    const thought = block(app, /\.thinking-text \{([^}]*)\}/)
    for (const card of ['background', 'border']) {
      assert.ok(!thought.includes(card), `thought text must not draw a card: no ${card}`)
    }
    assert.match(block(app, /\.tool-output \{([^}]*)\}/), /background: var\(--card\)/)
    assert.match(block(app, /\.diff \{([^}]*)\}/), /background: var\(--card\)/)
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

  it('tucks in with one slide that never overshoots, the bar and its contents together', async () => {
    const tokens = await css('tokens.css')
    const slide = /--ease-slide: cubic-bezier\(([^)]*)\)/.exec(tokens)
    assert.ok(slide !== null, 'a slide easing')
    const [, y1, , y2] = (slide[1] ?? '').split(',').map(Number)
    for (const y of [y1, y2]) {
      assert.ok(y !== undefined && y >= 0 && y <= 1, 'no bounce: control points stay within 0..1')
    }
    const app = await css('app.css')
    assert.match(block(app, /\.app-header \{([^}]*)\}/), /transform \d+ms var\(--ease-slide\)/)
    assert.match(block(app, /\.app-header > \* \{([^}]*)\}/), /transform \d+ms var\(--ease-slide\)/)
    assert.doesNotMatch(app, /\.app-header[^{]*\{[^}]*transition-delay/, 'no stagger')
  })

  it('carries its fill above its top edge, so no movement shows the chat over it', async () => {
    const raised = block(await css('app.css'), /\.surface\.bar\.raised \{([^}]*)\}/)
    assert.match(
      raised,
      /box-shadow: 0 -[0-9.]+rem 0 rgb\(var\(--surface-tint\) \/ var\(--surface-alpha\)\)/,
    )
  })

  it('tucks in by transform and opacity alone, so it moves at the display rate', async () => {
    const app = await css('app.css')
    const rules = [...app.matchAll(/\.app-header\.compact[^{]*\{([^}]*)\}/g)]
    assert.ok(rules.length > 0, 'a compact header')
    for (const [, body = ''] of rules) {
      const properties = [...body.matchAll(/([a-z-]+):/g)].map((match) => match[1])
      assert.deepEqual(
        properties.filter((name) => name !== 'transform' && name !== 'opacity'),
        [],
        `compact header rule changes layout: ${body.trim()}`,
      )
      assert.doesNotMatch(
        body,
        /scale/,
        'text keeps its size: the header tucks, it never shrinks text',
      )
    }
  })

  it('is a surface bar: nothing at rest, the decided look only while raised', async () => {
    const app = await css('app.css')
    assert.doesNotMatch(block(app, /\.app-header \{([^}]*)\}/), /background/, 'nothing at rest')
    const rest = block(app, /\.surface\.bar \{([^}]*)\}/)
    for (const part of ['border: none', 'background: none', 'box-shadow: none']) {
      assert.ok(rest.includes(part), `a bar at rest must declare ${part}`)
    }
    assert.match(
      block(app, /\.surface\.bar\.raised \{([^}]*)\}/),
      /background: rgb\(var\(--surface-tint\) \/ var\(--surface-alpha\)\)/,
      'a flat rgb from channels: color-mix() silently fails on this WebView',
    )
    assert.match(
      app,
      /\.surface\.bar\.raised::after, \.surface\.bar\.raised::before \{ opacity: 1; \}/,
    )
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

  it('a bar draws its line on the bottom edge and fades its shadow out below', async () => {
    const app = await css('app.css')
    const line = block(app, /\.surface\.bar::after \{([^}]*)\}/)
    for (const part of [
      'bottom: 0',
      'height: var(--surface-line-width)',
      'background: var(--surface-line)',
    ]) {
      assert.ok(line.includes(part), `the line must declare ${part}`)
    }
    assert.match(block(app, /\} \.surface\.bar::before \{([^}]*)\}/), /top: 100%/)
    const layers = block(app, /\.surface\.bar::after, \.surface\.bar::before \{([^}]*)\}/)
    for (const part of ['opacity: 0', 'pointer-events: none']) {
      assert.ok(layers.includes(part), `the bar layers must declare ${part}`)
    }
  })

  it('fits any bounded box: fill, border line and shadow all follow its size and radius', async () => {
    const surface = block(await css('app.css'), /[}/] \.surface \{([^}]*)\}/)
    for (const part of [
      'border: var(--surface-line-width) solid var(--surface-line)',
      'background: rgb(var(--surface-tint) / var(--surface-alpha))',
      'box-shadow: 0 0 var(--surface-shadow-size) rgb(0 0 0 / var(--surface-shadow))',
    ]) {
      assert.ok(surface.includes(part), `the surface must declare ${part}`)
    }
    assert.doesNotMatch(
      surface,
      /(?:^|; )(?:width|height|position|inset|top|left):/,
      'no size or placement of its own',
    )
  })

  it('is worn by the header as a bar and by the chat box as itself', async () => {
    const render = await readFile(new URL('../public/render.js', import.meta.url), 'utf8')
    assert.match(render, /'app-header surface bar'/)
    assert.match(render, /'composer-shell surface'/)
    const app = await css('app.css')
    const shell = block(app, /\.composer-shell \{([^}]*)\}/)
    assert.doesNotMatch(shell, /border:|background/, 'the surface owns the box paint')
  })

  it('floats the chat box over the chat: no bottom band, the chat runs on behind it', async () => {
    const app = await css('app.css')
    assert.match(block(app, /\} \.chat \{([^}]*)\}/), /position: relative/)
    const composer = block(app, /\.chat > \.composer \{([^}]*)\}/)
    for (const part of ['position: absolute', 'left: 0', 'right: 0', 'bottom: 0', 'z-index: 4']) {
      assert.ok(composer.includes(part), `the floating composer must declare ${part}`)
    }
    assert.match(
      block(app, /\.composer-shell \{([^}]*)\}/),
      /--surface-tint: 15 15 18;/,
      'lighter than the page',
    )
    assert.match(
      block(app, /\.composer-shell \{([^}]*)\}/),
      /--surface-shadow: 0%;/,
      'no halo: the glow around the box read as a thicker outline',
    )
  })

  it('dims the chat running on under the chat box toward the bottom edge', async () => {
    assert.match(await css('tokens.css'), /--composer-dim: 50%;/)
    assert.match(
      block(await css('app.css'), /\.chat > \.composer \{([^}]*)\}/),
      /background: linear-gradient\(rgb\(0 0 0 \/ 0%\), rgb\(0 0 0 \/ var\(--composer-dim\)\)\)/,
    )
  })

  it('keeps a surface outline constant: no state ever changes the line', async () => {
    const app = (await css('app.css')).replace(/\/\*.*?\*\//g, '')
    for (const [, selector, body] of app.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!/--surface-line(?:-width)?:/.test(body ?? '')) continue
      assert.doesNotMatch(
        selector ?? '',
        /:|\.raised|\.compact|\.shown|\.dragging/,
        `the line is set only by a component's own selector, never by a state: ${selector}`,
      )
    }
    assert.doesNotMatch(
      app,
      /\.composer-shell:focus-within/,
      'focus leaves the chat box outline alone',
    )
  })

  it('gives the transcript room to scroll under it', async () => {
    const transcript = block(
      await css('app.css'),
      /\.transcript \{ flex: 1; min-height: 0; overflow-y: auto;([^}]*)\}/,
    )
    assert.match(
      transcript,
      /padding: calc\(var\(--header-h\) \+ var\(--space-4\)\) var\(--space-4\) calc\(var\(--composer-h, 0px\) \+ var\(--space-6\)\)/,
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
    assert.match(css, /\.preview\.bare \.preview-head, \.preview\.bare::after \{ opacity: 0; \}/)
  })
  it('a tap never moves or resizes the photo: only what lies over it fades', async () => {
    const css = (
      await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    for (const [, selector] of css.matchAll(/([^{}]*\.bare[^{}]*)\{/g)) {
      assert.doesNotMatch(
        selector ?? '',
        /photo|track|slide|::before/,
        `bare must leave ${selector} alone`,
      )
    }
    const shell = await readFile(
      new URL('../java/src/pichat/ShellActivity.java', import.meta.url),
      'utf8',
    )
    assert.match(
      shell,
      /LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS/,
      'hiding the status bar must not push the window out of the cutout',
    )
    assert.match(
      shell,
      /getInsetsIgnoringVisibility\(\s*WindowInsets\.Type\.systemBars\(\)/,
      'hiding the status bar must not change the page insets',
    )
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

describe('the flyout surface', () => {
  const read = async (/** @type {string} */ path) =>
    (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\s+/g, ' ')

  it('marks the app’s surfaces so bench gestures name them instead of guessing coordinates', async () => {
    const render = await read('../public/render.js')
    assert.ok(render.includes("setAttribute('data-component', name)"), 'surfaces are marked')
    for (const name of [
      'composer-field',
      'pick-strip',
      'model-sheet',
      'menu-sheet',
      'picker-sheet',
      'search-sheet',
      'trash-sheet',
      'context-sheet',
    ]) {
      assert.ok(render.includes(`'${name}':`), `surface ${name}`)
    }
  })

  it('is nearly opaque at the bottom and fades toward the top', async () => {
    const tokens = await read('../public/styles/tokens.css')
    assert.match(tokens, /--flyout-alpha-bottom: 100%;/)
    assert.match(
      tokens,
      /--flyout-alpha-top: var\(--surface-alpha\);/,
      'no point of a flyout shows more of the background than the chat box does',
    )
    const app = await read('../public/styles/app.css')
    const rule = app.match(/\.sheet-panel\.flyout \{([^}]*)\}/)?.[1] ?? ''
    assert.match(
      rule,
      /background: linear-gradient\( to top, rgb\(var\(--surface-tint\) \/ var\(--flyout-alpha-bottom\)\)[^;]*rgb\(var\(--surface-tint\) \/ var\(--flyout-alpha-top\)\) ?\);/,
      'a gradient from rgb channels: color-mix() silently fails on this WebView',
    )
  })

  it('is what the menus fly out on: long-press menus and the model switcher', async () => {
    const render = await read('../public/render.js')
    assert.ok(render.includes("'sheet-panel action-sheet flyout'"), 'panels must be flyouts')
    assert.match(
      render,
      /const modelSheet = el\( 'div', 'sheet', el\( 'div', 'sheet-panel flyout',/,
    )
  })
})

describe('menus', () => {
  const read = async (/** @type {string} */ path) =>
    (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\s+/g, ' ')

  it('have no close button: a tap outside or Back folds them away', async () => {
    const render = await read('../public/render.js')
    assert.doesNotMatch(render, /modelClose/, 'the model switcher has no ×')
    assert.doesNotMatch(render, /'closes'/, 'the + never turns into a ×: it reads as stop')
    assert.doesNotMatch(
      render,
      /'Cancel new folder', icon\('x'\)/,
      'naming a folder backs out with ‹',
    )
  })

  it('fly out from the bottom on the flyout surface, the + menu and the folder picker too', async () => {
    const render = await read('../public/render.js')
    assert.doesNotMatch(render, /composer-tray/, 'nothing grows out of the composer')
    assert.match(
      render,
      /const menuSheet = el\('div', 'sheet', el\('div', 'sheet-panel tray-sheet flyout'/,
    )
    assert.match(
      render,
      /const pickerSheet = el\('div', 'sheet', el\('div', 'sheet-panel tray-sheet flyout'/,
    )
  })
})

describe('the compact composer', () => {
  it('centres its one row: no empty grid row above it adds a row gap', async () => {
    const app = (
      await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    for (const part of ['.round.ghost', 'textarea', '.round.send']) {
      const rule =
        app.match(
          new RegExp(`\\.composer\\.compact ${part.replace('.', '\\.')} \\{([^}]*)\\}`),
        )?.[1] ?? ''
      assert.match(rule, /grid-area: 1 \//, `${part} must sit on grid row 1`)
    }
  })
})
