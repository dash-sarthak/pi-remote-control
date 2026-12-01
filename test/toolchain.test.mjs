import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

import { seedProfile } from '../tools/visual/ff-shot.mjs'

const justfile = await readFile(new URL('../Justfile', import.meta.url), 'utf8')

/** Extract a recipe body by name; recipe bodies are indented lines.
 * @param {string} name recipe name as written in the Justfile.
 * @returns {string} the recipe's indented body lines. */
const recipe = (name) => {
  const match = justfile.match(new RegExp(`^${name}(?:[ \\t][^:]*)?:\\n((?:[ \\t]+.*\\n?)*)`, 'm'))
  assert.ok(match, `recipe ${name} must exist`)
  return match[1] ?? ''
}

describe('the firefox screenshot recipes', () => {
  it('shoot through the seeded-profile helper, never a bare firefox', () => {
    assert.doesNotMatch(justfile, /firefox --headless/, 'bare firefox must not appear')
    assert.match(recipe('shot'), /tools\/visual\/ff-shot\.mjs/)
    assert.match(recipe('visual'), /tools\/visual\/ff-shot\.mjs/)
  })

  it('seed every firefox profile so glean never initializes telemetry', async () => {
    const dir = await seedProfile() // no arg → fresh temp profile
    assert.match(dir, /ff-shot-/, 'profile dir must be a recognizable fresh temp dir')
    const userJs = await readFile(`${dir}/user.js`, 'utf8')
    for (const pref of [
      'toolkit.telemetry.enabled',
      'toolkit.telemetry.unified',
      'datareporting.policy.dataSubmissionEnabled',
      'datareporting.healthreport.uploadEnabled',
      'telemetry.fog.enable',
    ]) {
      assert.match(
        userJs,
        new RegExp(`user_pref\\("${pref}", false\\);`),
        `${pref} must be disabled`,
      )
    }
  })
})

describe('the serve recipe', () => {
  it('holds a wake lock while the server runs so Android cannot reap it in the background', () => {
    assert.match(recipe('serve'), /termux-wake-lock/)
  })

  it('releases the wake lock when the server stops', () => {
    assert.match(recipe('serve'), /trap[^\n]*termux-wake-unlock/)
  })
})

describe('the restart recipe', () => {
  it('detaches the server from stdin so a background start cannot hang its caller', () => {
    assert.match(
      recipe('restart'),
      /< \/dev\/null/,
      'the long-lived server must not hold stdin open',
    )
  })

  it('stops the running server before starting a new one', () => {
    assert.match(recipe('restart'), /kill/)
  })

  it('holds a wake lock for the detached server so Android cannot reap it', () => {
    assert.match(recipe('restart'), /termux-wake-lock/)
  })

  it('waits for the health endpoint before declaring the restart done', () => {
    assert.match(recipe('restart'), /api\/workspaces/)
  })

  it('reports failure with the server log when the health endpoint never comes up', () => {
    const body = recipe('restart')
    assert.match(body, /exit 1/)
    assert.match(body, /tail[\s\S]*serve\.log/)
  })
})
