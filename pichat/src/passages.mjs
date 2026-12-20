/**
 * The passage picker: a long document's pages cut into passages and
 * indexed once with SQLite FTS5 (`node:sqlite`, BM25, Porter stemming), so
 * that at send time the passages that answer the user's question reach
 * the model locally, before the turn, instead of the model reading the
 * file over several round trips.
 */
import { DatabaseSync } from 'node:sqlite'

/** @typedef {{ page: number, text: string }} Passage a piece of one page; pages count from 1 */

/** The largest passage: a few paragraphs, about 200 tokens. */
export const PASSAGE_CHARS = 800

/** What the picked passages may add up to: about three thousand tokens. */
export const PICKED_CHARS = 12000

/** Words that carry no meaning of their own in a question. */
const STOPWORDS = new Set(
  (
    'a about above after again all also am an and any are as at be been before being below between both but by ' +
    'can could did do does doing done down during each few for from further had has have having he her here hers ' +
    'him his how i if in into is it its just me more most my no nor not now of off on once only or other our out ' +
    'over own same she should so some such than that the their them then there these they this those through to ' +
    'too under until up very was we were what when where which while who whom why will with would you your yours'
  ).split(' '),
)

/** Words about the document or the asking, which would match any passage. */
const META_WORDS = new Set(
  (
    'answer article attached attachment book booklet chapter content contents describe doc docs document ' +
    'documents explain file find give guide help know let look manual overview page pages paper pdf please ' +
    'points read report say says show summarise summarize summary tell text want'
  ).split(' '),
)

/** The most words a question is searched by. */
const MAX_TERMS = 24

/**
 * Cut pages into passages: paragraphs gathered up to PASSAGE_CHARS, a new
 * passage starting at a paragraph; a paragraph longer than that is cut at
 * its lines (a line longer still, at PASSAGE_CHARS). Blank pages give none.
 *
 * @param {string[]} pages
 * @returns {Passage[]}
 */
export const passagesOf = (pages) => {
  /** @type {Passage[]} */
  const passages = []
  pages.forEach((page, i) => {
    let current = ''
    /** @param {string} piece */
    const add = (piece) => {
      const joined = current === '' ? piece : `${current}\n\n${piece}`
      if (joined.length <= PASSAGE_CHARS) {
        current = joined
        return
      }
      if (current !== '') passages.push({ page: i + 1, text: current })
      current = piece
    }
    for (const paragraph of page.split(/\n\s*\n/).map((each) => each.trim())) {
      if (paragraph === '') continue
      if (paragraph.length <= PASSAGE_CHARS) {
        add(paragraph)
        continue
      }
      if (current !== '') passages.push({ page: i + 1, text: current })
      current = ''
      for (const piece of linePieces(paragraph)) passages.push({ page: i + 1, text: piece })
    }
    if (current !== '') passages.push({ page: i + 1, text: current })
  })
  return passages
}

/**
 * @param {string} paragraph longer than PASSAGE_CHARS
 * @returns {string[]} its lines gathered up to PASSAGE_CHARS each
 */
const linePieces = (paragraph) => {
  /** @type {string[]} */
  const pieces = []
  let current = ''
  for (const whole of paragraph.split('\n')) {
    for (let at = 0; at < Math.max(whole.length, 1); at += PASSAGE_CHARS) {
      const line = whole.slice(at, at + PASSAGE_CHARS)
      const joined = current === '' ? line : `${current}\n${line}`
      if (joined.length <= PASSAGE_CHARS) {
        current = joined
      } else {
        pieces.push(current)
        current = line
      }
    }
  }
  if (current !== '') pieces.push(current)
  return pieces
}

/**
 * The words a question is searched by: letters, marks and digits, lower-
 * cased, once each, without stop words or words about the document itself.
 *
 * @param {string} question
 * @returns {string[]}
 */
