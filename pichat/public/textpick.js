/**
 * Visual mode: picking exact text in the chat, by character, word,
 * sentence or paragraph; the pure part of the thumb-trackpad selection. Text is the transcript flattened to one string,
 * with a line break between blocks (paragraphs, list items, messages); a
 * pick is a half-open range of it with one end that moves. The first
 * word picked is its anchor: it stays picked, and the moving end grows
 * the pick on either side of it, passing it to grow the other way.
 *
 * @typedef {{ from: number, to: number, moving: 'start' | 'end', anchor: Span }} Pick
 *   while the end moves, `from` is the anchor's start; while the start
 *   moves, `to` is the anchor's end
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
  return word === undefined
    ? null
    : { from: word.from, to: word.to, moving: 'end', anchor: { from: word.from, to: word.to } }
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
 * character, or to the next word, sentence or paragraph edge. Moving back
 * toward the anchor shrinks the pick down to it, by character into it;
 * the next step passes it and the other end moves on, growing the pick on
 * the anchor's other side.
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
  const { anchor } = pick
  /** @type {Boundary | null} */
  let crossed = null
  let { from, to, moving } = pick
  for (let step = 0; step < Math.abs(steps); step++) {
    const forward = steps > 0
    const was = moving === 'end' ? to : from
    /** @type {number | undefined} */
    let next
    let turns = false
    if (moving === 'end' && forward) {
      next = size === 'char' ? to + 1 : units.find((unit) => unit.to > to)?.to
    } else if (moving === 'start' && !forward) {
      next = size === 'char' ? from - 1 : units.findLast((unit) => unit.from < from)?.from
    } else if (moving === 'end') {
      next = size === 'char' ? to - 1 : units.findLast((unit) => unit.to < to && unit.to > from)?.to
      if (next === undefined || next <= from) {
        turns = true
        next =
          size === 'char'
            ? anchor.from - 1
            : units.findLast((unit) => unit.from < anchor.from)?.from
      }
    } else {
      next =
        size === 'char' ? from + 1 : units.find((unit) => unit.from > from && unit.from < to)?.from
      if (next === undefined || next >= to) {
        turns = true
        next = size === 'char' ? anchor.to + 1 : units.find((unit) => unit.to > anchor.to)?.to
      }
    }
    if (next === undefined || next < 0 || next > text.length) break
    if (turns) {
      moving = moving === 'end' ? 'start' : 'end'
      from = moving === 'start' ? next : anchor.from
      to = moving === 'start' ? anchor.to : next
    } else if (moving === 'end') to = next
    else from = next
    const kind = boundaryOf(text, was, next)
    if (crossed === null || STRENGTH[kind] > STRENGTH[crossed]) crossed = kind
  }
  return { pick: { from, to, moving, anchor }, crossed }
}

/**
 * The other end moves from now on: the word at the end that was moving
 * becomes the anchor.
 *
 * @param {string} text
 * @param {Pick} pick
 * @returns {Pick}
 */
export const swapEnds = (text, pick) => {
  const { words } = layout(text)
  if (pick.moving === 'end') {
    const word = wordNear(words, Math.max(pick.from, pick.to - 1))
    const anchor = { from: Math.max(pick.from, word?.from ?? pick.from), to: pick.to }
    return { ...pick, moving: 'start', anchor }
  }
  const word = wordNear(words, pick.from)
  const anchor = { from: pick.from, to: Math.min(pick.to, word?.to ?? pick.to) }
  return { ...pick, moving: 'end', anchor }
}

/**
 * Move the moving end to a tapped word: below the anchor the end moves,
 * above it the start; the anchor stays picked.
 *
 * @param {string} text
 * @param {Pick} pick
 * @param {number} offset
 * @returns {Pick}
 */
export const jumpTo = (text, pick, offset) => {
  const word = wordNear(layout(text).words, offset)
  if (word === undefined) return pick
  const { anchor } = pick
  return word.from >= anchor.from
    ? { from: anchor.from, to: Math.max(word.to, anchor.to), moving: 'end', anchor }
    : { from: word.from, to: anchor.to, moving: 'start', anchor }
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
