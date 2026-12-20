import { readFile as readFileFromDisk, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { messageTitle, withoutDocumentContent } from '../public/documents.js'
import { normalize, termScore, terms, words } from '../public/fuzzy.js'

/**
 * @typedef {{ id: string, cwd: string, title: string, text: string }} ExtractedSession
 * @typedef {{ id: string, title: string, modified: number, cwd: string, snippet: string }} SearchResult
 * @typedef {{
 *   mtime: number,
 *   size: number,
 *   session: ExtractedSession,
 *   titleWords: Set<string>,
 *   textWords: Set<string>,
 * }} IndexedFile
 */

const WORD = /[\p{L}\p{N}]+/gu

/**
 * The text of a pi message's content: a plain string, or its text blocks.
 *
 * @param {unknown} content
 * @returns {string}
 */
const textOf = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block) =>
      block !== null &&
      typeof block === 'object' &&
      block.type === 'text' &&
      typeof block.text === 'string'
        ? [block.text]
        : [],
    )
    .join('\n')
}

/**
 * What search needs from a pi session file: id and directory from the
 * header, the title the recents list shows (the latest name pi gave the
 * session, else its first user message), and everything said — user and
 * assistant text, never thinking, tool calls or tool output. Invalid lines
 * are skipped.
 *
 * @param {string} jsonl the session file
 * @returns {ExtractedSession}
 */
export const extractSession = (jsonl) => {
  let id = ''
  let cwd = ''
  let name = ''
  let firstMessage = ''
  /** @type {string[]} */
  const said = []
  for (const line of jsonl.split('\n')) {
    if (line.trim() === '') continue
    /** @type {any} */
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry?.type === 'session') {
      id = String(entry.id ?? '')
      cwd = String(entry.cwd ?? '')
    } else if (
      entry?.type === 'session_info' &&
      typeof entry.name === 'string' &&
      entry.name !== ''
    ) {
      name = entry.name
    } else if (entry?.type === 'message') {
      const role = entry.message?.role
      if (role !== 'user' && role !== 'assistant') continue
      const raw = textOf(entry.message.content)
      if (raw === '') continue
      const text = role === 'user' ? withoutDocumentContent(raw) : raw
      if (role === 'user' && firstMessage === '') firstMessage = messageTitle(raw)
      said.push(text)
    }
  }
  return { id, cwd, title: name || firstMessage, text: said.join('\n') }
}

/**
 * A short excerpt of `text` around its best match for `query` (the first
 * of the best-scoring words), whitespace collapsed, with `…` marking cut
 * ends.
 *
 * @param {string} text
 * @param {string} query
 * @returns {string} the excerpt, or '' when no word matches
 */
