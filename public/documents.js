/**
 * Documents a message can carry, shared by the app (checks before
 * uploading, cards in the transcript) and pi-serve (checks on upload, the
 * block the model reads). A document reaches the model as one
 * `<document …>` block ahead of what the user typed: its details, plus its
 * text when that is short enough to send whole.
 */

export const MAX_DOCUMENTS = 4
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
/** A video is indexed, not read: the limit is what the phone can decode in a minute or two, not what fits a message. */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024
/** About four thousand tokens: cheaper to send whole than one tool round trip. */
export const INLINE_TEXT_CHARS = 16000
/**
 * About ten thousand tokens of PDF text (~20 pages). A summary or "can you
 * read this?" reads a PDF whole anyway, and its text stays in the chat
 * either way; sending it at once spares the round trips (measured
 * 2026-12-05: a 10-page PDF read in 3 calls took 4 turns and 26k input
 * tokens, against about 10k in one turn).
 */
export const INLINE_PDF_CHARS = 45000

/** @typedef {'text' | 'pdf' | 'xlsx' | 'video'} DocumentKind */
/**
 * @typedef {{ name: string, kind: DocumentKind, size: string, lines: number, path: string, pages?: number, text?: string, extra?: Record<string, string> }} DocumentDetails
 *   `pages` and `text` are a PDF's page count and the path of its extracted text;
 *   `extra` holds what a video says of itself (its key, length, shots, how its indexing stands)
 */
/** @typedef {{ name: string, kind: string, size: string }} DocumentCard */

/** Kinds that can be sent today; the rest are recognised but refused. */
const READY = new Set(['text', 'pdf', 'video'])
const PLURAL = { text: 'text files', pdf: 'PDFs', xlsx: 'Excel sheets', video: 'videos' }

/**
 * A size the way people read it: bytes, then KB and MB with one decimal
 * below ten.
 *
 * @param {number} bytes
 * @returns {string}
 */
export const formatSize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / 1024 / 1024, 'MB']
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`
}

/**
 * The most a file may weigh, told from its first bytes: a video ten times
 * a document. A file too short to tell yet is held to a document's limit.
 *
 * @param {Uint8Array} head
 * @returns {number} bytes
 */
export const limitFor = (head) =>
  kindOf(head, '') === 'video' ? MAX_VIDEO_BYTES : MAX_DOCUMENT_BYTES

/**
 * @param {string} text
 * @returns {number} lines, counting a last line without a newline
 */
export const countLines = (text) => {
  if (text === '') return 0
  let lines = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines++
  return text.endsWith('\n') ? lines : lines + 1
}

/**
 * Whether bytes are UTF-8 text: no null bytes and valid encoding, allowing
 * the slice to end partway through a character.
 *
 * @param {Uint8Array} head
 */
const isText = (head) => {
  if (head.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true })
    return true
  } catch {
    return false
  }
}

/**
 * @param {Uint8Array} head
 * @param {string} name
 * @returns {DocumentKind | null}
 */
const kindOf = (head, name) => {
  const starts = (/** @type {number[]} */ signature) =>
    signature.every((byte, i) => head[i] === byte)
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'
  if (starts([0x50, 0x4b, 0x03, 0x04])) return /\.xlsx$/i.test(name) ? 'xlsx' : null
  // an ISO base media file (mp4, mov, m4v) carries `ftyp` at its 5th byte; WebM and Matroska open with EBML's ID; AVI is a RIFF chunk named AVI
  if (
    head.length >= 12 &&
    head[4] === 0x66 &&
    head[5] === 0x74 &&
    head[6] === 0x79 &&
    head[7] === 0x70
  )
    return 'video'
  if (starts([0x1a, 0x45, 0xdf, 0xa3])) return 'video'
  if (
    starts([0x52, 0x49, 0x46, 0x46]) &&
    head[8] === 0x41 &&
    head[9] === 0x56 &&
    head[10] === 0x49 &&
    head[11] === 0x20
  )
    return 'video'
  return isText(head) ? 'text' : null
}

/**
 * Whether a picked file can be sent, judged from its name, size and first
 * bytes (a few KB), before anything is uploaded. A video may be ten times
 * a document's size.
 *
 * @param {{ name: string, size: number, head: Uint8Array }} file
 * @returns {{ kind: DocumentKind } | { error: string }}
 */
export const checkDocument = ({ name, size, head }) => {
  const kind = kindOf(head, name)
  const limit = kind === 'video' ? MAX_VIDEO_BYTES : MAX_DOCUMENT_BYTES
  if (size > limit) {
    return {
      error: `${name} is ${formatSize(size)} — too big for the app (limit ${limit / 1024 / 1024} MB). Put it in shared/inbox and tell me its name.`,
    }
  }
  if (size === 0) return { error: `${name} is empty.` }
  if (kind === null) {
    return { error: `PiChat can't read ${name} — it takes text files, PDFs and videos.` }
  }
  if (!READY.has(kind)) {
    return { error: `Reading ${PLURAL[kind]} isn't built yet — ${name} can't be sent.` }
  }
  return { kind }
}

