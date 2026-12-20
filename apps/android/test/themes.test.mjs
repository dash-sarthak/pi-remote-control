import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'

const styles = new URL('../assets/styles/', import.meta.url)
const themes = new URL('themes/', styles)

/** @param {string} name a file under assets/styles/ */
const css = (name) => readFile(new URL(name, styles), 'utf8')

/** Every color token a theme must set, and the only tokens it may set. */
const CONTRACT = [
  '--frame',
  '--screen-tint',
  '--screen-line',
  '--surface-tint',
  '--surface-line',
  '--composer-tint',
  '--composer-line',
  '--shell-tint',
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--primary',
  '--primary-foreground',
  '--primary-subtle',
  '--primary-tint',
  '--link',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--destructive-subtle',
  '--diff-added',
  '--diff-added-subtle',
  '--diff-removed',
  '--diff-removed-subtle',
  '--shell-accent',
  '--shell-line',
  '--border',
  '--border-strong',
  '--ring',
  '--chat-user-bubble',
  '--chat-user-foreground',
  '--chat-tool',
  '--chat-tool-border',
  '--chat-tool-running',
  '--chat-tool-done',
  '--code-background',
  '--code-foreground',
  '--code-keyword',
  '--code-function',
  '--code-string',
  '--code-number',
  '--code-comment',
  '--pick',
  '--pick-end',
  '--pick-anchor',
].sort()

/** @returns {Promise<string[]>} the theme file names */
const themeFiles = async () => (await readdir(themes)).filter((name) => name.endsWith('.css'))

/**
 * @param {string} text a theme file
 * @param {string} token
 * @returns {string} the token's declared value
 */
const valueOf = (text, token) =>
  (text.match(new RegExp(`${token}: ([^;]+);`))?.[1] ?? '').replace(/\s*\/\*.*$/, '')

/**
 * @param {string} value a `#rrggbb` color or `r g b` channels
 * @returns {number} its red channel
 */
const red = (value) =>
  value.startsWith('#') ? Number.parseInt(value.slice(1, 3), 16) : Number(value.split(' ')[0])

/**
 * @param {string} text css
 * @returns {string[]} the hex and rgb() colors written in it, other than black or white
 */
