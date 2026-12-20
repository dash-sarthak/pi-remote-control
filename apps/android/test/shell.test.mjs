import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

const html = await readFile(new URL('../assets/index.html', import.meta.url), 'utf8')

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

  // Pi RC's page also loads the vendored QR scanner (jsQR, a UMD build) as a classic script.
  it('loads every script as an external module, never an inline body', () => {
    const scripts = html.match(/<script\b[^>]*>/g) ?? []
    assert.ok(scripts.length > 0, 'the shell must load at least one script')
    for (const tag of scripts) {
      assert.match(tag, /src="/, `${tag} must load an external file`)
      if (tag === '<script src="vendor/jsqr/jsQR.js">') continue
      assert.match(tag, /type="module"/, `${tag} must be a module script`)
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
    readFile(new URL(`../assets/styles/${name}`, import.meta.url), 'utf8')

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
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    assert.match(app, /body \{[^}]*user-select: none;/)
    assert.match(app, /\binput,\s*textarea \{[^}]*user-select: text;/)
  })
})

describe('following the keyboard', () => {
  const source = (/** @type {string} */ path) =>
    readFile(new URL(`../assets/${path}`, import.meta.url), 'utf8')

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
    readFile(new URL(`../assets/${path}`, import.meta.url), 'utf8')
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
    readFile(new URL(`../assets/styles/${name}`, import.meta.url), 'utf8')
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

  it('connects the steps with a timeline rail that spans expanded bodies exactly and stops short of every icon', async () => {
    const app = await css('app.css')
    const rail = block(app, /\.step:not\(:last-child\)::before \{([^}]*)\}/)
    for (const part of [
      'width: 1px',
      'top: calc(var(--tap) / 2 + 0.5rem + 3px)',
      'bottom: calc(0.5rem + 3px - var(--tap) / 2)',
      'background: var(--border)',
    ]) {
      assert.ok(rail.includes(part), `the rail must declare ${part}`)
    }
    const icon = block(app, /\.step-head \.icon \{([^}]*)\}/)
    assert.doesNotMatch(icon, /background/, 'nothing runs through an icon, so it needs no mask')
    assert.match(
      icon,
      /align-self: flex-start/,
      'the icon keeps its place on the first line of a tall head, where the rail expects it',
    )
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
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /if \(composerMorphsHeight\(focusChanged\)[^)]*\) \{\s*shell\.style\.overflow/,
    )
  })

  it('draws home and chat as one full-width card below the header row, clipped at a rounded top', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const panes = /** @type {RegExpMatchArray} */ (css.match(/\.home,\s*\.chat \{([^}]*)\}/))
    const body = panes?.[1] ?? ''
    assert.doesNotMatch(body, /margin:|margin-(left|right)/, 'the card spans the screen')
    for (const part of [
      'margin-top: var(--header-h)',
      'overflow: hidden',
      'border-top: 1px solid var(--screen-line)',
      'border-radius: var(--screen-radius) var(--screen-radius) 0 0',
      'background: var(--screen)',
    ]) {
      assert.ok(body.includes(part), `the screen card must declare ${part}`)
    }
  })

  it('keeps the model chip a pill of its own inside the chat box', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const chip = /** @type {RegExpMatchArray} */ (css.match(/\.model-chip \{([^}]*)\}/))
    assert.match(chip[1] ?? '', /background: var\(--accent\)/, 'one step above the box')
  })

  it('stands the model chip as tall as the round buttons beside it', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const chip = /** @type {RegExpMatchArray} */ (css.match(/\.model-chip \{([^}]*)\}/))
    assert.match(chip[1] ?? '', /height: var\(--tap\)/)
  })

  it('keeps a breath between the draft and the button row, now the chip stands as tall as the buttons', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const bar = /** @type {RegExpMatchArray} */ (css.match(/\.composer-bar \{([^}]*)\}/))
    const shell = /** @type {RegExpMatchArray} */ (css.match(/\n\.composer-shell \{([^}]*)\}/))
    assert.match(bar[1] ?? '', /margin-top: var\(--space-2\)/, 'a gap of its own under the draft')
    assert.match(
      shell[1] ?? '',
      /padding: var\(--space-4\) var\(--space-2\) var\(--space-2\);/,
      'more room above the draft than under the buttons',
    )
  })

  it('drops the chevron from the model chip: the pill already reads as a button', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    const chip = /** @type {RegExpMatchArray} */ (
      render.match(/const modelChip = button\(([\s\S]*?)\)\s*\n/)
    )
    assert.match(chip[1] ?? '', /icon\('thought'\),\s*modelLabel/, 'the icon and the label stay')
    assert.doesNotMatch(chip[1] ?? '', /chevron/)
  })

  it('opens the drawer from a two-line menu icon, the lower line shorter', async () => {
    const icons = await readFile(new URL('../assets/icons.js', import.meta.url), 'utf8')
    assert.match(icons, /menu: '<path d="M4 8h16M4 16h10"\/>'/)
  })

  it('sizes the header row small: a 40px button and a 17px title', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const filled = /** @type {RegExpMatchArray} */ (css.match(/\.icon-button\.filled \{([^}]*)\}/))
    assert.match(filled[1] ?? '', /width: var\(--tap\)/)
    const title = /** @type {RegExpMatchArray} */ (css.match(/\.heading \.title \{([^}]*)\}/))
    assert.match(title[1] ?? '', /font-size: 1\.0625rem/)
  })

  it('puts a usage ring in the header corner that opens a short usage sheet', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(render, /button\('icon-button filled usage-button', 'Usage'\)/)
    assert.match(render, /'sheet-panel flyout usage-panel'/)
    assert.match(render, /el\('span', 'sheet-title', 'Usage'\)/)
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    assert.doesNotMatch(css, /\.ring\.large/, 'no big gauge: the context is one line and a meter')
    const meter = /** @type {RegExpMatchArray} */ (css.match(/\.usage-meter \{([^}]*)\}/))
    assert.match(meter[1] ?? '', /height: 0\.25rem/, 'a slim meter')
    const rows = /** @type {RegExpMatchArray} */ (css.match(/\.usage-rows \{([^}]*)\}/))
    assert.doesNotMatch(rows[1] ?? '', /border/, 'no rule lines between the parts')
  })

  it('opens a wide drawer in the usage sheet material, its free edge rounded like the screen card', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const drawer = /** @type {RegExpMatchArray} */ (
      css.match(/\.drawer \{\s*position: fixed;([^}]*)\}/)
    )
    assert.match(drawer[1] ?? '', /width: min\(88vw, 23rem\)/)
    assert.match(
      drawer[1] ?? '',
      /border-radius: 0 var\(--screen-radius\) var\(--screen-radius\) 0/,
    )
    for (const part of [
      'border: var(--surface-line-width) solid var(--surface-line)',
      'background: rgb(var(--surface-tint) / var(--surface-alpha))',
      'box-shadow: 0 0 var(--surface-shadow-size) rgb(0 0 0 / var(--surface-shadow))',
    ]) {
      assert.ok((drawer[1] ?? '').includes(part), `the drawer must declare ${part}`)
    }
  })

  it('sets the header frame a clear step lighter than the screen card, so the two read apart', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const body = /** @type {RegExpMatchArray} */ (css.match(/\nbody \{\s*margin: 0;([^}]*)\}/))
    assert.match(body[1] ?? '', /background: var\(--frame\)/, 'the theme sets how much lighter')
  })

  it('ends the card in a bar of three icon tabs, the open one on a pill', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    for (const tab of [
      "button('tab', 'Chat', icon('chat'))",
      "button('tab', 'Sessions', icon('sessions'))",
      "button('tab', 'Trash', icon('archive'))",
    ]) {
      assert.ok(render.includes(tab), `the tab bar must hold ${tab}`)
    }
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const bar = /** @type {RegExpMatchArray} */ (css.match(/\.tab-bar \{([^}]*)\}/))
    assert.match(bar[1] ?? '', /background: var\(--screen\)/, 'the card runs on under the tabs')
    assert.match(bar[1] ?? '', /padding-bottom: var\(--inset-bottom\)/)
    const active = /** @type {RegExpMatchArray} */ (css.match(/\.tab\.active \{([^}]*)\}/))
    assert.match(active[1] ?? '', /background: var\(--primary-tint\)/, 'a faint wash, not a fill')
    assert.match(active[1] ?? '', /color: var\(--primary\)/, 'its icon in the accent')
    const icons = await readFile(new URL('../assets/icons.js', import.meta.url), 'utf8')
    assert.match(icons, /\n  chat:/, 'a chat icon')
    assert.match(icons, /\n  sessions:/, 'a sessions icon')
    assert.match(render, /searchInput\.placeholder = 'Search sessions'/)
  })

  it('makes the whole activity line one tap target, not just its text', async () => {
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const activity = app.split('\n.activity {')[1]?.split('\n}')[0] ?? ''
    assert.match(activity, /display: flex;/)
    assert.match(activity, /width: 100%;/)
  })

  it('wears the accent in a few chosen places, for identity without noise', async () => {
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const rule = (/** @type {string} */ selector) =>
      app.split(`\n${selector} {`)[1]?.split('\n}')[0] ?? ''
    for (const [selector, part] of [
      ['.recent.current', 'background: var(--primary-subtle)'],
      ['.dots i', 'background: var(--primary)'],
      ['.usage-meter-fill', 'background: var(--primary)'],
      ['.ring-fill', 'stroke: var(--primary)'],
      ['.ring-track', 'stroke: var(--muted-foreground)'],
      ['.ring-track', 'stroke-opacity: 0.35'],
      ['.md-link', 'color: var(--link)'],
      ['.composer textarea', 'caret-color: var(--primary)'],
      ['.search-hit mark', 'color: var(--primary)'],
      ['.drawer-new .icon', 'color: var(--primary)'],
      ['.logo', 'color: var(--foreground)'],
      ['.tray-row.current', 'background: var(--primary-subtle)'],
      ['.tray-row.current .icon', 'color: var(--primary)'],
      ['.picker-item.choice.current', 'background: var(--primary-subtle)'],
      ['.tray-tile .icon', 'color: var(--primary)'],
      ['.activity.live', 'color: var(--chat-tool-running)'],
      ['::highlight(text-pick)', 'background-color: var(--pick)'],
    ]) {
      assert.ok(rule(selector ?? '').includes(part ?? ''), `${selector} must declare ${part}`)
    }
  })

  it('opens search and trash as pages on the screen card, between header and tabs', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.equal(render.match(/'sheet page'/g)?.length, 2, 'search and trash are pages')
    assert.doesNotMatch(
      render,
      /Close search|trash-title/,
      'the header and tabs replace the close row',
    )
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const page = /** @type {RegExpMatchArray} */ (css.match(/\.sheet\.page \{([^}]*)\}/))
    for (const part of [
      'top: var(--header-h)',
      'bottom: calc(3.5rem + var(--inset-bottom))',
      'background: none',
    ]) {
      assert.ok((page[1] ?? '').includes(part), `a page must declare ${part}`)
    }
    const panel = /** @type {RegExpMatchArray} */ (css.match(/\.page > \.sheet-panel \{([^}]*)\}/))
    for (const part of [
      'border-top: 1px solid var(--screen-line)',
      'border-radius: var(--screen-radius) var(--screen-radius) 0 0',
      'background: var(--screen)',
    ]) {
      assert.ok((panel[1] ?? '').includes(part), `a page panel must declare ${part}`)
    }
    assert.match(css, /\.page > \.sheet-panel::before \{\s*content: none;/, 'no drag handle')
    assert.match(
      render,
      /refs\.usageButton\.hidden =\s*state\.view !== 'chat' \|\| state\.sessionId === null \|\| activeTab\(state\) !== 'chat'/,
      'the usage ring belongs to the chat, not to a page over it',
    )
  })

  it('sits the search page on the keyboard while typing, clearing the bar the page always clears', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const typing = /** @type {RegExpMatchArray} */ (
      css.match(/#app:has\(\.search-field input:focus\) \.sheet\.page \{([^}]*)\}/)
    )
    assert.match(typing[1] ?? '', /bottom: var\(--inset-bottom\)/)
  })

  it('opens search without the keyboard: the field waits for a tap', async () => {
    const app = await readFile(new URL('../assets/app.js', import.meta.url), 'utf8')
    assert.doesNotMatch(app, /searchInput\.focus\(\)/)
  })

  it('lets go of the search field once search closes, so the tabs can come back', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /if \(!state\.search\.open && document\.activeElement === refs\.searchInput\) refs\.searchInput\.blur\(\)/,
    )
  })

  it('shows a command you ran as a card: the command, its status, then its output', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /if \(segment\.kind === 'shell'\) \{[\s\S]*?return shellRun\(\{ \.\.\.segment, commandKey, commandOpen/,
    )
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const card = /** @type {RegExpMatchArray} */ (css.match(/\.shell-run \{([^}]*)\}/))
    for (const part of [
      'border: 1px solid var(--border)',
      'background: var(--card)',
      'flex: none',
    ]) {
      assert.ok((card[1] ?? '').includes(part), `the shell card must declare ${part}`)
    }
    const failed = /** @type {RegExpMatchArray} */ (css.match(/\.shell-status\.failed \{([^}]*)\}/))
    assert.match(failed[1] ?? '', /color: var\(--destructive\)/)
  })

  it('draws a command the agent ran with the same card: the command, the output, the failure as the status alone', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /if \(step\.name === 'bash'\) \{[\s\S]*?shellRun\(\{\s*\.\.\.shellOutcome\(step\)/,
      'a bash step expands into the shell card',
    )
    assert.doesNotMatch(render, /shellView/, 'one card for both, not two')
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    assert.doesNotMatch(
      css,
      /\.shell-output\.error|\.shell-run\.error/,
      'a failed command never paints its whole output as the error',
    )
  })

  it('keeps a bash step\u2019s title to one line when expanded: the whole command is in the card below', async () => {
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const wrapped = app.match(/\.step\.open \.step-title:not\(\.mono\) \{([^}]*)\}/)?.[1] ?? ''
    assert.match(wrapped, /white-space: pre-wrap/, 'other tools still spell their arguments out')
    assert.doesNotMatch(app, /\.step\.open \.step-title \{/, 'no rule wraps every title')
  })

  it('folds the command to one line until tapped, then shows all of it', async () => {
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const folded = app.match(/\.shell-command \{([^}]*)\}/)?.[1] ?? ''
    for (const part of ['white-space: nowrap', 'text-overflow: ellipsis']) {
      assert.ok(folded.includes(part), `the folded command must declare ${part}`)
    }
    const open = app.match(/\.shell-run\.command-open \.shell-command \{([^}]*)\}/)?.[1] ?? ''
    for (const part of ['white-space: pre-wrap', 'max-height: 12rem', 'overflow: auto']) {
      assert.ok(open.includes(part), `the open command must declare ${part}`)
    }
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /shellRun = \(run\) =>[\s\S]*?setAttribute\('data-toggle', run\.commandKey\)/,
      'the command line is its own toggle',
    )
  })

  it('says Running where the output will be, plain, and puts no tick when it is done', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    const card = render.match(/const shellRun = \(run\) => ([\s\S]*?)\n\}/)?.[1] ?? ''
    assert.match(card, /Running…/, 'the waiting word sits where the output goes')
    assert.doesNotMatch(card, /icon\('check'\)/, 'no tick: the output below says it finished')
    assert.doesNotMatch(card, /dots\(\)/, 'nothing spins')
  })

  it('copies a command card whole on a long press anywhere on it, like a thought', async () => {
    const app = await readFile(new URL('../assets/app.js', import.meta.url), 'utf8')
    assert.match(app, /\| \{ kind: 'command', segment: number, step: number \| null \}/)
    assert.match(app, /closest\('\.transcript \.shell-run'\)/)
    assert.match(
      app,
      /if \(target\.kind === 'command'\) \{[\s\S]*?commandCopy\(segment, target\.step\)[\s\S]*?copyText\(text\)/,
    )
  })

  it('shows your own photos as the same square thumbnails, three to a row, lined up on the right', async () => {
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const photo = app.match(/\.message\.user \.photo \{([^}]*)\}/)?.[1] ?? ''
    for (const part of [
      'width: calc((100% - var(--space-2) * 2) / 3)',
      'aspect-ratio: 1',
      'object-fit: cover',
    ]) {
      assert.ok(photo.includes(part), `a sent photo must declare ${part}`)
    }
    const gallery = app.match(/\.message\.user \.photo-gallery \{([^}]*)\}/)?.[1] ?? ''
    assert.match(gallery, /justify-content: flex-end/)
    assert.doesNotMatch(
      app,
      /\.message\.user \.photo-gallery \.photo:(?:only-child)|\.message\.user \.photo-gallery \.photo\.wide/,
      'no sent photo takes a row of its own',
    )
  })

  it('shows a photo a tool hands back as a square thumbnail, three to a row; a tap still opens it whole', async () => {
    const app = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const photo = app.match(/\.activity-wrap > \.photo-gallery \.photo \{([^}]*)\}/)?.[1] ?? ''
    for (const part of [
      'width: calc((100% - var(--space-2) * 2) / 3)',
      'aspect-ratio: 1',
      'object-fit: cover',
    ]) {
      assert.ok(photo.includes(part), `the thumbnail must declare ${part}`)
    }
    assert.doesNotMatch(
      app,
      /\.activity-wrap > \.photo-gallery \.photo\.wide/,
      'a tall screenshot takes no row of its own',
    )
  })

  it('turns the whole chat box into a terminal while the draft is a command', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.doesNotMatch(render, /shellChip|shell-chip/, 'no chip: the box itself changes')
    assert.match(
      render,
      /refs\.composerShell\.classList\.toggle\('shell-mode', state\.composer\.shell !== null\)/,
    )
    assert.match(render, /el\(\s*'div',\s*'shell-banner'/, 'a strip across the top of the box')
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const mode = /** @type {RegExpMatchArray} */ (
      css.match(/\.composer-shell\.shell-mode \{([^}]*)\}/)
    )
    assert.match(mode[1] ?? '', /--surface-line: var\(--shell-line\)/, 'a terminal-green outline')
    assert.match(
      mode[1] ?? '',
      /--surface-tint: var\(--shell-tint\)/,
      'the code background, darker than the box',
    )
    assert.match(css, /\.shell-mode textarea \{\s*font-family: var\(--font-mono\);/)
    assert.match(css, /\.composer-shell:not\(\.shell-mode\) > \.shell-banner \{\s*display: none;/)
  })

  it('runs a !command instead of sending it, keeping its card in view', async () => {
    const app = await readFile(new URL('../assets/app.js', import.meta.url), 'utf8')
    assert.match(app, /const shell = parseShell\(text\)/)
    assert.match(
      app,
      /if \(!joining\) apply\(beginShell\(state\)\)\s*pinned = true\s*refs\.transcript\.scrollTop = refs\.transcript\.scrollHeight/,
    )
  })

  it('switches tabs on a shared axis: out fades and drifts, then in slides a little on top', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    /** @param {string} selector */
    const rule = (selector) =>
      /** @type {RegExpMatchArray} */ (
        css.match(new RegExp(`${selector.replace(/[.[\]()':]/g, '\\$&')} \\{([^}]*)\\}`))
      )[1] ?? ''
    for (const [selector, name] of /** @type {Array<[string, string]>} */ ([
      ["[data-tab-motion='next'] .sheet.page:not(.closing)", 'axis-in-right'],
      ["[data-tab-motion='next'] .sheet.page.closing", 'axis-out-left'],
      ["[data-tab-motion='prev'] .sheet.page:not(.closing)", 'axis-in-left'],
      ["[data-tab-motion='prev'] .sheet.page.closing", 'axis-out-right'],
    ])) {
      assert.match(
        rule(selector),
        new RegExp(`animation: ${name} var\\(--tab-slide\\) var\\(--ease-standard\\) both`),
      )
    }
    /** @param {string} name */
    const frames = (name) =>
      /** @type {RegExpMatchArray} */ (
        css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))
      )[1] ?? ''
    assert.match(frames('axis-in-right'), /translateX\(var\(--tab-shift\)\)/)
    assert.match(frames('axis-in-left'), /translateX\(calc\(-1 \* var\(--tab-shift\)\)\)/)
    assert.match(frames('axis-out-left'), /translateX\(calc\(-1 \* var\(--tab-shift\)\)\)/)
    assert.match(frames('axis-out-right'), /translateX\(var\(--tab-shift\)\)/)
    for (const name of ['axis-in-right', 'axis-in-left', 'axis-out-left', 'axis-out-right']) {
      const properties = [...frames(name).matchAll(/([a-z-]+):/g)].map((match) => match[1])
      assert.deepEqual(
        [...new Set(properties)].sort(),
        ['opacity', 'transform'],
        `${name} moves only what the compositor moves alone`,
      )
    }
    assert.match(frames('axis-in-right'), /30% \{\s*opacity: 0;/, 'in waits for out to fade')
    assert.match(frames('axis-out-left'), /30%,\s*100% \{\s*opacity: 0;/, 'out is gone by 30%')
    const tokens = await readFile(new URL('../assets/styles/tokens.css', import.meta.url), 'utf8')
    assert.match(tokens, /--tab-slide: 300ms; \/\* render\.js TAB_SLIDE_MS \*\//)
    assert.match(tokens, /--tab-shift: 1\.875rem;/)
    assert.doesNotMatch(tokens, /--tab-gap/)
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(render, /tabDirection\(refs\.shownTab\.value, tab\)/)
    assert.doesNotMatch(render, /borderRadius|TAB_SLIDE_MS\)/, 'no corner morph, default exits')
    assert.match(
      render,
      /const content = view === 'home' \? refs\.greetingEl\.parentElement : refs\.transcript/,
      'the chat card stays; its content fades on the same axis',
    )
  })

  it('never lets the home screen show through when switching page to page', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    /** @param {string} selector */
    const rule = (selector) =>
      /** @type {RegExpMatchArray} */ (
        css.match(new RegExp(`${selector.replace(/[.[\]()':=]/g, '\\$&')} \\{([^}]*)\\}`))
      )[1] ?? ''
    assert.match(
      rule("[data-tab-span='pages'][data-tab-motion='next'] .sheet.page.closing"),
      /animation: none/,
      'the page beneath stays solid while the next covers it',
    )
    assert.match(
      rule("[data-tab-span='pages'][data-tab-motion='next'] .sheet.page:not(.closing)"),
      /animation: axis-cover-right var\(--tab-slide\) var\(--ease-standard\) both/,
    )
    assert.match(
      rule("[data-tab-span='pages'][data-tab-motion='prev'] .sheet.page:not(.closing)"),
      /animation: axis-under-left var\(--tab-slide\) var\(--ease-standard\) both/,
    )
    /** @param {string} name */
    const frames = (name) =>
      /** @type {RegExpMatchArray} */ (
        css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))
      )[1] ?? ''
    assert.match(
      frames('axis-cover-right'),
      /50% \{\s*opacity: 1;/,
      'solid by 150ms, before the page beneath goes at 200ms',
    )
    assert.doesNotMatch(frames('axis-under-left'), /opacity/, 'the page uncovered is solid at once')
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /setAttribute\(\s*'data-tab-span',\s*tab !== 'chat' && from !== 'chat' \? 'pages' : 'chat',?\s*\)/,
    )
  })

  it('keeps the search field at the bottom of its page, under the results', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(
      render,
      /'sheet-panel search-panel',\s*pickBar,\s*searchResults,\s*el\('div', 'search-head'/,
    )
  })

  it('pops long-press and delete menus as a sheet like the usage sheet', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(render, /el\('div', 'sheet-panel flyout action-sheet card-menu'\)/)
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    assert.doesNotMatch(css, /\.sheet-panel\.card-menu \{/, 'no floating card of its own')
    assert.doesNotMatch(css, /\.card-menu::before/, 'keeps the drag handle')
    const title = /** @type {RegExpMatchArray} */ (
      css.match(/\.card-menu \.action-title \{([^}]*)\}/)
    )
    assert.match(title[1] ?? '', /text-align: center/, 'headed like the usage sheet')
    const buttons = /** @type {RegExpMatchArray} */ (
      css.match(/\.card-menu \.action-row > button \{([^}]*)\}/)
    )
    assert.match(buttons[1] ?? '', /border-radius: var\(--radius-full\)/, 'pill buttons')
  })

  it('greets in a regular-weight serif, the one serif on screen', async () => {
    const css = await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    const greeting = /** @type {RegExpMatchArray} */ (css.match(/\.greeting \{([^}]*)\}/))
    assert.match(greeting[1] ?? '', /font-family: var\(--font-serif\)/)
    assert.match(greeting[1] ?? '', /font-weight: var\(--font-normal\)/)
    assert.equal(css.split('var(--font-serif)').length, 2, 'nothing else wears the serif')
  })
})

