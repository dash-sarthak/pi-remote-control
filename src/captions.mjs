/**
 * Captions as the model reads them: timed lines out of YouTube's json3 or
 * a WebVTT/SubRip file, gathered into paragraphs that each open with the
 * time they are said; the picking of one language's track out of a video's
 * list; and the clock times, both directions.
 *
 * @typedef {{ startMs: number, endMs: number, text: string }} Cue
 * @typedef {{ startMs: number, text: string }} Paragraph
 * @typedef {{ code: string, kind: 'manual' | 'auto', name: string, url: string, ext: string, data?: string, default?: boolean }} Track
 */

/** A paragraph closes after a sentence once it has grown this long. */
export const PARAGRAPH_CHARS = 320

/** No paragraph grows past this, sentence end or not. */
export const PARAGRAPH_LIMIT = 700

/** How long after its last timed word a caption line is taken to end. */
const WORD_TAIL_MS = 500

const SENTENCE_END = /[.?!…。？！।॥؟]["'”’)\]]*$/

/** @param {unknown} value @param {number} fallback */
const numberOr = (value, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

/**
 * One caption line's text: tags and styling dropped, entities decoded,
 * runs of spaces folded.
 *
 * @param {string} raw
 * @returns {string}
 */
export const cleanLine = (raw) =>
  raw
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&(amp|apos|quot|lt|gt|nbsp);/g, (_, name) => {
      switch (name) {
        case 'amp':
          return '&'
        case 'apos':
          return "'"
        case 'quot':
          return '"'
        case 'lt':
          return '<'
        case 'gt':
          return '>'
        default:
          return ' '
      }
    })
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Timed lines from YouTube's json3 caption format, in order. Each event
 * carries new words only, so they are taken as they come; the window
 * breaks between them are a bare newline and give nothing. A line lasts
 * its stated duration; one without a duration ends with its last timed
 * word.
 *
 * @param {unknown} json a parsed json3 document
 * @returns {Cue[]}
 */
export const cuesOfJson3 = (json) => {
  const events =
    json !== null &&
    typeof json === 'object' &&
    Array.isArray(/** @type {{ events?: unknown }} */ (json).events)
      ? /** @type {{ events: unknown[] }} */ (json).events
      : []
  /** @type {Cue[]} */
  const cues = []
  for (const event of events) {
    if (
      event === null ||
      typeof event !== 'object' ||
      !Array.isArray(/** @type {{ segs?: unknown }} */ (event).segs)
    )
      continue
    /** @type {{ tStartMs?: unknown, dDurationMs?: unknown, segs: Array<{ utf8?: unknown, tOffsetMs?: unknown }> }} */
    const line = /** @type {any} */ (event)
    const text = cleanLine(
      line.segs.map((seg) => (typeof seg?.utf8 === 'string' ? seg.utf8 : '')).join(''),
    )
    if (text === '') continue
    const startMs = numberOr(line.tStartMs, 0)
    const durationMs = numberOr(line.dDurationMs, 0)
    const lastWordMs = numberOr(line.segs.at(-1)?.tOffsetMs, 0)
    cues.push({
      startMs,
      endMs: startMs + (durationMs > 0 ? durationMs : lastWordMs + WORD_TAIL_MS),
      text,
    })
  }
  return cues
}

/**
 * Timed lines from a WebVTT or SubRip file, in order: each cue's text
 * lines joined, without tags or entities.
 *
 * @param {string} text
 * @returns {Cue[]}
 */
export const cuesOfVtt = (text) => {
  /** @type {Cue[]} */
  const cues = []
  for (const block of text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((line) => line.includes('-->'))
    if (at === -1) continue
    const [from, to] = (lines[at] ?? '').split('-->')
    const startMs = from === undefined ? null : stampMs(from)
    const endMs = to === undefined ? null : stampMs(to.trim().split(/\s+/)[0] ?? '')
    if (startMs === null || endMs === null) continue
    const body = cleanLine(lines.slice(at + 1).join(' '))
    if (body === '') continue
    cues.push({ startMs, endMs, text: body })
  }
  return cues
}

/**
 * A caption file's clock time, `hh:mm:ss.mmm`, to the millisecond.
 *
 * @param {string} text
 * @returns {number | null} null for anything else
 */
const stampMs = (text) => {
  const parts = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(text.trim())
  if (parts === null) return null
  const minutes = Number(parts[1] || 0) * 60 + Number(parts[2])
  return (minutes * 60 + Number(parts[3])) * 1000 + Number((parts[4] ?? '').padEnd(3, '0'))
}

/**
 * Cues gathered into paragraphs: a paragraph closes after a sentence once
 * it has grown to PARAGRAPH_CHARS, and where no sentence ends, at the cue
 * that would take it past PARAGRAPH_LIMIT. Every cue lands in exactly one
 * paragraph, in order.
 *
 * @param {Cue[]} cues
 * @returns {Paragraph[]}
 */
export const paragraphs = (cues) => {
  /** @type {Paragraph[]} */
  const made = []
  let startMs = 0
  let text = ''
  /** Close the paragraph being gathered, if it holds anything. */
  const close = () => {
    if (text !== '') made.push({ startMs, text })
    text = ''
  }
  for (const cue of cues) {
    if (text !== '' && text.length + 1 + cue.text.length > PARAGRAPH_LIMIT) close()
    if (text === '') startMs = cue.startMs
    text = text === '' ? cue.text : `${text} ${cue.text}`
    if (text.length >= PARAGRAPH_CHARS && SENTENCE_END.test(text)) close()
  }
  close()
  return made
}

/**
 * A clock time as people write them: `m:ss` under an hour, `h:mm:ss` from
 * an hour on.
 *
 * @param {number} ms
 * @returns {string}
 */
export const clock = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`
}

/**
 * A clock time to milliseconds: `h:mm:ss` or `m:ss`, each with an optional
 * fraction of a second, or a number of seconds.
 *
 * @param {string} text
 * @returns {number | null} null for anything that is not a clock time
 */
export const parseClock = (text) => {
  const trimmed = text.trim()
  const colon = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(trimmed)
  if (colon !== null) {
    if (Number(colon[3]) >= 60) return null
    const seconds = Number(colon[1] || 0) * 3600 + Number(colon[2]) * 60 + Number(colon[3])
    return seconds * 1000 + Number((colon[4] ?? '').padEnd(3, '0'))
  }
  const bare = /^(\d+(?:\.\d+)?)\s*(?:s|sec(?:onds?)?)?$/.exec(trimmed)
  return bare === null ? null : Number(bare[1]) * 1000
}

/**
 * A from-to range of the video, `from-to`, either end open (`from-`,
 * `-to`): an open start is the beginning, an open end the video's length.
 *
 * @param {string} text
 * @param {number} durationMs what an open end means
 * @returns {{ fromMs: number, toMs: number } | null} null when it is not a range, or ends before it starts
 */
export const parseRange = (text, durationMs) => {
  const parts = /^\s*([\d:.,]*)\s*-\s*([\d:.,]*)\s*$/.exec(text)
  if (parts === null) return null
  const open = parts[1] ?? ''
  const close = parts[2] ?? ''
  if (open === '' && close === '') return null
  const fromMs = open === '' ? 0 : parseClock(open)
  const toMs = close === '' ? durationMs : parseClock(close)
  if (fromMs === null || toMs === null || toMs <= fromMs) return null
  return { fromMs, toMs }
}

/** A clock time standing alone in a line: not part of a date or a longer number. */
const CHAPTER_STAMP = /(?<![\dT:.])(?:(\d{1,3}):)?\d{1,2}:\d{2}(?![\d:.])/g

/**
 * The chapters a description lists, one per line, each with a single clock
 * time at its start or its end. YouTube shows chapters from three or more
 * that open the video, so fewer, or a first one later than half a minute
 * in, are not chapters.
 *
 * @param {string} description
 * @returns {Array<{ startMs: number, title: string }>}
 */
export const chaptersOf = (description) => {
  /** @type {Array<{ startMs: number, title: string }>} */
  const chapters = []
  for (const line of description.split(/\r?\n/)) {
    const stamps = [...line.matchAll(CHAPTER_STAMP)]
    const stamp = stamps.length === 1 ? stamps[0]?.[0] : undefined
    if (stamp === undefined) continue
    const startMs = parseClock(stamp)
    if (startMs === null) continue
    const edges = /^[-–—:·•|=*\s()[\]]+|[-–—:·•|=*\s()[\]]+$/g
    const title = cleanLine(line.replace(stamp, ' ')).replace(edges, '').slice(0, 120)
    if (title !== '') chapters.push({ startMs, title })
  }
  if (chapters.length < 3 || (chapters.at(0)?.startMs ?? 0) > 30_000) return []
  return chapters
}

/**
 * @param {string} code a language code
 * @returns {string} its language, without the region
 */
const primaryOf = (code) => code.toLowerCase().split('-')[0] ?? code.toLowerCase()

/**
 * The caption track to read: the asked language's own one, then one of the
 * same language with another region, a track made by hand before an
 * automatic one. Asked for nothing, or for a language that is not there:
 * English made by hand, else the video's own track, else the first made by
 * hand, else the first there is. `asked` says whether the track is in the
 * language asked for.
 *
 * @template {{ code: string, kind: 'manual' | 'auto', default?: boolean }} T
 * @param {T[]} tracks
 * @param {string | undefined} lang
 * @returns {{ track: T | null, asked: boolean }}
 */
export const pickTrack = (tracks, lang) => {
  /** @param {string} code @param {(track: T, code: string) => boolean} same */
  const first = (code, same) =>
    tracks.find((track) => track.kind === 'manual' && same(track, code)) ??
    tracks.find((track) => same(track, code)) ??
    null
  const chosen =
    lang === undefined
      ? null
      : first(lang, (track, code) => track.code.toLowerCase() === code.toLowerCase())
  if (chosen !== null) return { track: chosen, asked: true }
  const family =
    lang === undefined
      ? null
      : first(lang, (track, code) => primaryOf(track.code) === primaryOf(code))
  if (family !== null) return { track: family, asked: true }
  const english = tracks.find((track) => track.kind === 'manual' && primaryOf(track.code) === 'en')
  return {
    track: english ?? tracks.find((track) => track.default === true) ?? first('', () => true),
    asked: false,
  }
}
