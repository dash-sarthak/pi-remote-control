import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createArtifactStore, MAX_ARTIFACT_BYTES } from '../src/artifacts.mjs'

const root = mkdtempSync(join(tmpdir(), 'pichat-artifacts-spec-'))
after(() => rmSync(root, { recursive: true, force: true }))

describe('saving artifacts', () => {
  it('stores a react artifact under its session as main.jsx with its metadata', async () => {
    const store = createArtifactStore(root)
    const result = await store.save({
      sessionId: 's1',
      title: 'Photosynthesis',
      language: 'react',
      code: 'export default function Leaf() {\n  return <div>light + water</div>\n}\n',
    })
    assert.equal(result.status, 'ok')
    if (result.status !== 'ok') return
    const dir = join(root, 's1', 'artifacts', result.artifact.id)
    assert.equal(result.artifact.dir, dir)
    assert.equal(
      readFileSync(join(dir, 'main.jsx'), 'utf8'),
      'export default function Leaf() {\n  return <div>light + water</div>\n}\n',
    )
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'artifact.json'), 'utf8')), {
      id: result.artifact.id,
      title: 'Photosynthesis',
      language: 'react',
    })
  })

  it('stores an html artifact as index.html', async () => {
    const store = createArtifactStore(root)
    const result = await store.save({
      sessionId: 's1',
      title: 'Clock',
      language: 'html',
      code: '<p>12:00</p>',
    })
    assert.equal(result.status, 'ok')
    if (result.status !== 'ok') return
    assert.equal(readFileSync(join(result.artifact.dir, 'index.html'), 'utf8'), '<p>12:00</p>')
  })

  it('names an artifact the model left untitled', async () => {
    const store = createArtifactStore(root)
    const result = await store.save({
      sessionId: 's1',
      title: '  ',
      language: 'html',
      code: '<p/>',
    })
    assert.equal(result.status, 'ok')
    if (result.status !== 'ok') return
    assert.equal(result.artifact.title, 'Artifact')
  })

  it('refuses a language it cannot render, keeping nothing', async () => {
    const store = createArtifactStore(root)
    const result = await store.save({ sessionId: 's9', title: 'X', language: 'vue', code: '<x/>' })
    assert.equal(result.status, 'error')
    assert.equal(existsSync(join(root, 's9')), false)
  })

  it('refuses empty code, keeping nothing', async () => {
    const store = createArtifactStore(root)
    const result = await store.save({ sessionId: 's9', title: 'X', language: 'html', code: '   ' })
    assert.equal(result.status, 'error')
    assert.equal(existsSync(join(root, 's9')), false)
  })

  it('refuses code past the size cap, keeping nothing', async () => {
    const store = createArtifactStore(root)
    const result = await store.save({
      sessionId: 's9',
      title: 'Big',
      language: 'html',
      code: 'a'.repeat(MAX_ARTIFACT_BYTES + 1),
    })
    assert.equal(result.status, 'error')
    assert.equal(existsSync(join(root, 's9')), false)
  })
})

describe('finding artifacts', () => {
  it('finds a saved artifact by id across sessions, with its source', async () => {
    const store = createArtifactStore(root)
    const saved = await store.save({
      sessionId: 's2',
      title: 'Orbit',
      language: 'react',
      code: 'export default () => <moon/>',
    })
    assert.ok(saved.status === 'ok')
    if (saved.status !== 'ok') return
    const found = await createArtifactStore(root).find(saved.artifact.id)
    assert.equal(found?.title, 'Orbit')
    assert.equal(found?.language, 'react')
    assert.equal(found?.dir, saved.artifact.dir)
    assert.equal(found?.source, 'export default () => <moon/>')
  })

  it('answers null for an id nothing saved', async () => {
    assert.equal(await createArtifactStore(root).find('no-such-id'), null)
  })
})

describe("moving a session's artifacts with it", () => {
  it('carries the whole artifact folder to wherever the session goes', async () => {
    const store = createArtifactStore(root)
    const saved = await store.save({ sessionId: 's3', title: 'A', language: 'html', code: '<p/>' })
    assert.ok(saved.status === 'ok')
    if (saved.status !== 'ok') return
    const elsewhere = mkdtempSync(join(tmpdir(), 'pichat-artifacts-gone-'))
    renameSync(join(root, 's3'), join(elsewhere, 's3'))
    const found = await createArtifactStore(elsewhere).find(saved.artifact.id)
    assert.equal(found?.title, 'A')
    rmSync(elsewhere, { recursive: true, force: true })
  })

  it('leaves sessions without artifacts alone', async () => {
    mkdirSync(join(root, 's4'), { recursive: true })
    assert.deepEqual(readdirSync(join(root, 's4')), [])
    assert.equal(await createArtifactStore(root).find('anything'), null)
  })
})
