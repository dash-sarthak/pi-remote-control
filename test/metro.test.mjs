import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

const tokens = await readFile(new URL('../public/styles/tokens.css', import.meta.url), 'utf8')
const appCss = await readFile(new URL('../public/styles/app.css', import.meta.url), 'utf8')
const renderJs = await readFile(new URL('../public/render.js', import.meta.url), 'utf8')
const stateJs = await readFile(new URL('../public/state.js', import.meta.url), 'utf8')
const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8')

describe('the metro design tokens', () => {
  it('defines a display tier for panorama-scale headlines', () => {
    assert.match(tokens, /--text-display: 4\.5rem;/)
    assert.match(tokens, /--font-display: 200;/)
  })

  it('sets the type in Nunito and the code in Cascadia Code, both vendored', async () => {
    assert.match(tokens, /--font-sans:\s*'Nunito Variable'/)
    assert.match(tokens, /--font-mono: 'Cascadia Code Variable'/)
    assert.doesNotMatch(tokens, /Inter|JetBrains/)
    const { access } = await import('node:fs/promises')
    await access(new URL('../public/vendor/fonts/nunito-variable-latin.woff2', import.meta.url))
    await access(
      new URL('../public/vendor/fonts/cascadia-code-variable-latin.woff2', import.meta.url),
    )
  })
})

describe('the home screen in the metro language', () => {
  it('shows the bare pi mark above the greeting: no ring, no glow', () => {
    assert.doesNotMatch(renderJs, /halo/, 'the home hero must not build a halo')
    assert.doesNotMatch(appCss, /\.halo/)
    assert.doesNotMatch(tokens, /--voice/)
  })

  it('sets the greeting in the display tier, left-aligned', () => {
    assert.match(appCss, /\.greeting \{[^}]*font-size: var\(--text-display\)/)
    assert.match(appCss, /\.greeting \{[^}]*font-weight: var\(--font-display\)/)
    assert.match(appCss, /\.greeting \{[^}]*text-align: left/)
  })

  it('lets the greeting stand alone, with no voice line under it', () => {
    assert.doesNotMatch(renderJs, /greeting-ask/)
    assert.doesNotMatch(appCss, /\.greeting-ask/)
    assert.doesNotMatch(tokens, /--font-light/)
  })
})

