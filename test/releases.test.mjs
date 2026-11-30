import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { latestVersionDir } from '../src/releases.mjs'

const root = join(tmpdir(), 'pitalk-releases-spec')
mkdirSync(join(root, '1.7.0'), { recursive: true })
mkdirSync(join(root, '1.10.1'), { recursive: true })
mkdirSync(join(root, '2.0.0-rc.1'), { recursive: true })
mkdirSync(join(root, 'notes'), { recursive: true })
writeFileSync(join(root, 'notes', 'readme'), 'not a release')

after(() => rmSync(root, { recursive: true, force: true }))

describe('release directory resolution', () => {
  it('picks the highest version, comparing numerically not lexically', () => {
    assert.equal(latestVersionDir(root), join(root, '1.10.1'))
  })

  it('ignores entries that are not plain versions', () => {
    assert.equal(latestVersionDir(root), join(root, '1.10.1'))
  })

  it('returns nothing when no releases are installed', () => {
    assert.equal(latestVersionDir(join(root, 'notes')), null)
  })
})
