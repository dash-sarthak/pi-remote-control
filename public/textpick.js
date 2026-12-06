/**
 * Visual mode: picking exact text in the chat, by character, word,
 * sentence or paragraph; the pure part of the thumb-trackpad selection. Text is the transcript flattened to one string,
 * with a line break between blocks (paragraphs, list items, messages); a
 * pick is a half-open range of it with one end that moves.
 *
 * @typedef {{ from: number, to: number, moving: 'start' | 'end' }} Pick
 * @typedef {'char' | 'word' | 'sentence' | 'paragraph'} Boundary what an end
 *   passed, weakest to strongest; the haptic follows it
 * @typedef {'char' | 'word' | 'sentence' | 'paragraph'} Step how far one step
 *   of an end goes
 */

/** @typedef {{ from: number, to: number }} Span */

/**
 * Layouts of recent texts: a slide asks for the same text's words at every
 * touch move, so they are worked out once per text, not per move.
 *
 * @type {Map<string, { words: Span[], sentences: number[] }>}
 */
const cache = new Map()

/**
 * Words and sentence starts of `text`, worked out once per text.
 *
 * @param {string} text
 * @returns {{ words: Span[], sentences: number[] }}
 */
const layout = (text) => {
  const known = cache.get(text)
  if (known !== undefined) return known
  /** @type {Span[]} */
  const words = []
  for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    if (part.isWordLike) words.push({ from: part.index, to: part.index + part.segment.length })
  }
  const sentences = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)]
    .map((part) => part.index)
    .filter((index) => index > 0)
  if (cache.size > 8) cache.clear()
  const laid = { words, sentences }
  cache.set(text, laid)
  return laid
}

/**
 * The word at `offset`; between words, the next one; past the last, the last.
 *
 * @param {Span[]} words
 * @param {number} offset
 * @returns {Span | undefined}
 */
const wordNear = (words, offset) => words.find((word) => offset < word.to) ?? words.at(-1)

/**
 * The word under the finger, as a fresh pick moving its end.
 *
 * @param {string} text
 * @param {number} offset
 * @returns {Pick | null} null when the text holds no words
 */
export const wordAt = (text, offset) => {
  const word = wordNear(layout(text).words, offset)
  return word === undefined ? null : { from: word.from, to: word.to, moving: 'end' }
}

/**
 * The strongest boundary between two offsets: a line break is a
 * paragraph, a sentence start a sentence, a space or punctuation a word,
 * anything else a character.
 *
 * @param {string} text
 * @param {number} a
 * @param {number} b
 * @returns {Boundary}
 */
export const boundaryOf = (text, a, b) => {
  const low = Math.min(a, b)
  const high = Math.max(a, b)
  const between = text.slice(low, high)
  if (between.includes('\n')) return 'paragraph'
  if (layout(text).sentences.some((start) => start > low && start <= high)) return 'sentence'
  return /[^\p{L}\p{N}_]/u.test(between) ? 'word' : 'char'
}

/** @type {Record<Boundary, number>} */
const STRENGTH = { char: 0, word: 1, sentence: 2, paragraph: 3 }

/**
 * Where an end may land for a step size: ends land on the ends of units,
 * starts on their starts. Sentences and paragraphs without their
 * surrounding spaces.
 *
 * @param {string} text
 * @param {Exclude<Step, 'char'>} step
 * @returns {Span[]}
 */
const unitsOf = (text, step) => {
  const { words, sentences } = layout(text)
  if (step === 'word') return words
  /** @type {number[]} */
  const cuts = [0]
  if (step === 'sentence') cuts.push(...sentences)
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) cuts.push(at + 1)
  cuts.sort((a, b) => a - b)
  return cuts
    .map((cut, i) => trimmed(text, cut, cuts[i + 1] ?? text.length))
    .filter((span) => span.to > span.from)
}

/**
 * Where a range of text starts and ends without its surrounding spaces.
 *
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @returns {Span}
 */
const trimmed = (text, from, to) => {
  let start = from
  let end = to
  while (start < end && /\s/.test(text.charAt(start))) start++
  while (end > start && /\s/.test(text.charAt(end - 1))) end--
  return { from: start, to: end }
}

/**
 * Slide the moving end `steps` steps (negative: back) of a size: a
 * character, or to the next word, sentence or paragraph edge. Neither end
 * passes the other, so at least a character stays picked.
 *
 * @param {string} text
 * @param {Pick} pick
 * @param {number} steps
 * @param {Step} [size]
 * @returns {{ pick: Pick, crossed: Boundary | null }} the new pick and the
 *   strongest boundary the end passed; null when it did not move
 */
export const moveBy = (text, pick, steps, size = 'word') => {
  const units = size === 'char' ? [] : unitsOf(text, size)
  /** @type {Boundary | null} */
  let crossed = null
  let { from, to } = pick
  for (let step = 0; step < Math.abs(steps); step++) {
    const forward = steps > 0
    const was = pick.moving === 'end' ? to : from
    /** @type {number | undefined} */
    let next
    if (size === 'char') {
      next = was + (forward ? 1 : -1)
      if (pick.moving === 'end' ? next <= from || next > text.length : next >= to || next < 0) {
        next = undefined
      }
    } else if (pick.moving === 'end') {
      next = forward
        ? units.find((unit) => unit.to > to)?.to
        : units.findLast((unit) => unit.to < to && unit.to > from)?.to
    } else {
      next = forward
        ? units.find((unit) => unit.from > from && unit.from < to)?.from
        : units.findLast((unit) => unit.from < from)?.from
    }
    if (next === undefined) break
    if (pick.moving === 'end') to = next
    else from = next
    const kind = boundaryOf(text, was, next)
    if (crossed === null || STRENGTH[kind] > STRENGTH[crossed]) crossed = kind
  }
  return { pick: { from, to, moving: pick.moving }, crossed }
}

/**
 * The other end moves from now on.
 *
 * @param {Pick} pick
 * @returns {Pick}
 */
export const swapEnds = (pick) => ({ ...pick, moving: pick.moving === 'end' ? 'start' : 'end' })

/**
 * Move the moving end to a tapped word. The other end stays put; tapping
 * beyond it turns the pick around, so the tapped side keeps moving.
 *
 * @param {string} text
 * @param {Pick} pick
 * @param {number} offset
 * @returns {Pick}
 */
export const jumpTo = (text, pick, offset) => {
  const { words } = layout(text)
  const word = wordNear(words, offset)
  if (word === undefined) return pick
  if (pick.moving === 'end') {
    if (word.to > pick.from) return { from: pick.from, to: word.to, moving: 'end' }
    const anchor = wordNear(words, pick.from)?.to ?? pick.to
    return { from: word.from, to: anchor, moving: 'start' }
  }
  if (word.from < pick.to) return { from: word.from, to: pick.to, moving: 'start' }
  const anchor = words.findLast((each) => each.to <= pick.to)?.from ?? pick.from
  return { from: anchor, to: word.to, moving: 'end' }
}

/**
 * @param {string} text
 * @param {Pick} pick
 * @returns {string}
 */
export const pickedText = (text, pick) => text.slice(pick.from, pick.to)

/**
 * Picked text as a quote opening a message to pi: every line marked as
 * quoted, then a blank line for the question.
 *
 * @param {string} picked
 * @returns {string}
 */
export const asQuote = (picked) =>
  `${picked
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')}\n\n`