describe('the floating header', () => {
  const css = async (/** @type {string} */ name) =>
    (await readFile(new URL(`../assets/styles/${name}`, import.meta.url), 'utf8')).replace(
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
    assert.match(tokens, /--header-h: calc\(3\.75rem \+ var\(--inset-top\)\)/)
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

  it('decides the card look once in tokens, its colors from the theme', async () => {
    const tokens = await css('tokens.css')
    for (const token of ['--screen: rgb(var(--screen-tint));', '--screen-radius: 1.75rem;']) {
      assert.ok(tokens.includes(token), `the card must keep ${token}`)
      assert.equal(tokens.split(token.split(':')[0] + ':').length, 2, `${token} declared once`)
    }
  })

  it('floats bare on the background: no bar, nothing to raise — the card clips below it', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.match(render, /'app-header'/, 'the header wears no surface')
    const app = await css('app.css')
    assert.doesNotMatch(block(app, /\.app-header \{([^}]*)\}/), /background/, 'nothing at rest')
    assert.doesNotMatch(app, /\.surface\.bar/, 'the bar surface is gone with the raised state')
    assert.doesNotMatch(app, /\.raised/, 'no raised state: nothing ever scrolls under the header')
  })

  it('decides the floating chrome shape once in tokens, its colors from the theme', async () => {
    const tokens = await css('tokens.css')
    for (const token of [
      '--surface-alpha: 99%;',
      '--surface-line-width: 1px;',
      '--surface-shadow: 45%;',
      '--surface-shadow-size: 20px;',
    ]) {
      assert.ok(tokens.includes(token), `the surface must keep ${token}`)
      assert.equal(tokens.split(token.split(':')[0] + ':').length, 2, `${token} declared once`)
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

  it('is worn by the chat box alone; the header floats bare', async () => {
    const render = await readFile(new URL('../assets/render.js', import.meta.url), 'utf8')
    assert.doesNotMatch(render, /app-header surface/)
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
    const material = block(app, /\.composer-shell,\s*\.text-pick-panel \{([^}]*)\}/)
    assert.match(material, /--surface-tint: var\(--composer-tint\);/, 'a clear step above the card')
    assert.doesNotMatch(
      material,
      /--surface-alpha/,
      'the box keeps the surface opacity, the one the flyout tops fade to: no menu is ever more see-through than the box',
    )
    assert.match(material, /--surface-shadow: 0%;/, 'no glow all around: it read as heavy')
    assert.match(
      block(app, /\.composer-shell\.surface,\s*\.text-pick-panel\.surface \{([^}]*)\}/),
      /box-shadow: 0 4px 8px -4px rgb\(0 0 0 \/ 0\.5\);/,
      'a light shadow only under the bottom edge',
    )
    assert.match(
      block(app, /\.composer \.round\.ghost \{([^}]*)\}/),
      /background: var\(--accent\)/,
      'the + button stands out of the box',
    )
  })

  it('veils the chat running on under the chat box most of the way, then dissolves it into the tab bar', async () => {
    const tokens = await css('tokens.css')
    assert.match(tokens, /--composer-veil: 75%;/)
    assert.doesNotMatch(tokens, /--composer-dim/, 'no black dimming: the veil is the card')
    const app = await css('app.css')
    const veil = block(app, /\.chat > \.composer,\s*\.chat > \.text-pick-strip \{([^}]*)\}/)
    assert.match(
      veil,
      /background: linear-gradient\( rgb\(var\(--screen-tint\) \/ 0%\), rgb\(var\(--screen-tint\) \/ var\(--composer-veil\)\) 40%, rgb\(var\(--screen-tint\)\) \);/,
      'the composer and the copy strip share one veil, opaque where the tab bar begins',
    )
  })

  it('turns the chat box into the copy strip at the same size and shape', async () => {
    const app = await css('app.css')
    const round = block(app, /\.text-pick-round \{([^}]*)\}/)
    assert.match(round, /width: var\(--tap\)/, 'as wide as the chat box buttons')
    assert.match(round, /height: var\(--tap\)/, 'as tall as the chat box buttons')
    assert.match(block(app, /\.text-pick-ask \{([^}]*)\}/), /height: var\(--tap\)/)
    const panel = block(app, /\} \.text-pick-panel \{([^}]*)\}/)
    assert.match(panel, /padding: var\(--space-2\)/, 'the compact chat box padding')
    assert.match(panel, /border-radius: 1\.75rem/, 'the chat box radius')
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

  it('scrolls inside the card: a small pad below its clipped top edge, room over the chat box', async () => {
    const transcript = block(
      await css('app.css'),
      /\.transcript \{ flex: 1; min-height: 0; overflow-y: auto;([^}]*)\}/,
    )
    assert.match(
      transcript,
      /padding: var\(--space-5\) var\(--space-4\) calc\(var\(--composer-h, 0px\) \+ var\(--space-6\)\)/,
    )
  })

  it('centres home inside its card, which already starts below the header', async () => {
    const app = await css('app.css')
    assert.doesNotMatch(
      app,
      /\.home \{[^}]*padding-top/,
      'home needs no pad: the card starts below the header',
    )
  })

  it('stands in for the header while the error banner shows', async () => {
    const app = await css('app.css')
    assert.match(
      block(app, /\.banner:not\(\.hidden\) \{([^}]*)\}/),
      /margin-top: var\(--header-h\)/,
    )
    assert.match(
      block(app, /\.banner:not\(\.hidden\) ~ :is\(\.home, \.chat\) \{([^}]*)\}/),
      /margin-top: 0/,
      'the card starts right under the banner, never a header-height below it',
    )
  })
})

