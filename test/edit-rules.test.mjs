import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { anchoredEdits, loadRuleFiles, protectedFiles } from '../src/edit-rules.mjs'

describe('anchored edits rule', () => {
  const base = /** @type {const} */ ({ action: 'edits', path: '/tmp/f.txt', displayPath: 'f.txt' })
  /** @param {{ fresh: string | undefined, current: string | undefined }} ctx */
  const vetoOf = (ctx) => /** @type {Function} */ (anchoredEdits().beforeEdit)({ ...base, ...ctx })

  it('refuses an edit to a file the session has not read', () => {
    assert.match(
      /** @type {string} */ (vetoOf({ fresh: undefined, current: 'sig' })),
      /has not been read/,
    )
  })

  it('refuses an edit when the file changed since the last read', () => {
    assert.match(
      /** @type {string} */ (vetoOf({ fresh: 'sig1', current: 'sig2' })),
      /changed since/,
    )
  })

  it("allows an edit anchored on the file's current state", () => {
    assert.equal(vetoOf({ fresh: 'sig', current: 'sig' }), undefined)
  })

  it('does not anchor create or rewrite, which write the whole file', () => {
    const beforeEdit = /** @type {Function} */ (anchoredEdits().beforeEdit)
    assert.equal(beforeEdit({ action: 'create', fresh: undefined, current: undefined }), undefined)
    assert.equal(beforeEdit({ action: 'rewrite', fresh: undefined, current: 'sig' }), undefined)
  })
})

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
