import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import {
  addWorkspacePath,
  loadWorkspaces,
  readWorkspacesFile,
  writeWorkspacesFile,
} from '../src/workspaces.mjs'

const dir = join(tmpdir(), 'pichat-workspaces-spec')
mkdirSync(dir, { recursive: true })
const file = join(dir, 'workspaces.json')
const home = '/home/u'
const conv = join(home, 'conversations')

after(() => rmSync(dir, { recursive: true, force: true }))

describe('the workspace list', () => {
  it('starts with only the default scratch workspace', () => {
    assert.deepEqual(loadWorkspaces(file, conv), [conv])
  })

  it('adding a path appends it after the default', () => {
    let list = loadWorkspaces(file, conv)
    list = addWorkspacePath(list, join(home, 'projects/pichat'))
    assert.deepEqual(list, [conv, join(home, 'projects/pichat')])
  })

  it('adding an existing path does not duplicate it', () => {
    let list = loadWorkspaces(file, conv)
    list = addWorkspacePath(list, conv)
    assert.deepEqual(list, [conv])
  })

  it('persists as JSON and reads back across restarts', () => {
    let list = loadWorkspaces(file, conv)
    list = addWorkspacePath(list, join(home, 'notes'))
    writeWorkspacesFile(file, list)
    assert.deepEqual(readWorkspacesFile(file), [conv, join(home, 'notes')])
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), [conv, join(home, 'notes')])
  })

  it('tolerates a missing or corrupt file on read', () => {
    writeFileSync(file, 'not json')
    assert.deepEqual(readWorkspacesFile(file), [])
    rmSync(file)
    assert.deepEqual(readWorkspacesFile(file), [])
    writeWorkspacesFile(file, [conv])
  })
})