describe('the chat screen in the metro language', () => {
  it('crowns the chat screen with its name as a fixed cropped display headline', () => {
    assert.match(renderJs, /el\('h2', 'chat-head', ''\)/)
    assert.match(renderJs, /refs\.chatHead\.textContent = heading\.title/)
    assert.match(tokens, /--text-headline: 4\.25rem;/)
    assert.match(appCss, /\.chat-head \{[^}]*font-size: var\(--text-headline\)/)
    assert.match(appCss, /\.chat-head \{[^}]*font-weight: var\(--font-display\)/)
    assert.match(appCss, /\.chat-head \{[^}]*white-space: nowrap/)
    assert.match(appCss, /\.chat-head \{[^}]*overflow: hidden/)
  })

  it('follows a rename in place, without rebuilding the transcript', () => {
    assert.doesNotMatch(stateJs, /title: headerText/)
    assert.doesNotMatch(stateJs, /previous\.title === next\.title/)
  })

  it('labels each speaker in small uppercase type, in CSS so picking and copy never see it', () => {
    assert.match(appCss, /\.message\.user:not\(\.queued\)::before \{\s*content: 'you';/)
    assert.match(appCss, /\.group-start\.message\.assistant::before,/)
    assert.doesNotMatch(renderJs, /speaker/)
  })

  it("sets your message on the v1 surface, the chat box's material, so it has dimension of its own", () => {
    assert.match(renderJs, /'message user surface'/)
    assert.match(
      appCss,
      /\.surface \{[^}]*background: rgb\(var\(--surface-tint\) \/ var\(--surface-alpha\)\)/,
    )
    assert.match(appCss, /\.message\.user \{[^}]*padding: var\(--space-3\)/)
    assert.doesNotMatch(appCss, /--chat-user-bubble/)
    assert.doesNotMatch(tokens, /--chat-user-bubble/)
  })

  it('marks your messages with a zinc rule down their right edge', () => {
    assert.match(tokens, /--you-rule: #3f3f46;/)
    assert.match(appCss, /\.message\.user \{[^}]*border-right: 2px solid var\(--you-rule\)/)
    assert.doesNotMatch(appCss, /\.message\.user \{[^}]*border-left/)
  })

  it('drops the bar in a chat; the headline and its pivot row stand alone, no buttons', () => {
    assert.match(renderJs, /refs\.header\.hidden = inChat/)
    assert.doesNotMatch(renderJs, /topButtons|chat-top-buttons|usageButton|menuUsage/)
    assert.doesNotMatch(appCss, /chat-top-buttons|usage-button/)
    assert.match(renderJs, /el\('div', 'chat-top', chatHead, pivotRow\)/)
    assert.match(tokens, /--chat-top-h:/)
    assert.match(appCss, /\.chat-top \{[^}]*position: absolute/)
    assert.doesNotMatch(appCss, /chat-top-name/)
    assert.match(appCss, /\.transcript \{[^}]*padding: calc\(var\(--chat-top-h\)/)
    assert.doesNotMatch(appCss, /chat-open/)
  })

  it('separates the top from the chat the metro way: solid black and a hard edge, no fade, line or shadow', () => {
    const top = /\.chat-top \{([^}]*)\}/.exec(appCss)?.[1] ?? ''
    assert.match(top, /background: var\(--background\)/)
    assert.doesNotMatch(top, /gradient|border(-bottom)?:|box-shadow/)
  })

  it('leaves a gutter of black under the pivots deeper than a clipped text line, so it never crowds the names', () => {
    assert.match(tokens, /--chat-top-h: calc\(var\(--inset-top\) \+ 9\.25rem\);/)
  })

  it('names the pivots under the headline in thin lowercase type, the current one lit', () => {
    assert.match(renderJs, /PIVOTS\.map\(/)
    assert.match(appCss, /\.pivot-row \{[^}]*font-weight: var\(--font-pivot\)/)
    assert.match(appCss, /\.pivot-name\.on \{[^}]*color: var\(--foreground\)/)
    assert.match(tokens, /--font-pivot: 300;/)
  })

  it('rotates the pivot names like Windows Phone: the current one slides to the left edge', () => {
    assert.match(renderJs, /const PIVOT_COPIES = 3/)
    assert.match(renderJs, /'pivot-strip'/)
    assert.match(renderJs, /headerSteps\(/)
    assert.match(renderJs, /setAttribute\('aria-hidden', 'true'\)/)
    assert.match(appCss, /\.pivot-strip \{[^}]*transition: translate var\(--dur-pivot\)/)
    assert.match(appCss, /\.pivot-row \{[^}]*margin: 0 calc\(-1 \* var\(--chat-gutter\)\)/)
    assert.doesNotMatch(appCss, /\.pivot-strip \{[^}]*\btransform:/)
  })

  it('shows at most the four names at rest, none half-visible: the gap spreads them across the row', () => {
    assert.match(appCss, /\.pivot-strip \{[^}]*gap: var\(--pivot-gap, var\(--space-6\)\)/)
    assert.match(renderJs, /pivotGap\(/)
    assert.match(renderJs, /--pivot-gap/)
  })

  it('slides the pages with one translate, compositor-only; the composer rides in the chat page', () => {
    assert.match(
      appCss,
      /\.pivot-pages \{[^}]*translate: calc\(var\(--pivot-index\) \* -100% \+ var\(--pivot-drag, 0px\)\)/,
    )
    assert.match(appCss, /\.pivot-pages \{[^}]*transition: translate/)
    assert.match(renderJs, /const chatPage = el\('div', 'chat-page', transcript\)/)
    assert.match(renderJs, /inChat \? refs\.chatPage : refs\.homePane/)
  })

  it('moves between pivots by tap or swipe; the drawer keeps the rightward swipe on chat', () => {
    assert.match(appJs, /createPivotDrag\(\)/)
    assert.match(appJs, /swipeWays\(state\.pivot\)/)
    assert.match(appJs, /state\.pivot !== 'chat'\) return null/)
    assert.match(appJs, /refs\.pivotRow\.addEventListener\('click'/)
  })

  it('shows usage as a pivot page, no longer a sheet or a + menu tile', () => {
    assert.doesNotMatch(renderJs, /usageSheet|usage-panel flyout/)
    assert.match(renderJs, /'pivot-page usage-page'/)
    assert.doesNotMatch(stateJs, /usageOpen/)
  })
})

describe('the home-to-chat transition', () => {
  it('keeps the home pane mounted to scroll up and away as a chat takes its place', () => {
    assert.match(renderJs, /'leaving'/, 'the home pane must stay mounted while it scrolls away')
    assert.match(
      appCss,
      /\.home\.leaving \{[^}]*animation: canvas-out var\(--dur-canvas\) var\(--ease-standard\)/,
    )
    assert.match(appCss, /@keyframes canvas-out \{\s*to \{\s*transform: translateY\(-100%\);/)
    assert.match(
      appCss,
      /@keyframes canvas-out \{\s*to \{[^}]*opacity: 0;/,
      'the outgoing page fades as it scrolls, so it never fights the header text',
    )
  })

  it('raises the chat from below on the same clock, one page of canvas', () => {
    assert.match(tokens, /--dur-canvas: 450ms;/)
    assert.match(
      appCss,
      /\.transcript \{[^}]*animation: canvas-in var\(--dur-canvas\) var\(--ease-standard\)/,
    )
    assert.match(appCss, /@keyframes canvas-in \{\s*from \{\s*transform: translateY\(100%\);/)
  })
})

describe('the chat screen in the panorama look (lab board: panorama, chat)', () => {
  /** @param {string} selector a regex source for the rule's selector */
  const rule = (selector) =>
    new RegExp(`(?:^|\\n)${selector} \\{([^}]*)\\}`).exec(appCss)?.[1] ?? ''

  it('stands on pure black, the chat pane and everything inside it', () => {
    assert.match(tokens, /--canvas: #000;/)
    assert.match(
      appCss,
      /\n\.chat \{[^}]*--background: var\(--canvas\);[^}]*background: var\(--background\);/,
    )
  })

  it('sets the headline at the board scale and keeps a 24px gutter down both sides', () => {
    assert.match(tokens, /--text-headline: 4\.25rem;/)
    assert.match(tokens, /--chat-gutter: 1\.5rem;/)
    for (const selector of ['\\.chat-top', '\\.transcript', '\\.pivot-page']) {
      assert.match(rule(selector), /var\(--chat-gutter\)/, `${selector} keeps the gutter`)
    }
  })

  it('runs the composer edge to edge, its contents inset to the gutter', () => {
    assert.doesNotMatch(rule('\\.composer'), /margin|padding-left|padding-right/)
    assert.match(rule('\\.composer-shell'), /padding: var\(--space-2\) var\(--chat-gutter\)/)
  })

  it('reads light and airy: 17px, regular weight, 1.55 leading, a soft white', () => {
    assert.match(tokens, /--text-reading: 1\.0625rem;/)
    assert.match(tokens, /--font-reading: 400;/)
    assert.match(tokens, /--leading-reading: 1\.55;/)
    assert.match(tokens, /--reading-foreground: #ececec;/)
    const transcript = rule('\\.transcript')
    for (const part of [
      'font-size: var(--text-reading)',
      'font-weight: var(--font-reading)',
      'line-height: var(--leading-reading)',
      'color: var(--reading-foreground)',
    ]) {
      assert.ok(transcript.includes(part), `the transcript reads with ${part}`)
    }
  })

  it('reads as one message per reply: parts close together, a big gap only between speakers', () => {
    assert.match(rule('\\.transcript'), /gap: 0\.5rem/)
    assert.match(appCss, /\.group-start \{[^}]*margin-top: 0\.875rem/)
    assert.match(appCss, /\.transcript > \.group-start:first-child \{\n\s*margin-top: 0/)
    assert.match(renderJs, /group-start/)
  })

  it('names speakers in widely spaced semibold capitals, one label heading each reply, tools included', () => {
    assert.match(tokens, /--speaker-dim: #626262;/)
    const labels = rule(
      '\\.message\\.user:not\\(\\.queued\\)::before,\\n\\.group-start\\.message\\.assistant::before,\\n\\.group-start\\.activity-wrap::before',
    )
    assert.match(labels, /letter-spacing: 0\.22em/)
    assert.match(labels, /font-weight: var\(--font-semibold\)/)
    assert.match(
      rule('\\.message\\.user:not\\(\\.queued\\)::before'),
      /color: var\(--speaker-dim\)/,
    )
    assert.doesNotMatch(appCss, /\n\.message\.assistant::before \{/)
  })

  it('marks pi in the cortana magenta with her ring; you stay dim', () => {
    assert.match(tokens, /--pi: #e3008c;/)
    assert.match(tokens, /--pi-ring: url\("data:image\/svg\+xml,[^"]*e3008c/)
    const pi = rule(
      '\\.group-start\\.activity-wrap::before,\\n\\.group-start\\.message\\.assistant::before',
    )
    assert.match(pi, /content: 'pi'/)
    assert.match(pi, /color: var\(--pi\)/)
    assert.match(pi, /background: var\(--pi-ring\)/)
  })

  it('sets code on a thin rule, monochrome, no box', () => {
    assert.match(tokens, /--rule: #2b2b2b;/)
    assert.match(tokens, /--code-foreground: #b9b9b9;/)
    const block = rule('\\.code-block')
    assert.match(block, /border-left: 1px solid var\(--rule\)/)
    assert.doesNotMatch(block, /border-radius|background:|\bborder:/)
    assert.match(rule('\\.message\\.assistant code'), /color: var\(--code-foreground\)/)
    assert.doesNotMatch(rule('\\.message\\.assistant code'), /background|border/)
    assert.doesNotMatch(appCss, /\.tok-keyword \{/)
  })

  it('shows tool activity as one dim mono line', () => {
    assert.match(tokens, /--tool-dim: #5d5d5d;/)
    const activity = rule('\\.activity')
    assert.match(activity, /font-family: var\(--font-mono\)/)
    assert.match(activity, /font-size: var\(--text-xs\)/)
    assert.match(activity, /color: var\(--tool-dim\)/)
    assert.doesNotMatch(rule('\\.steps'), /background|border:|border-radius/)
  })

  it('bares the chat box: a hairline, a light hint and plain glyphs, no box or circles', () => {
    assert.match(tokens, /--hairline: #262626;/)
    assert.match(tokens, /--hint: #565656;/)
    assert.match(renderJs, /el\(\s*'div',\s*'composer-shell',/)
    const shell = rule('\\.composer-shell')
    assert.match(shell, /border-top: 1px solid var\(--hairline\)/)
    assert.doesNotMatch(shell, /border-radius|background/)
    assert.match(rule('\\.composer textarea::placeholder'), /color: var\(--hint\)/)
    assert.match(rule('\\.composer-bar \\.round'), /background: none/)
    assert.match(renderJs, /button\('round send', 'Send', icon\('arrowUp'\)\)/)
    assert.match(renderJs, /'composer-bar', plus, textarea, sendButton/)
  })

  it('sets the buttons on the text line and moves the + out to the margin', () => {
    assert.match(rule('\\.composer textarea'), /padding: 0\.5rem 0/)
    const plus = rule('\\.composer-bar \\.ghost')
    assert.match(plus, /margin-left: -1\.25rem/)
    assert.match(plus, /margin-right: -0\.25rem/)
  })

  it('shows every photo in the chat as a small cropped square; a tap still opens it full screen', () => {
    assert.match(tokens, /--chat-photo: 5rem;/)
    const photo = rule('\\.photo-gallery \\.photo')
    for (const part of [
      'width: var(--chat-photo)',
      'height: var(--chat-photo)',
      'object-fit: cover',
    ]) {
      assert.ok(photo.includes(part), `chat photos are squares: ${part}`)
    }
    assert.doesNotMatch(appCss, /\.photo\.wide|\.photo:only-child|max-height: 16rem/)
    assert.doesNotMatch(renderJs, /'wide'/)
    assert.match(appJs, /openMessagePhoto\(/)
  })

  it('shows photos waiting in the chat box as squares too, cropped, square-cornered', () => {
    const chip = rule('\\.photo-chip \\.photo')
    assert.match(chip, /object-fit: cover/)
    assert.doesNotMatch(chip, /border-radius|border:/)
  })

  it('moves the model switch into the + menu, a row naming the current model', () => {
    assert.doesNotMatch(renderJs, /modelChip|model-chip/)
    assert.doesNotMatch(appCss, /\.model-chip/)
    assert.match(renderJs, /const menuModel = button\(\s*'tray-row model-row',\s*'Switch model'/)
    assert.match(renderJs, /refs\.menuModelLabel\.textContent = state\.model\?\.name/)
    assert.match(appJs, /refs\.menuModel\.addEventListener\('click'/)
  })
})
