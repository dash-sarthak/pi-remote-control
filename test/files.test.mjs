import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { MAX_DOCUMENT_BYTES, splitDocuments } from '../public/documents.js'
import { createFileStore, safeName } from '../src/files.mjs'

const root = mkdtempSync(join(tmpdir(), 'pichat-files-spec-'))
after(() => rmSync(root, { recursive: true, force: true }))
const store = createFileStore(root)

/**
 * A body arriving in chunks, the way a request streams.
 * @param {...(string | Buffer)} chunks
 */
async function* streamOf(...chunks) {
  for (const chunk of chunks) yield Buffer.from(chunk)
}

const sha = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex')

describe('naming stored files', () => {
  it('keeps the base name and drops anything that could leave the folder', () => {
    assert.equal(safeName('notes.md'), 'notes.md')
    assert.equal(safeName('../../etc/passwd'), 'passwd')
    assert.equal(safeName('C:\\Users\\me\\a.txt'), 'a.txt')
    assert.equal(safeName('..'), 'document')
    assert.equal(safeName('.hidden'), 'hidden')
    assert.equal(safeName('tab\there\n.txt'), 'tabhere.txt')
    assert.equal(safeName(''), 'document')
    assert.equal(safeName('x'.repeat(300) + '.txt').length, 120)
  })
})

describe('the document store', () => {
  it('streams a text file into a folder named by its sha-256', async () => {
    const result = await store.save(streamOf('line one\n', 'line two\n'), 'notes.md')
    const id = sha('line one\nline two\n')
    assert.deepEqual(result, {
      file: { id, name: 'notes.md', kind: 'text', bytes: 18, path: join(root, id, 'notes.md') },
    })
    assert.equal(readFileSync(join(root, id, 'notes.md'), 'utf8'), 'line one\nline two\n')
  })

  it('keeps one copy when the same file is uploaded again', async () => {
    const first = await store.save(streamOf('same'), 'a.txt')
    const again = await store.save(streamOf('same'), 'a.txt')
    assert.deepEqual(again, first)
    assert.deepEqual(readdirSync(join(root, sha('same'))), ['a.txt'])
  })

  it('refuses a file that is not a document and keeps nothing', async () => {
    const result = await store.save(streamOf(Buffer.from([0x50, 0x4b, 3, 4, 0, 0])), 'x.zip')
    assert.equal('error' in result && result.status, 415)
    assert.equal(readdirSync(root).includes(sha('\x50\x4b\x03\x04\0\0')), false)
  })

  it('stops reading a file once it passes 20 MB', async () => {
    let served = 0
    async function* endless() {
      const chunk = Buffer.alloc(1024 * 1024, 0x61)
      for (;;) {
        served += chunk.length
        yield chunk
      }
    }
    const result = await store.save(endless(), 'huge.txt')
    assert.equal('error' in result && result.status, 413)
    assert.ok(served <= MAX_DOCUMENT_BYTES + 1024 * 1024)
  })

  it('leaves no partial file behind when the upload breaks off', async () => {
    async function* broken() {
      yield Buffer.from('half')
      throw new Error('client went away')
    }
    await assert.rejects(store.save(broken(), 'b.txt'))
    assert.deepEqual(readdirSync(join(root, '.incoming')), [])
  })

  it('opens a stored file by id and name, and nothing else', async () => {
    const { file } = /** @type {{ file: import('../src/files.mjs').StoredFile }} */ (
      await store.save(streamOf('hello'), 'hi.txt')
    )
    assert.deepEqual(await store.open(file.id, 'hi.txt'), file)
    assert.equal(await store.open(file.id, 'other.txt'), null)
    assert.equal(await store.open('../../etc', 'passwd'), null)
    assert.equal(await store.open(file.id, '../hi.txt'), null)
  })

  it('gives the model short text whole', async () => {
    const { file } = /** @type {{ file: import('../src/files.mjs').StoredFile }} */ (
      await store.save(streamOf('a,b\n1,2\n'), 'rows.csv')
    )
    const block = await store.blockFor(file)
    assert.ok(
      block.endsWith('lines="2" path="' + file.path + '" chars="8">\na,b\n1,2\n\n</document>'),
    )
    assert.deepEqual(splitDocuments(block).documents, [
      { name: 'rows.csv', kind: 'text', size: '8 B' },
    ])
  })

  it('gives the model only the details of long text, with its path to read', async () => {
    const long = 'word '.repeat(4000)
    const { file } = /** @type {{ file: import('../src/files.mjs').StoredFile }} */ (
      await store.save(streamOf(long), 'long.txt')
    )
    const block = await store.blockFor(file)
    assert.match(block, /chars="0" note="Too long to include/)
    assert.ok(block.includes(`path="${file.path}"`))
  })
})
