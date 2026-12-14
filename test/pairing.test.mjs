import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { CLIENT_COOKIE, loadPairing, loadToolsToken } from '../src/pairing.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'pichat-pairing-spec-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const APP = 'a'.repeat(64)
const ROGUE = 'b'.repeat(64)
let dirs = 0

/**
 * A pairing over a fresh file, with a clock and code source the spec drives.
 *
 * @param {{ codes?: string[], toolsToken?: string }} [options]
 */
const setup = async (options = {}) => {
  const file = join(scratch, `clients-${dirs++}.json`)
  const clock = { now: 1_000_000 }
  /** @type {string[]} */
  const notices = []
  /** @type {(string | undefined)[]} */
  const copies = []
  const codes = [...(options.codes ?? ['482913', '111111', '222222', '333333', '444444', '555555'])]
  const pairing = await loadPairing({
    file,
    notify: (text, copy) => {
      notices.push(text)
      copies.push(copy)
    },
    now: () => clock.now,
    newCode: () => codes.shift() ?? '000000',
    toolsToken: options.toolsToken,
  })
  return { pairing, file, clock, notices, copies }
}

/** @param {string} token @returns {{ headers: Record<string, string> }} a request carrying the app's cookie */
const withCookie = (token) => ({ headers: { cookie: `theme=dark; ${CLIENT_COOKIE}=${token}` } })

describe('pairing', () => {
  it('trusts no caller before anything is paired', async () => {
    const { pairing } = await setup()
    assert.equal(pairing.authorized(withCookie(APP)), false)
    assert.equal(pairing.authorized({ headers: {} }), false)
  })

  it('sends a one-time code as a notification when the app asks to pair', async () => {
    const { pairing, notices } = await setup()
    assert.deepEqual(pairing.requestCode(), { ok: true })
    assert.equal(notices.length, 1)
    assert.match(notices[0] ?? '', /482 913/)
  })

  it('offers the code on the notification, unspaced, for its Copy button', async () => {
    const { pairing, copies } = await setup()
    pairing.requestCode()
    assert.deepEqual(copies, ['482913'])
  })

  it("pairs the app's secret with the right code, and trusts it from then on", async () => {
    const { pairing } = await setup()
    pairing.requestCode()
    assert.deepEqual(await pairing.pair(APP, '482913'), { ok: true })
    assert.equal(pairing.authorized(withCookie(APP)), true)
    assert.equal(pairing.authorized({ headers: { authorization: `Bearer ${APP}` } }), true)
    assert.equal(pairing.authorized(withCookie(ROGUE)), false)
  })

  it('keeps only a hash of the secret, in a file readable by its owner alone', async () => {
    const { pairing, file } = await setup()
    pairing.requestCode()
    await pairing.pair(APP, '482913')
    assert.equal(readFileSync(file, 'utf8').includes(APP), false)
    assert.equal(statSync(file).mode & 0o777, 0o600)
  })

  it('remembers paired apps across restarts', async () => {
    const { pairing, file } = await setup()
    pairing.requestCode()
    await pairing.pair(APP, '482913')
    const restarted = await loadPairing({
      file,
      notify: () => {},
      now: () => 0,
      newCode: () => '0',
    })
    assert.equal(restarted.authorized(withCookie(APP)), true)
  })

  it('burns a code on a wrong guess, so the right code no longer works', async () => {
    const { pairing } = await setup()
    pairing.requestCode()
    assert.deepEqual(await pairing.pair(ROGUE, '000000'), { ok: false, reason: 'wrong' })
    assert.deepEqual(await pairing.pair(APP, '482913'), { ok: false, reason: 'expired' })
    assert.equal(pairing.authorized(withCookie(ROGUE)), false)
  })

  it('lets a code expire after five minutes', async () => {
    const { pairing, clock } = await setup()
    pairing.requestCode()
    clock.now += 5 * 60_000 + 1
    assert.deepEqual(await pairing.pair(APP, '482913'), { ok: false, reason: 'expired' })
  })

  it('sends a new code right after a wrong one burned the last', async () => {
    const { pairing, notices } = await setup()
    pairing.requestCode()
    await pairing.pair(ROGUE, '000000')
    assert.deepEqual(pairing.requestCode(), { ok: true })
    assert.equal(notices.length, 2)
  })

  it('sends at most one code every ten seconds while one is waiting', async () => {
    const { pairing, clock, notices } = await setup()
    pairing.requestCode()
    assert.deepEqual(pairing.requestCode(), { ok: false, reason: 'wait' })
    clock.now += 10_000
    assert.deepEqual(pairing.requestCode(), { ok: true })
    assert.equal(notices.length, 2)
  })

  it('locks pairing after five wrong codes in a row and says so in a notification', async () => {
    const { pairing, clock, notices } = await setup()
    for (let i = 0; i < 5; i++) {
      pairing.requestCode()
      await pairing.pair(ROGUE, '999999')
      clock.now += 10_000
    }
    assert.deepEqual(pairing.requestCode(), { ok: false, reason: 'locked' })
    assert.deepEqual(await pairing.pair(APP, '555555'), { ok: false, reason: 'locked' })
    assert.match(notices.at(-1) ?? '', /locked/)
  })

  it('refuses a secret too weak to be the app’s', async () => {
    const { pairing } = await setup()
    pairing.requestCode()
    assert.deepEqual(await pairing.pair('short', '482913'), { ok: false, reason: 'no-secret' })
  })

  it("trusts the dev tools' token without pairing", async () => {
    const tools = 'c'.repeat(64)
    const { pairing } = await setup({ toolsToken: tools })
    assert.equal(pairing.authorized({ headers: { authorization: `Bearer ${tools}` } }), true)
  })
})

describe("the dev tools' token", () => {
  it('is created once, readable only by its owner, and reused', async () => {
    const file = join(scratch, 'tools-token')
    const first = await loadToolsToken(file)
    assert.match(first, /^[0-9a-f]{64}$/)
    assert.equal(await loadToolsToken(file), first)
    assert.equal(statSync(file).mode & 0o777, 0o600)
  })
})