/** @param {string} value */
const escape = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

/** @param {string} value */
const unescape = (value) =>
  value
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')

const NOT_INCLUDED =
  'Too long to include. Read the parts you need with the read tool (offset, limit).'

/**
 * The block the model reads for one document: its details and, when given,
 * its whole text. `chars` records the text's length so the block can be
 * found again even when the text contains `</document>`.
 *
 * @param {DocumentDetails} details
 * @param {string | null} content the whole text or the part that matters, or null when none is included
 * @param {string} [note] what part is included, or why none is, and how to get at the rest;
 *   without content it defaults to pointing at the read tool
 * @returns {string}
 */
export const documentBlock = (
  { name, kind, size, lines, path, pages, text, extra },
  content,
  note = content === null ? NOT_INCLUDED : undefined,
) => {
  const pdf =
    (pages === undefined ? '' : ` pages="${pages}"`) +
    (text === undefined ? '' : ` text="${escape(text)}"`)
  const more = Object.entries(extra ?? {})
    .map(([key, value]) => ` ${key}="${escape(value)}"`)
    .join('')
  const head = `<document name="${escape(name)}" kind="${kind}" size="${size}" lines="${lines}" path="${escape(path)}"${pdf}${more}`
  const noted = note === undefined ? '' : ` note="${escape(note)}"`
  return content === null
    ? `${head} chars="0"${noted}></document>`
    : `${head} chars="${content.length}"${noted}>\n${content}\n</document>`
}

const OPENING = /^<document ((?:[a-z]+="[^"]*" ?)+)>/

/**
 * @param {string} attributes
 * @returns {Record<string, string>}
 */
const attributesOf = (attributes) =>
  Object.fromEntries(
    [...attributes.matchAll(/([a-z]+)="([^"]*)"/g)].map(([, key, value]) => [
      key ?? '',
      unescape(value ?? ''),
    ]),
  )

/**
 * Walk the document blocks at the start of a message.
 *
 * @param {string} text
 * @param {(details: Record<string, string>, opening: string, end: number) => void} visit called per block with its attributes, opening tag and end offset
 * @returns {number} where the blocks end
 */
const walkBlocks = (text, visit) => {
  let at = 0
  for (;;) {
    const opening = OPENING.exec(text.slice(at))
    if (opening === null) return at
    const details = attributesOf(opening[1] ?? '')
    const chars = Number(details.chars)
    const body =
      chars > 0
        ? `\n${text.slice(at + opening[0].length + 1, at + opening[0].length + 1 + chars)}\n`
        : ''
    const close = at + opening[0].length + body.length
    if (!Number.isInteger(chars) || !text.startsWith('</document>', close)) return at
    const end = close + '</document>'.length
    visit(details, opening[0], end)
    at = text.startsWith('\n\n', end) ? end + 2 : end
  }
}

/**
 * Separate the document blocks a message starts with from what the user
 * typed, for showing documents as cards.
 *
 * @param {string} text a user message as the model received it
 * @returns {{ documents: DocumentCard[], text: string }}
 */
export const splitDocuments = (text) => {
  /** @type {DocumentCard[]} */
  const documents = []
  const end = walkBlocks(text, (details) => {
    documents.push({ name: details.name ?? '', kind: details.kind ?? '', size: details.size ?? '' })
  })
  return { documents, text: text.slice(end) }
}

/**
 * A message with each document reduced to its name, kind, size and lines,
 * for naming a chat and the search index, which should not read whole files.
 *
 * @param {string} text
 * @returns {string}
 */
export const withoutDocumentContent = (text) => {
  /** @type {string[]} */
  const shown = []
  const end = walkBlocks(text, (details) =>
    shown.push(
      `<document name="${escape(details.name ?? '')}" kind="${details.kind}" size="${details.size}" lines="${details.lines}">`,
    ),
  )
  return end === 0 ? text : `${shown.join('\n')}\n\n${text.slice(end)}`
}

/**
 * A short title for a user message: what was typed, or the first
 * document's name when only documents were sent.
 *
 * @param {string} text
 * @returns {string}
 */
export const messageTitle = (text) => {
  const { documents, text: typed } = splitDocuments(text)
  return typed.trim() !== '' ? typed : (documents[0]?.name ?? text)
}
