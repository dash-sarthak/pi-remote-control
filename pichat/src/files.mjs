import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clock, paragraphs } from './captions.mjs'
import {
  INLINE_PDF_CHARS,
  INLINE_TEXT_CHARS,
  MAX_DOCUMENT_BYTES,
  checkDocument,
  countLines,
  documentBlock,
  formatSize,
  limitFor,
} from '../public/documents.js'
import {
  openingPages,
  passagesOf,
  pickPassages,
  pickedText,
  writePassageIndex,
} from './passages.mjs'
import { isScanned, markPages, pagesOf, runPdftotext } from './pdf.mjs'

/**
 * @typedef {{ id: string, name: string, kind: import('../public/documents.js').DocumentKind, bytes: number, path: string }} StoredFile
 * @typedef {{ status: 'ok', pages: string[], text: string, marked: string, index: string | null }
 *   | { status: 'missing' }
 *   | { status: 'error', message: string }} PdfText
 *   `text`: where the page-marked text is kept; `marked`: that text;
 *   `index`: its passage index, for text too long to send whole
 */

/** The page-marked text of a PDF, kept in its folder; a dot name no upload can take. */
const PDF_TEXT = '.pages.txt'

/** The passage index of a PDF too long to send whole, beside its text. */
const PDF_INDEX = '.passages.sqlite'

/** Enough of a file's start to tell its kind. */
const HEAD_BYTES = 8192
const MAX_NAME = 120

/** How long a message waits for a just-uploaded video to be indexed before it says the video is still being worked on. */
export const VIDEO_WAIT_MS = 8000

/**
 * @typedef {{ keyOf(file: { id: string }): string, watch(file: { id: string, name: string, path: string }, options?: { onProgress?: (step: string, done: number, total: number) => void }): Promise<any> }} VideoAdapter
 *   `src/local-video.mjs`: indexes and hears an uploaded video, and keeps it as a watched video
 */

/**
 * A file name that stays inside its folder: the last path segment, without
 * control characters or leading dots, at most 120 characters with its
 * extension kept; 'document' when nothing is left.
 *
 * @param {string} raw
 * @returns {string}
 */
export const safeName = (raw) => {
  const base = (raw.split(/[/\\]/).pop() ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/^\.+/, '')
    .trim()
  if (base === '') return 'document'
  if (base.length <= MAX_NAME) return base
  const dot = base.lastIndexOf('.')
  const extension = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : ''
  return base.slice(0, MAX_NAME - extension.length) + extension
}

/**
 * Documents uploaded from the app, kept private under `root`: each in a
 * folder named by its content's sha-256, so a repeated upload is stored once
 * and anything derived from a file can sit beside it.
 *
 * @param {string} root
 * @param {{ pdftotext?: (path: string) => Promise<import('./pdf.mjs').PdftotextResult>, video?: VideoAdapter, videoWaitMs?: number }} [tools]
 */