const rawColors = (text) =>
  [...text.matchAll(/#[0-9a-f]{3,8}\b/gi), ...text.matchAll(/rgb\((?!var)(\d+ \d+ \d+)[^)]*\)/g)]
    .map((match) => match[1] ?? match[0])
    .filter((color) => !/^(#000|#fff|#000000|#ffffff|0 0 0|255 255 255)$/i.test(color))

describe('themes', () => {
  it('sets the theme in one place: the first line of tokens.css imports one theme file', async () => {
    const tokens = await css('tokens.css')
    const imported = tokens.match(/^@import url\('themes\/([a-z-]+\.css)'\);/)
    assert.ok(imported, 'tokens.css opens with the theme import')
    assert.ok((await themeFiles()).includes(imported[1] ?? ''), 'the imported theme exists')
    assert.equal(tokens.split('@import').length, 2, 'one theme at a time')
  })

  it('uses oxocarbon', async () => {
    assert.match(await css('tokens.css'), /^@import url\('themes\/oxocarbon\.css'\);/)
  })

  it('gives oxocarbon a muted blue as the accent: actions, focus and picks wear it', async () => {
    const text = await css('themes/oxocarbon.css')
    assert.equal(valueOf(text, '--primary'), '#6084c5', 'base09 toned 25% toward base00')
    assert.equal(valueOf(text, '--ring'), '#6084c5')
    assert.equal(valueOf(text, '--primary-tint'), '#181c22', 'a faint wash of it on the card')
    assert.equal(valueOf(text, '--primary-subtle'), '#222a39', 'DiffChange, a blue-tinted dark')
    assert.equal(valueOf(text, '--link'), '#78a9ff', 'links in the oxocarbon blue')
    assert.equal(valueOf(text, '--pick'), '#303e58', 'picked text: the accent at 40% on the card')
    assert.equal(valueOf(text, '--pick-end'), '#3c5074', 'the moving end: the accent at 55%')
    assert.equal(valueOf(text, '--pick-anchor'), '#6084c5', 'its underline: the accent')
    assert.equal(valueOf(text, '--chat-tool-running'), '#858585', 'the live row: a quiet grey')
  })

  it('has every theme set the whole color contract and nothing else', async () => {
    const names = await themeFiles()
    assert.ok(names.length >= 2, 'at least two themes to choose from')
    for (const name of names) {
      const text = await css(`themes/${name}`)
      const declared = [...text.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((match) => match[1])
      assert.deepEqual([...declared].sort(), CONTRACT, `${name} must declare exactly the contract`)
    }
  })

  it('keeps colors in the themes: tokens and the stylesheet write none of their own', async () => {
    for (const name of ['tokens.css', 'app.css']) {
      assert.deepEqual(rawColors(await css(name)), [], `${name} writes a color a theme should own`)
    }
  })

  it('sets every theme frame a little apart from its screen card, lighter or darker, but close', async () => {
    for (const name of await themeFiles()) {
      const text = await css(`themes/${name}`)
      const step = Math.abs(red(valueOf(text, '--frame')) - red(valueOf(text, '--screen-tint')))
      assert.ok(step >= 4, `${name}: the frame reads apart from the card`)
      assert.ok(step <= 12, `${name}: the frame stays close to the card`)
    }
  })

  it('draws modus-vivendi from the modus-vivendi palette', async () => {
    const text = await css('themes/modus-vivendi.css')
    const palette = new Set([
      ...['#000000', '#1e1e1e', '#ffffff', '#989898', '#c6daff', '#535353', '#303030', '#646464'],
      ...['#ff5f59', '#44bc44', '#2fafff', '#79a8ff', '#00bcff', '#feacd0', '#b6a0ff', '#6ae4b9'],
      ...['#3a0c14', '#00381f', '#4f1119', '#a0e0a0', '#ffbfbf', '#237f3f', '#5a5a5a', '#2f447f'],
      ...['#2f0c3f', '#0c0c0c'],
    ])
    const channels = (/** @type {string} */ rgb) =>
      `#${rgb
        .split(' ')
        .map((n) => Number(n).toString(16).padStart(2, '0'))
        .join('')}`
    for (const token of CONTRACT) {
      const value = valueOf(text, token)
      const color = /^\d+ \d+ \d+$/.test(value) ? channels(value) : value
      assert.ok(palette.has(color), `${token}: ${value} is not a modus-vivendi color`)
    }
  })

  it('keeps oxocarbon dark: a near-black card, raised chrome a step above it', async () => {
    const text = await css('themes/oxocarbon.css')
    assert.equal(valueOf(text, '--screen-tint'), '16 16 16')
    assert.equal(valueOf(text, '--frame'), '#080808', 'the top sits darker than the card')
    assert.equal(valueOf(text, '--surface-tint'), '24 24 24', 'pop-ups a step above the card')
    assert.equal(valueOf(text, '--composer-tint'), '24 24 24', 'the chat box like pop-ups')
    assert.equal(valueOf(text, '--secondary'), '#2a2a2a', 'pills a step above the chrome')
  })

  it('draws oxocarbon from the oxocarbon palette, greys from its base00-base01 blend', async () => {
    const text = await css('themes/oxocarbon.css')
    const palette = new Set([
      ...['#161616', '#262626', '#393939', '#525252', '#dde1e6', '#f2f4f8', '#ffffff'],
      ...['#08bdba', '#3ddbd9', '#78a9ff', '#ee5396', '#33b1ff', '#ff7eb6', '#42be65', '#be95ff'],
      ...['#82cfff', '#131313', '#adadad', '#122f2f', '#361c28'],
      ...['#6084c5', '#181c22', '#222a39', '#303e58', '#3c5074'],
    ])
    for (const token of CONTRACT) {
      const value = valueOf(text, token)
      const color = /^\d+ \d+ \d+$/.test(value)
        ? `#${value
            .split(' ')
            .map((n) => Number(n).toString(16).padStart(2, '0'))
            .join('')}`
        : value
      const blend = /^#([0-9a-f]{2})\1\1$/.test(color)
      assert.ok(palette.has(color) || blend, `${token}: ${value} is not an oxocarbon color`)
    }
  })
})
