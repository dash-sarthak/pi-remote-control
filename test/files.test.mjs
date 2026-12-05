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

describe('PDFs in the document store', () => {
  /**
   * A store over a fake pdftotext that answers `reply` and counts its runs.
   *
   * @param {() => import('../src/pdf.mjs').PdftotextResult} reply
   */
  const pdfStore = (reply) => {
    const runs = { count: 0 }
    const pdfs = createFileStore(join(root, 'pdfs'), {
      pdftotext: async () => {
        runs.count += 1
        return reply()
      },
    })
    return { pdfs, runs }
  }

  /**
   * Save a PDF whose bytes differ per call, so each lands in its own folder.
   *
   * @param {ReturnType<typeof createFileStore>} pdfs
   * @param {string} tag
   */
  const savePdf = async (pdfs, tag) =>
    /** @type {{ file: import('../src/files.mjs').StoredFile }} */ (
      await pdfs.save(streamOf(`%PDF-1.7\n${tag}\n`), 'bill.pdf')
    ).file

  it('gives the model a short PDF whole, page by page', async () => {
    const { pdfs } = pdfStore(() => ({
      status: 'ok',
      text: 'Electricity bill, total due 4,210\fPay by 20 Dec\f',
    }))
    const file = await savePdf(pdfs, 'short')
    assert.equal(file.kind, 'pdf')
    const block = await pdfs.blockFor(file)
    assert.match(block, /kind="pdf"/)
    assert.match(block, /pages="2"/)
    assert.ok(
      block.includes(
        '--- page 1 of 2 ---\nElectricity bill, total due 4,210\n\n--- page 2 of 2 ---\nPay by 20 Dec',
      ),
    )
    assert.deepEqual(splitDocuments(block).documents, [
      { name: 'bill.pdf', kind: 'pdf', size: '15 B' },
    ])
  })

  it("points the model at a long PDF's extracted text, kept beside the file with page markers", async () => {
    const page = 'line of the report\n'.repeat(1000)
    const { pdfs } = pdfStore(() => ({ status: 'ok', text: `${page}\f${page}\f${page}\f` }))
    const file = await savePdf(pdfs, 'long')
    const block = await pdfs.blockFor(file)
    const text = join(root, 'pdfs', file.id, '.pages.txt')
    assert.match(block, /pages="3"/)
    assert.ok(block.includes(`text="${text}"`))
    assert.match(block, /chars="0" note="The text was extracted fine[^"]*3 pages[^"]*read tool/)
    assert.ok(readFileSync(text, 'utf8').startsWith('--- page 1 of 3 ---\nline of the report'))
  })

  it('gives the model a PDF of about ten thousand tokens whole', async () => {
    const page = 'line of the report\n'.repeat(700)
    const { pdfs } = pdfStore(() => ({ status: 'ok', text: `${page}\f${page}\f${page}\f` }))
    const file = await savePdf(pdfs, 'medium')
    const block = await pdfs.blockFor(file)
    assert.match(block, /pages="3"/)
    assert.ok(block.includes('--- page 3 of 3 ---\nline of the report'))
  })

  it('reads a PDF once, from the moment it is prepared, and reuses the text after', async () => {
    const { pdfs, runs } = pdfStore(() => ({ status: 'ok', text: 'one\f' }))
    const file = await savePdf(pdfs, 'once')
    pdfs.prepare(file)
    await pdfs.blockFor(file)
    await pdfs.blockFor(file)
    assert.equal(runs.count, 1)
    const restarted = pdfStore(() => ({ status: 'ok', text: 'one\f' }))
    await restarted.pdfs.blockFor(file)
    assert.equal(restarted.runs.count, 0)
  })

  it('asks the model to install poppler when it is missing, and reads the PDF once it is there', async () => {
    let installed = false
    const { pdfs } = pdfStore(() =>
      installed
        ? { status: 'ok', text: 'Electricity bill, total due 4,210\f' }
        : { status: 'missing' },
    )
    const file = await savePdf(pdfs, 'missing')
    const before = await pdfs.blockFor(file)
    assert.match(before, /note="[^"]*install tool[^"]*poppler/)
    installed = true
    assert.match(await pdfs.blockFor(file), /total due 4,210/)
  })

  it('says a scanned PDF has no text, and how to look at its pages', async () => {
    const { pdfs } = pdfStore(() => ({ status: 'ok', text: '\f \f' }))
    const file = await savePdf(pdfs, 'scanned')
    const block = await pdfs.blockFor(file)
    assert.match(block, /pages="2"/)
    assert.match(block, /note="[^"]*scanned[^"]*pdftoppm/)
  })

  it('passes on why pdftotext could not read a PDF', async () => {
    const { pdfs } = pdfStore(() => ({ status: 'error', message: 'Incorrect password' }))
    const file = await savePdf(pdfs, 'locked')
    assert.match(await pdfs.blockFor(file), /note="[^"]*Incorrect password/)
  })
})
