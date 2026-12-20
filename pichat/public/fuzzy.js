/**
 * Fuzzy word matching shared by the server's chat search (ranking) and the
 * UI (highlighting), so both agree on what a query matches. Pure.
 *
 * A query is split into terms; a term matches a word exactly, as a prefix
 * (typing in progress), inside it (three letters or more), or with typos:
 * one edit from four letters, two from eight, where swapping neighbouring
 * letters counts as one edit.
 */

const WORD = /[\p{L}\p{N}]+/gu

/**
 * @param {string} text
 * @returns {string} lower case without accents
 */
export const normalize = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * @param {string} query
 * @returns {string[]} the query's normalized words
 */
export const terms = (query) => normalize(query).match(WORD) ?? []

/**
 * @param {string} text
 * @returns {string[]} the text's normalized words, in order, with repeats
 */
export const words = (text) => normalize(text).match(WORD) ?? []

/**
 * @param {number} length term length
 * @returns {number} typos tolerated for a term that long
 */
const typoBudget = (length) => (length >= 8 ? 2 : length >= 4 ? 1 : 0)

/** Reused DP rows; the matcher is synchronous, so sharing is safe. */
let rows = [new Int32Array(32), new Int32Array(32), new Int32Array(32)]

/**
 * Optimal-string-alignment distances (Damerau without repeated edits) from
 * `term` to the whole of `word` and to its best prefix whose length is
 * within `max` of the term's — one bounded pass, abandoned once every
 * alignment exceeds `max`.
 *
 * @param {string} term
 * @param {string} word
 * @param {number} max
 * @returns {{ whole: number, prefix: number }} each `max + 1` when beyond `max`
 */
const distances = (term, word, max) => {
  const over = { whole: max + 1, prefix: max + 1 }
  const width = word.length + 1
  if ((rows[0]?.length ?? 0) < width) rows = [0, 1, 2].map(() => new Int32Array(width * 2))
  let [before, previous, current] = /** @type {[Int32Array, Int32Array, Int32Array]} */ (rows)
  for (let j = 0; j < width; j++) previous[j] = j
  for (let i = 1; i <= term.length; i++) {
    current[0] = i
    let rowMin = i
    for (let j = 1; j < width; j++) {
      const cost = term[i - 1] === word[j - 1] ? 0 : 1
      let value = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      )
      if (i > 1 && j > 1 && term[i - 1] === word[j - 2] && term[i - 2] === word[j - 1]) {
        value = Math.min(value, (before[j - 2] ?? 0) + 1)
      }
      current[j] = value
      if (value < rowMin) rowMin = value
    }
    if (rowMin > max) return over
    ;[before, previous, current] = [previous, current, before]
  }
  const whole = previous[word.length] ?? max + 1
  let prefix = max + 1
  const from = Math.max(1, term.length - max)
  const to = Math.min(word.length - 1, term.length + max)
  for (let j = from; j <= to; j++) prefix = Math.min(prefix, previous[j] ?? max + 1)
  return { whole: Math.min(whole, max + 1), prefix }
}

/**
 * Whether `term` is `word` with two neighbouring letters swapped.
 *
 * @param {string} term
 * @param {string} word
 * @returns {boolean}
 */
const isSwap = (term, word) => {
  if (term.length !== word.length) return false
  const at = [...term].findIndex((letter, i) => letter !== word[i])
  return (
    at >= 0 &&
    term[at] === word[at + 1] &&
    term[at + 1] === word[at] &&
    term.slice(at + 2) === word.slice(at + 2)
  )
}

/**
 * How well one normalized query term matches one normalized word.
 *
 * @param {string} term
 * @param {string} word
 * @returns {number} 1 exact, 0.8 prefix, 0.55 inside, 0.5–0.35 with
 *   typos (whole word, then typed prefix), 0 no match
 */
export const termScore = (term, word) => {
  if (term === word) return 1
  if (word.startsWith(term)) return 0.8
  if (term.length >= 3 && word.includes(term)) return 0.55
  if (term.length === 3) return isSwap(term, word) ? 0.5 : 0
  const budget = typoBudget(term.length)
  if (budget === 0 || word.length < term.length - budget) return 0
  const { whole, prefix } = distances(term, word, budget)
  if (whole <= budget) return 0.5 - 0.1 * (whole - 1)
  return prefix <= budget ? 0.45 - 0.1 * (prefix - 1) : 0
}

/**
 * The spans of `text` whose words match any term of `query`, for
 * highlighting.
 *
 * @param {string} text
 * @param {string} query
 * @returns {Array<[number, number]>} [start, end) offsets into `text`, in order
 */
export const highlightRanges = (text, query) => {
  const wanted = terms(query)
  if (wanted.length === 0) return []
  /** @type {Array<[number, number]>} */
  const ranges = []
  for (const match of text.matchAll(WORD)) {
    const word = normalize(match[0])
    if (wanted.some((term) => termScore(term, word) > 0)) {
      ranges.push([match.index, match.index + match[0].length])
    }
  }
  return ranges
}
