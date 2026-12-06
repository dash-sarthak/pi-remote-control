/**
 * Picking exact text in the chat, word by word: the pure part of the
 * thumb-trackpad selection. Text is the transcript flattened to one string,
 * with a line break between blocks (paragraphs, list items, messages); a
 * pick is a half-open range of it with one end that moves.
 *
 * @typedef {{ from: number, to: number, moving: 'start' | 'end' }} Pick
 * @typedef {'word' | 'sentence' | 'paragraph'} Boundary what an end passed,
 *   weakest to strongest; the haptic follows it
 * @typedef {'word' | 'sentence' | 'paragraph' | 'all'} Unit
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
 * paragraph, a sentence start a sentence, anything else a word.
 *
 * @param {string} text
 * @param {number} a
 * @param {number} b
 * @returns {Boundary}
 */
const boundaryBetween = (text, a, b) => {
  const low = Math.min(a, b)
  const high = Math.max(a, b)
  if (text.slice(low, high).includes('\n')) return 'paragraph'
  return layout(text).sentences.some((start) => start > low && start <= high) ? 'sentence' : 'word'
}

/** @type {Record<Boundary, number>} */
const STRENGTH = { word: 1, sentence: 2, paragraph: 3 }

/**
 * Slide the moving end `steps` words (negative: back). The end lands on
 * word ends, the start on word starts; neither passes the other, so at
 * least one word stays picked.
 *
 * @param {string} text
 * @param {Pick} pick
 * @param {number} steps
 * @returns {{ pick: Pick, crossed: Boundary | null }} the new pick and the
 *   strongest boundary the end passed; null when it did not move
 */
export const moveBy = (text, pick, steps) => {
  const { words } = layout(text)
  /** @type {Boundary | null} */
  let crossed = null
  let { from, to } = pick
  for (let step = 0; step < Math.abs(steps); step++) {
    const forward = steps > 0
    const was = pick.moving === 'end' ? to : from
    const next =
      pick.moving === 'end'
        ? forward
          ? words.find((word) => word.to > to)?.to
          : words.findLast((word) => word.to < to && word.to > from)?.to
        : forward
          ? words.find((word) => word.from > from && word.from < to)?.from
          : words.findLast((word) => word.from < from)?.from
    if (next === undefined) break
    if (pick.moving === 'end') to = next
    else from = next
    const kind = boundaryBetween(text, was, next)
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
 * Grow a pick to whole units: the words, sentences or paragraphs it
 * touches, or all the text.
 *
 * @param {string} text
 * @param {Pick} pick
 * @param {Unit} unit
 * @returns {Pick}
 */
export const grow = (text, pick, unit) => {
  const { words, sentences } = layout(text)
  /** @type {Span} */
  let span
  if (unit === 'all') span = trimmed(text, 0, text.length)
  else if (unit === 'paragraph') {
    const end = text.indexOf('\n', pick.to)
    span = trimmed(text, text.lastIndexOf('\n', pick.from - 1) + 1, end === -1 ? text.length : end)
  } else if (unit === 'sentence') {
    const starts = [0, ...sentences]
    const from = starts.findLast((start) => start <= pick.from) ?? 0
    const to = starts.find((start) => start >= pick.to) ?? text.length
    span = trimmed(text, from, to)
  } else {
    span = {
      from: wordNear(words, pick.from)?.from ?? pick.from,
      to: wordNear(words, Math.max(pick.from, pick.to - 1))?.to ?? pick.to,
    }
  }
  return { ...span, moving: pick.moving }
}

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