export const snippet = (text, query) => {
  const wanted = terms(query)
  if (wanted.length === 0) return ''
  /** @type {Map<string, number>} */
  const scores = new Map()
  let bestAt = -1
  let bestScore = 0
  for (const match of text.matchAll(WORD)) {
    let score = scores.get(match[0])
    if (score === undefined) {
      const word = normalize(match[0])
      score = Math.max(...wanted.map((term) => termScore(term, word)))
      scores.set(match[0], score)
    }
    if (score > bestScore) {
      bestScore = score
      bestAt = match.index
      if (score === 1) break
    }
  }
  if (bestAt < 0) return ''
  let start = Math.max(0, bestAt - 45)
  let end = Math.min(text.length, bestAt + 85)
  if (start > 0) start = Math.min(bestAt, text.indexOf(' ', start) + 1 || start)
  if (end < text.length) end = Math.max(bestAt + 1, text.lastIndexOf(' ', end))
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

/**
 * An in-memory fuzzy search index over pi's session files under
 * `root/<cwd-slug>/*.jsonl`. Each search first refreshes cheaply — list
 * the directories, stat every file, re-read only files whose mtime or size
 * changed, forget vanished ones — then scores from memory, so results are
 * never stale and a keystroke costs one pass over the vocabulary.
 *
 * Every query term must match the chat's title or text. A chat scores the
 * sum over terms of its best match, title matches counting double; ties go
 * to the most recently modified. Snippets accompany chats whose title does
 * not match every term.
 *
 * @param {{ root: string, readFile?: (path: string) => Promise<string> }} options
 * @returns {{
 *   search(query: string, limit: number): Promise<SearchResult[]>,
 *   warm(): Promise<void>,
 * }} `warm` builds the index ahead of the first search
 */
export const createSessionIndex = ({
  root,
  readFile = (path) => readFileFromDisk(path, 'utf8'),
}) => {
  /** @type {Map<string, IndexedFile>} */
  const files = new Map()
  /** @type {Promise<void> | null} */
  let refreshing = null

  const sessionPaths = async () => {
    const dirs = await readdir(root, { withFileTypes: true }).catch(() => [])
    const nested = await Promise.all(
      dirs
        .filter((dir) => dir.isDirectory())
        .map(async (dir) => {
          const names = await readdir(join(root, dir.name)).catch(() => [])
          return names
            .filter((name) => name.endsWith('.jsonl'))
            .map((name) => join(root, dir.name, name))
        }),
    )
    return nested.flat()
  }

  const refresh = async () => {
    const paths = await sessionPaths()
    const present = new Set(paths)
    for (const path of files.keys()) if (!present.has(path)) files.delete(path)
    await Promise.all(
      paths.map(async (path) => {
        const info = await stat(path).catch(() => null)
        if (info === null) return
        const known = files.get(path)
        if (known !== undefined && known.mtime === info.mtimeMs && known.size === info.size) return
        const session = extractSession(await readFile(path))
        files.set(path, {
          mtime: info.mtimeMs,
          size: info.size,
          session,
          titleWords: new Set(words(session.title)),
          textWords: new Set(words(session.text)),
        })
      }),
    )
  }

  /** Refreshes coalesce: concurrent searches share one pass. */
  const fresh = () => {
    refreshing ??= refresh().finally(() => {
      refreshing = null
    })
    return refreshing
  }

  return {
    warm: fresh,
    async search(query, limit) {
      const wanted = terms(query)
      if (wanted.length === 0) return []
      await fresh()
      /** @type {Map<string, Map<string, number>>} */
      const cache = new Map(wanted.map((term) => [term, new Map()]))
      /** @param {string} term @param {Set<string>} vocabulary */
      const bestIn = (term, vocabulary) => {
        const scores = /** @type {Map<string, number>} */ (cache.get(term))
        let best = 0
        for (const word of vocabulary) {
          let score = scores.get(word)
          if (score === undefined) {
            score = termScore(term, word)
            scores.set(word, score)
          }
          if (score > best) {
            best = score
            if (best === 1) break
          }
        }
        return best
      }
      /** @type {Array<{ file: IndexedFile, score: number, titleCovers: boolean }>} */
      const hits = []
      for (const file of files.values()) {
        let score = 0
        let titleCovers = true
        let matches = true
        for (const term of wanted) {
          const inTitle = bestIn(term, file.titleWords)
          const inText = inTitle === 1 ? 0 : bestIn(term, file.textWords)
          if (inTitle === 0 && inText === 0) {
            matches = false
            break
          }
          if (inTitle === 0) titleCovers = false
          score += Math.max(inTitle * 2, inText)
        }
        if (matches) hits.push({ file, score, titleCovers })
      }
      hits.sort((a, b) => b.score - a.score || b.file.mtime - a.file.mtime)
      return hits.slice(0, limit).map(({ file, titleCovers }) => ({
        id: file.session.id,
        title: file.session.title,
        modified: Math.round(file.mtime),
        cwd: file.session.cwd,
        snippet: titleCovers ? '' : snippet(file.session.text, query),
      }))
    },
  }
}
