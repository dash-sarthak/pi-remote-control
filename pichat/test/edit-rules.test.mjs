import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadRuleFiles, protectedFiles } from '../src/edit-rules.mjs'

describe('protected files rule', () => {
  /** @param {string} path @returns {any} */
  const ctx = (path) => ({ path, displayPath: path })
  const beforeEditOf = () => /** @type {Function} */ (protectedFiles().beforeEdit)

  it('refuses edits to credential files: pi auth, keystores, .env, ssh keys, pem', () => {
    for (const path of [
      join(homedir(), '.pi/agent/auth.json'),
      '/home/u/proj/release.keystore',
      '/home/u/proj/.env',
      '/home/u/proj/.env.production',
      '/home/u/.ssh/id_rsa',
      '/home/u/certs/server.pem',
    ]) {
      assert.match(/** @type {string} */ (beforeEditOf()(ctx(path))), /protected/, path)
    }
  })

  it('allows ordinary files', () => {
    assert.equal(beforeEditOf()(ctx('/home/u/proj/src/main.mjs')), undefined)
    assert.equal(beforeEditOf()(ctx('/home/u/proj/env.example')), undefined)
  })
})

describe('rule loading', () => {
  it('loads every .mjs rule from a directory, sorted, default export first', async () => {
    const rules = await loadRuleFiles([join(import.meta.dirname, '../fixtures/edit-rules-ok')])
    assert.deepEqual(
      rules.map((rule) => rule.name),
      ['alpha', 'beta'],
    )
  })

  it('skips a broken rule file instead of failing every session', async () => {
    const rules = await loadRuleFiles([join(import.meta.dirname, '../fixtures/edit-rules-mixed')])
    assert.deepEqual(
      rules.map((rule) => rule.name),
      ['good'],
    )
  })

  it('ignores other extensions and missing directories', async () => {
    assert.deepEqual(await loadRuleFiles([join(import.meta.dirname, '../fixtures/nope')]), [])
  })
})
