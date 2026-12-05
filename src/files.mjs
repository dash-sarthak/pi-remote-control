import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  INLINE_TEXT_CHARS,
  MAX_DOCUMENT_BYTES,
  checkDocument,
  countLines,
  documentBlock,
  formatSize,
} from '../public/documents.js'

/**
 * @typedef {{ id: string, name: string, kind: import('../public/documents.js').DocumentKind, bytes: number, path: string }} StoredFile
 */

/** Enough of a file's start to tell its kind. */
const HEAD_BYTES = 8192
const MAX_NAME = 120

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
 */
export const createFileStore = (root) => {
  const incoming = join(root, '.incoming')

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
          if (bytes > MAX_DOCUMENT_BYTES) {
            await discard()
            return {
              status: 413,
              error: `${name} is over 20 MB — too big for the app. Put it in shared/inbox and tell me its name.`,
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
     * The block the model reads for a stored file: short text whole, long
     * text as its details and path.
     *
     * @param {StoredFile} file
     * @returns {Promise<string>}
     */
    async blockFor(file) {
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