export const queryTerms = (question) =>
  [
    ...new Set(
      (question.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter(
        (word) => word.length > 1 && !STOPWORDS.has(word) && !META_WORDS.has(word),
      ),
    ),
  ].slice(0, MAX_TERMS)

/**
 * Write a passage index: an FTS5 table of passages with their pages, in
 * document order. Replaces any index already at `path`.
 *
 * @param {string} path
 * @param {Passage[]} passages
 */
export const writePassageIndex = (path, passages) => {
  const db = new DatabaseSync(path)
  try {
    db.exec('DROP TABLE IF EXISTS passages')
    db.exec(
      "CREATE VIRTUAL TABLE passages USING fts5(text, page UNINDEXED, tokenize = 'porter unicode61 remove_diacritics 2')",
    )
    const insert = db.prepare('INSERT INTO passages (text, page) VALUES (?, ?)')
    db.exec('BEGIN')
    for (const passage of passages) insert.run(passage.text, passage.page)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

/**
 * The passages that best answer a question: those holding at least half
 * of its words (stemmed, so "charging" counts for "charge") and at most
 * one fewer than the passage holding the most; for a question of one or
 * two words, as many as the passage holding the most. Best first by BM25
 * until the next would pass the budget, then put back in document order.
 * A passage sharing one common word with the question is noise when
 * others hold more of it.
 *
 * @param {string} path a passage index
 * @param {string} question
 * @param {number} [budget] characters the passages may add up to
 * @returns {Passage[]} none when no word of the question is in the document
 */
export const pickPassages = (path, question, budget = PICKED_CHARS) => {
  const terms = queryTerms(question)
  if (terms.length === 0) return []
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const ranked = /** @type {Array<{ id: number, page: number, text: string }>} */ (
      db
        .prepare(
          'SELECT rowid AS id, page, text FROM passages WHERE passages MATCH ? ORDER BY bm25(passages)',
        )
        .all(terms.map((term) => `"${term}"`).join(' OR '))
    )
    const holding = db.prepare('SELECT rowid AS id FROM passages WHERE passages MATCH ?')
    /** @type {Map<number, number>} */
    const shared = new Map()
    for (const term of terms) {
      for (const row of /** @type {Array<{ id: number }>} */ (holding.all(`"${term}"`))) {
        shared.set(row.id, (shared.get(row.id) ?? 0) + 1)
      }
    }
    const best = Math.max(0, ...shared.values())
    const needed = terms.length <= 2 ? best : Math.max(Math.ceil(terms.length / 2), best - 1)
    /** @type {typeof ranked} */
    const kept = []
    let used = 0
    for (const passage of ranked.filter((each) => (shared.get(each.id) ?? 0) >= needed)) {
      if (used + passage.text.length > budget) break
      kept.push(passage)
      used += passage.text.length
    }
    return kept.sort((a, b) => a.id - b.id).map(({ page, text }) => ({ page, text }))
  } finally {
    db.close()
  }
}

/**
 * Passages written as the model reads them: each page's passages under
 * one `--- page N of M ---` line, gaps between them shown as `[…]`.
 *
 * @param {Passage[]} passages in document order
 * @param {number} pageCount
 * @returns {string}
 */
export const pickedText = (passages, pageCount) => {
  /** @type {Map<number, string[]>} */
  const byPage = new Map()
  for (const { page, text } of passages) byPage.set(page, [...(byPage.get(page) ?? []), text])
  return [...byPage]
    .map(([page, texts]) => `--- page ${page} of ${pageCount} ---\n${texts.join('\n[…]\n')}\n`)
    .join('\n')
}

/**
 * The opening pages, as many as fit the budget; a first page longer than
 * the budget is cut to fit.
 *
 * @param {string[]} pages
 * @param {number} [budget] characters
 * @returns {Passage[]}
 */
export const openingPages = (pages, budget = PICKED_CHARS) => {
  /** @type {Passage[]} */
  const opening = []
  let left = budget
  for (const [i, page] of pages.entries()) {
    if (left <= 0) break
    if (page.length > left) {
      if (opening.length === 0) opening.push({ page: i + 1, text: page.slice(0, left) })
      break
    }
    opening.push({ page: i + 1, text: page })
    left -= page.length
  }
  return opening
}