export const createFileStore = (
  root,
  { pdftotext = runPdftotext, video, videoWaitMs = VIDEO_WAIT_MS } = {},
) => {
  const incoming = join(root, '.incoming')
  /** @type {Map<string, Promise<PdfText>>} */
  const reading = new Map()
  /** @type {Map<string, Promise<any>>} */
  const watching = new Map()

  /**
   * A PDF's text: kept from an earlier read, else read now and kept.
   *
   * @param {StoredFile} file
   * @returns {Promise<PdfText>}
   */
  const readPdf = async (file) => {
    const text = join(root, file.id, PDF_TEXT)
    const kept = await readFile(text, 'utf8').catch(() => null)
    /** @type {string[]} */
    let pages
    let marked
    if (kept !== null) {
      pages = pagesFromMarked(kept)
      marked = kept
    } else {
      const read = await pdftotext(file.path)
      if (read.status !== 'ok') return read
      pages = pagesOf(read.text)
      marked = markPages(pages)
      await writeFile(text, marked)
    }
    if (marked.length <= INLINE_PDF_CHARS) return { status: 'ok', pages, text, marked, index: null }
    const index = join(root, file.id, PDF_INDEX)
    if ((await stat(index).catch(() => null)) === null) {
      const part = `${index}.${randomUUID()}.part`
      writePassageIndex(part, passagesOf(pages))
      await rename(part, index)
    }
    return { status: 'ok', pages, text, marked, index }
  }

  /**
   * The kind of a stored file, from its first bytes.
   *
   * @param {string} path
   * @param {string} name
   * @param {number} bytes
   */
  const kindAt = async (path, name, bytes) => {
    const handle = await open(path, 'r')
    try {
      const head = new Uint8Array(Math.min(bytes, HEAD_BYTES))
      await handle.read(head, 0, head.length, 0)
      return checkDocument({ name, size: bytes, head })
    } finally {
      await handle.close()
    }
  }

  return {
    /**
     * Stream an upload to disk while hashing it, stopping once it passes
     * MAX_DOCUMENT_BYTES; then keep it only if it is a document that can be
     * sent. Rejects, leaving nothing behind, when the source breaks off.
     *
     * @param {AsyncIterable<Buffer | Uint8Array>} source
     * @param {string} rawName the name the file was picked under
     * @returns {Promise<{ file: StoredFile } | { status: number, error: string }>}
     */
    async save(source, rawName) {
      const name = safeName(rawName)
      await mkdir(incoming, { recursive: true })
      const part = join(incoming, `${randomUUID()}.part`)
      const out = createWriteStream(part)
      const hash = createHash('sha256')
      const discard = async () => {
        if (!out.closed)
          await new Promise((closed) => out.destroy().once('close', () => closed(null)))
        await unlink(part).catch(() => {})
      }
      const headChunks = []
      let headLength = 0
      let bytes = 0
      try {
        for await (const chunk of source) {
          bytes += chunk.length
          const limit = headLength >= 12 ? limitFor(Buffer.concat(headChunks)) : MAX_DOCUMENT_BYTES
          const megabytes = limit / 1024 / 1024
          if (bytes > limit) {
            await discard()
            return {
              status: 413,
              error: `${name} is over ${megabytes} MB — too big for the app (limit ${megabytes} MB). Put it in shared/inbox and tell me its name.`,
            }
          }
          if (headLength < HEAD_BYTES) {
            headChunks.push(chunk)
            headLength += chunk.length
          }
          hash.update(chunk)
          if (!out.write(chunk))
            await new Promise((drained) => out.once('drain', () => drained(null)))
        }
        await new Promise((closed, failed) =>
          out.end((/** @type {unknown} */ error) => (error ? failed(error) : closed(null))),
        )
      } catch (error) {
        await discard()
        throw error
      }
      const head = Buffer.concat(headChunks).subarray(0, HEAD_BYTES)
      const checked = checkDocument({ name, size: bytes, head })
      if ('error' in checked) {
        await unlink(part)
        return { status: 415, error: checked.error }
      }
      const id = hash.digest('hex')
      const path = join(root, id, name)
      await mkdir(join(root, id), { recursive: true })
      if ((await stat(path).catch(() => null)) === null) await rename(part, path)
      else await unlink(part)
      return { file: { id, name, kind: checked.kind, bytes, path } }
    },

    /**
     * A stored file by the id and name its upload answered with.
     *
     * @param {string} id
     * @param {string} name
     * @returns {Promise<StoredFile | null>} null for anything not stored, or a name that is not a plain file name
     */
    async open(id, name) {
      if (!/^[0-9a-f]{64}$/.test(id) || safeName(name) !== name) return null
      const path = join(root, id, name)
      const found = await stat(path).catch(() => null)
      if (found === null || !found.isFile()) return null
      const checked = await kindAt(path, name, found.size)
      return 'error' in checked ? null : { id, name, kind: checked.kind, bytes: found.size, path }
    },

    /**
     * Start the work a file needs before the model can read it (a PDF's
     * text), once per file; the upload calls it so the work runs while the
     * user types. A PDF read while poppler is missing is tried again next time.
     *
     * @param {StoredFile} file
     * @returns {Promise<PdfText | null>} null for kinds that need no work
     */
    prepare(file) {
      if (file.kind === 'pdf') {
        const known = reading.get(file.id)
        if (known !== undefined) return known
        const started = readPdf(file).catch((/** @type {Error} */ error) => ({
          status: /** @type {const} */ ('error'),
          message: error.message,
        }))
        reading.set(file.id, started)
        started.then((read) => {
          if (read.status !== 'ok') reading.delete(file.id)
        })
        return started
      }
      if (file.kind !== 'video' || video === undefined) return Promise.resolve(null)
      const known = watching.get(file.id)
      if (known !== undefined) return known
      const started = video.watch(file).catch((/** @type {Error} */ error) => ({
        error: error.message,
        upload: { heard: error.message },
      }))
      watching.set(file.id, started)
      started.then((watched) => {
        if ('error' in watched) watching.delete(file.id)
      })
      return started
    },

    /**
     * The block the model reads for a stored file: short text or PDF whole;
     * a longer PDF as the passages that answer the question; longer text as
     * its details and where to read it; a video as what was heard in it,
     * with its key for the video tools — or, while it is still being
     * indexed, how to come back to it.
     *
     * @param {StoredFile} file
     * @param {string} [question] what the user typed with it
     * @returns {Promise<string>}
     */
    async blockFor(file, question = '') {
      if (file.kind === 'pdf') {
        return pdfBlock(file, /** @type {PdfText} */ (await this.prepare(file)), question)
      }
      if (file.kind === 'video') {
        const key = video?.keyOf(file) ?? file.id.slice(0, 16)
        const watched = await Promise.race([
          this.prepare(file),
          new Promise((resolve) => setTimeout(() => resolve(null), videoWaitMs)),
        ])
        return videoBlock(
          file,
          key,
          watched === null || 'error' in watched ? null : watched,
          video !== undefined,
        )
      }
      const text = await readFile(file.path, 'utf8')
      const details = {
        name: file.name,
        kind: file.kind,
        size: formatSize(file.bytes),
        lines: countLines(text),
        path: file.path,
      }
      return documentBlock(details, text.length <= INLINE_TEXT_CHARS ? text : null)
    },
  }
}

