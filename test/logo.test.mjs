import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { LOGO_PATH } from '../public/icons.js'

const read = (/** @type {string} */ path) =>
  readFile(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the pi mark', () => {
  it('is the 4×4 pixel-grid pi drawn as one even-odd path', () => {
    assert.equal(LOGO_PATH, 'M0 0h3v2H2v1H1v1H0zM1 1v1h1V1zM3 2h1v2H3z')
  })

  it('is what the launcher icon draws, even-odd so the hole stays open', async () => {
    const drawable = await read('java/res/drawable/ic_launcher_foreground.xml')
    assert.ok(drawable.includes(`android:pathData="${LOGO_PATH}"`))
    assert.match(drawable, /android:fillType="evenOdd"/)
  })

  it('is the favicon the web shell links', async () => {
    assert.match(await read('public/index.html'), /<link rel="icon" href="icon\.svg"/)
    const svg = await read('public/icon.svg')
    assert.ok(svg.includes(`d="${LOGO_PATH}"`))
    assert.match(svg, /fill-rule="evenodd"/)
  })
})