describe('the photo preview dismissal', () => {
  it('eases the fading layers on release and follows the finger 1:1 while dragging', async () => {
    const css = (
      await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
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
      await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    assert.match(css, /\.preview\.bare \.preview-head, \.preview\.bare::after \{ opacity: 0; \}/)
  })
  it('a tap never moves or resizes the photo: only what lies over it fades', async () => {
    const css = (
      await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    for (const [, selector] of css.matchAll(/([^{}]*\.bare[^{}]*)\{/g)) {
      assert.doesNotMatch(
        selector ?? '',
        /photo|track|slide|::before/,
        `bare must leave ${selector} alone`,
      )
    }
    const shell = await readFile(
      new URL('../java/src/dev/pirc/shell/MainActivity.java', import.meta.url),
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
    const tokensUrl = new URL('../assets/styles/tokens.css', import.meta.url)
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
    const render = await read('../assets/render.js')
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
    const tokens = await read('../assets/styles/tokens.css')
    assert.match(tokens, /--flyout-alpha-bottom: 100%;/)
    assert.match(
      tokens,
      /--flyout-alpha-top: var\(--surface-alpha\);/,
      'no point of a flyout shows more of the background than the chat box does',
    )
    const app = await read('../assets/styles/app.css')
    const rule = app.match(/\.sheet-panel\.flyout \{([^}]*)\}/)?.[1] ?? ''
    assert.match(
      rule,
      /background: linear-gradient\( to top, rgb\(var\(--surface-tint\) \/ var\(--flyout-alpha-bottom\)\)[^;]*rgb\(var\(--surface-tint\) \/ var\(--flyout-alpha-top\)\) ?\);/,
      'a gradient from rgb channels: color-mix() silently fails on this WebView',
    )
  })

  it('is what the model switcher flies out on; long-press menus float as a card', async () => {
    const render = await read('../assets/render.js')
    assert.ok(!render.includes("'sheet-panel action-sheet flyout'"), 'menus are cards now')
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
    const render = await read('../assets/render.js')
    assert.doesNotMatch(render, /modelClose/, 'the model switcher has no ×')
    assert.doesNotMatch(render, /'closes'/, 'the + never turns into a ×: it reads as stop')
    assert.doesNotMatch(
      render,
      /'Cancel new folder', icon\('x'\)/,
      'naming a folder backs out with ‹',
    )
  })

  it('fly out from the bottom on the flyout surface, the + menu and the folder picker too', async () => {
    const render = await read('../assets/render.js')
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
      await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    for (const part of ['.round.ghost', 'textarea', '.round.mic', '.round.send']) {
      const rule =
        app.match(
          new RegExp(`\\.composer\\.compact ${part.replace('.', '\\.')} \\{([^}]*)\\}`),
        )?.[1] ?? ''
      assert.match(rule, /grid-area: 1 \//, `${part} must sit on grid row 1`)
    }
  })
})

describe('the recording mic', () => {
  it('turns red while it records: the one sign that the phone is listening', async () => {
    const app = (
      await readFile(new URL('../assets/styles/app.css', import.meta.url), 'utf8')
    ).replace(/\s+/g, ' ')
    const rule = app.match(/\.round\.mic\.recording \{([^}]*)\}/)?.[1] ?? ''
    assert.match(rule, /background: var\(--destructive-subtle\)/)
    assert.match(rule, /color: var\(--destructive\)/)
  })
})

describe('returning to the app', () => {
  const source = (/** @type {string} */ path) =>
    readFile(new URL(`../assets/${path}`, import.meta.url), 'utf8')

  it('keeps the remembered chat id under one shared key in platform.js', async () => {
    assert.match(await source('platform.js'), /export const LAST_CHAT_KEY = 'pirc-open-chat'/)
  })

  it('remembers the chat when the page opens an existing one', async () => {
    const api = await source('api.js')
    assert.match(api, /const rememberChat = /)
    assert.match(
      api,
      /export const openSession = \(cwd, id = null\) => \{\s*if \(id !== null\) rememberChat\(id\)/,
    )
  })

  it('remembers the chat when the page creates a new one', async () => {
    const api = await source('api.js')
    assert.match(
      api,
      /const created = await backendOf\(\)\.create\(cwd, choice\)\s*rememberChat\(created\.id\)/,
    )
  })

  it('forgets it when the view goes home, so a cold boot lands where the app was', async () => {
    const shell = await source('shell.js')
    assert.match(shell, /attributeFilter: \['hidden'\]/)
    assert.match(shell, /removeItem\(LAST_CHAT_KEY\)/)
  })

  it('reopens the remembered chat only when launch.js says so, under a restore marker scripts can assert', async () => {
    const shell = await source('shell.js')
    assert.match(shell, /launchPlan\(kind, \{/)
    assert.match(shell, /const kind = shellBridge\.launchKind\(\)/)
    assert.match(shell, /openChat\(plan\.chat, 'restore'\)/)
    assert.match(shell, /`\$\{why\} open /)
    assert.match(shell, /`\$\{why\} gave up: /)
  })

  it('counts a launch as resumed exactly when Android hands the activity its saved state', async () => {
    const java = await readFile(
      new URL('../java/src/dev/pirc/shell/MainActivity.java', import.meta.url),
      'utf8',
    )
    assert.match(java, /recreated = savedInstanceState != null;/)
    assert.match(java, /return recreated \? "resumed" : "fresh";/)
  })

  it('saves the draft each time the page is hidden, for a resumed launch to put back', async () => {
    const shell = await source('shell.js')
    assert.match(shell, /visibilityState !== 'hidden'/)
    assert.match(shell, /setItem\(DRAFT_KEY, /)
  })

  it('lets a navigation request win over the pending restore', async () => {
    const shell = await source('shell.js')
    assert.match(
      shell,
      /consumeNav: \(\/\*\* @type \{string\} \*\/ value\) => \{\s*cancelRestore\(\)/,
    )
  })
})

describe('waiting on the laptop', () => {
  const source = (/** @type {string} */ path) =>
    readFile(new URL(`../assets/${path}`, import.meta.url), 'utf8')

  it('shows the π mark for every wait, never words or placeholder shapes', async () => {
    const render = await source('render.js')
    assert.match(render, /nodes\.push\(waitMark\('page', 'Loading chat'\)\)/)
    assert.match(render, /waitMark\('row', 'Searching'\)/)
    assert.match(render, /waitMark\('row', 'Loading chats'\)/)
    assert.match(render, /waitMark\('inline', 'Applying'\)/)
    for (const words of ['Loading chat…', 'Searching…', 'Loading chats…']) {
      assert.ok(!render.includes(words), `no "${words}" on screen`)
    }
    assert.ok(!render.includes('skeleton('), 'no placeholder shapes')
  })

  it('sweeps its light only for people who allow motion, and fades it in after a grace', async () => {
    const css = await source('shell.css')
    assert.match(css, /animation: waiting-in var\(--dur-enter\) var\(--ease-enter\) 0\.25s both;/)
    assert.match(css, /animation-delay: calc\(var\(--turn\) \* 110ms\);/)
    assert.match(
      css,
      /@media \(prefers-reduced-motion: reduce\) \{\n  \.wait-mark rect \{\n    animation: none;/,
    )
  })
})

describe('the sideways gestures', () => {
  const source = (/** @type {string} */ path) =>
    readFile(new URL(`../assets/${path}`, import.meta.url), 'utf8')

  it('switches tabs only by their buttons; no swipe navigates chat, search or trash', async () => {
    const app = await source('app.js')
    assert.doesNotMatch(app, /swipeDirection|tabAfter/)
    assert.match(app, /refs\.tabChat\.addEventListener\('click', \(\) => goToTab\('chat'\)\)/)
    assert.match(app, /refs\.tabSearch\.addEventListener\('click', \(\) => goToTab\('sessions'\)\)/)
    assert.match(app, /refs\.tabTrash\.addEventListener\('click', \(\) => goToTab\('trash'\)\)/)
  })

  it('opens the drawer only from a touch on the left half of the screen or the composer', async () => {
    const app = await source('app.js')
    assert.match(app, /drawerDragOn\(event\.target, touch\.clientX\)/)
    assert.match(app, /innerWidth \/ 2/)
    assert.match(app, /refs\.composer\.contains\(/)
  })

  it('still drags the open drawer closed from wherever it shows', async () => {
    const app = await source('app.js')
    assert.match(app, /if \(state\.drawerOpen\) return 'open'/)
  })
})
