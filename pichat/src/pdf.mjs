/**
 * Reading PDFs with poppler's `pdftotext`: its output split into pages,
 * and the page-marked text PiChat keeps beside a stored PDF for the model
 * to read.
 */
import { spawn } from 'node:child_process'

/**
 * @typedef {{ status: 'ok', text: string } | { status: 'missing' } | { status: 'error', message: string }} PdftotextResult
 *   `missing`: pdftotext is not installed
 */

/** A page with fewer visible characters than this carries no real text: a page number at most. */
const TEXT_PAGE_CHARS = 16

/**
 * Split pdftotext output into pages: it ends every page with a form feed.
 * Trailing spaces on each line (from `-layout`) and blank edges are dropped.
 *
 * @param {string} text
 * @returns {string[]} one entry per page, blank pages kept
 */
export const pagesOf = (text) => {
  const pages = text.split('\f')
  if (pages.at(-1)?.trim() === '') pages.pop()
  return pages.map((page) =>
    page
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .replace(/^\n+|\n+$/g, ''),
  )
}

/**
 * @param {string[]} pages
 * @returns {string} the pages, each under a `--- page N of M ---` line
 */
export const markPages = (pages) =>
  pages.map((page, i) => `--- page ${i + 1} of ${pages.length} ---\n${page}\n`).join('\n')

/**
 * @param {string[]} pages
 * @returns {boolean} whether no page carries real text: a scan
 */
export const isScanned = (pages) =>
  pages.every((page) => page.replace(/\s/g, '').length < TEXT_PAGE_CHARS)

/**
 * Run `pdftotext -layout` on a PDF and collect its text. Never rejects.
 *
 * @param {string} path
 * @returns {Promise<PdftotextResult>}
 */
export const runPdftotext = (path) =>
  new Promise((resolve) => {
    const child = spawn('pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    /** @type {Buffer[]} */
    const out = []
    let err = ''
    child.stdout.on('data', (/** @type {Buffer} */ chunk) => out.push(chunk))
    child.stderr.on('data', (/** @type {Buffer} */ chunk) => {
      err = (err + chunk.toString('utf8')).slice(-4096)
    })
    child.on('error', (error) =>
      resolve(
        /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT'
          ? { status: 'missing' }
          : { status: 'error', message: error.message },
      ),
    )
    child.on('close', (code) =>
      resolve(
        code === 0
          ? { status: 'ok', text: Buffer.concat(out).toString('utf8') }
          : {
              status: 'error',
              message:
                err
                  .trim()
                  .split('\n')
                  .filter((line) => line !== '')
                  .at(-1) ?? `pdftotext exited with ${code}`,
            },
      ),
    )
  })