/**
 * Pages back from page-marked text.
 *
 * @param {string} marked
 * @returns {string[]}
 */
const pagesFromMarked = (marked) =>
  marked
    .split(/^--- page \d+ of \d+ ---\n/m)
    .slice(1)
    .map((page) => page.replace(/\n+$/, ''))

/**
 * The block the model reads for an uploaded video: what was heard in it,
 * line by line with its times, and what the video tools can do with it by
 * its key; or how it stands while it is still being indexed.
 *
 * @param {StoredFile} file
 * @param {string} key what the video tools know it by
 * @param {any} watched the upload adapter's record, null while it is still being made
 * @param {boolean} indexed whether an adapter is there to index it at all
 * @returns {string}
 */
const videoBlock = (file, key, watched, indexed) => {
  const upload = watched?.upload ?? {}
  const cues = watched?.transcripts?.en?.cues ?? []
  const lines = paragraphs(cues).map(
    (paragraph) => `[${clock(paragraph.startMs)}] ${paragraph.text}`,
  )
  const details = {
    name: file.name,
    kind: /** @type {const} */ ('video'),
    size: formatSize(file.bytes),
    lines: lines.length,
    path: file.path,
    extra: {
      key,
      duration: watched === null ? '' : clock((watched.durationSeconds ?? 0) * 1000),
      shots: String(upload.shots ?? ''),
      sheets: String(upload.sheets ?? ''),
      heard: String(upload.heard ?? ''),
    },
  }
  const tools = `video_frame with video "${key}" shows any moment or crop of it sharply`
  if (!indexed) {
    return documentBlock(
      details,
      null,
      `Videos are not indexed on this install: only its file is here (${file.path}).`,
    )
  }
  if (watched === null) {
    return documentBlock(
      details,
      null,
      `Still being indexed: its transcript and shots are not ready yet; ask again in a moment, or watch_video with url "${key}".`,
    )
  }
  if (lines.length === 0) {
    return documentBlock(
      details,
      null,
      `Nothing was heard in it${upload.heard === 'ok' ? '' : ` (${upload.heard})`}; ${tools}.`,
    )
  }
  return documentBlock(
    details,
    lines.join('\n'),
    `An uploaded video, heard by the phone's speech model: ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} with [m:ss] times. Its shots are indexed: ${tools}.`,
  )
}

/**
 * The block the model reads for a PDF: its pages whole when short, else
 * where its text is kept; or why there is no text and what to do.
 *
 * @param {StoredFile} file
 * @param {PdfText} read
 * @param {string} question
 * @returns {string}
 */
const pdfBlock = (file, read, question) => {
  const details = {
    name: file.name,
    kind: file.kind,
    size: formatSize(file.bytes),
    lines: read.status === 'ok' ? countLines(read.marked) : 0,
    path: file.path,
  }
  if (read.status === 'missing') {
    return documentBlock(
      details,
      null,
      `Reading PDFs needs poppler, which is not installed. Call the install tool with packages "poppler" (the user taps Install), then get the text with: pdftotext -layout '${file.path}' -`,
    )
  }
  if (read.status === 'error') {
    return documentBlock(details, null, `pdftotext could not read it: ${read.message}`)
  }
  const pages = read.pages.length
  const withPages = { ...details, pages, text: read.text }
  if (isScanned(read.pages)) {
    return documentBlock(
      withPages,
      null,
      `No text layer: the ${pages === 1 ? 'page is a scanned image' : `${pages} pages are scanned images`}. To look at page N, render it with pdftoppm -png -r 110 -f N -l N '${file.path}' "$TMPDIR/page" and read the PNG it writes.`,
    )
  }
  if (read.index === null) return documentBlock(withPages, read.marked)
  const rest = `The whole text is in the file named by text, each page under a "--- page N of ${pages} ---" line; read more there with the read tool (offset, limit) or find it with rg if this does not answer the question.`
  const picked = pickPassages(read.index, question)
  if (picked.length > 0) {
    return documentBlock(
      withPages,
      pickedText(picked, pages),
      `Passages picked for the question from ${pageList(picked)} of ${pages}, by searching the text locally. ${rest}`,
    )
  }
  const opening = openingPages(read.pages)
  return documentBlock(
    withPages,
    pickedText(opening, pages),
    `No passage matched the question, so this is the start of the document (${pageList(opening)} of ${pages}). ${rest}`,
  )
}

/**
 * @param {import('./passages.mjs').Passage[]} passages in page order
 * @returns {string} "page 3", "pages 1–4" or "pages 2, 7, 9"
 */
const pageList = (passages) => {
  const pages = [...new Set(passages.map((passage) => passage.page))]
  if (pages.length === 1) return `page ${pages[0]}`
  const first = /** @type {number} */ (pages[0])
  const last = /** @type {number} */ (pages.at(-1))
  return last - first + 1 === pages.length ? `pages ${first}–${last}` : `pages ${pages.join(', ')}`
}
