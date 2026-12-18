/**
 * The `watch_video` tool: a video read by its captions, in about a second,
 * and, for a model with eyes, seen coarse: YouTube's storyboard sheets,
 * every tile stamped with its time. It returns the transcript with
 * `[m:ss]` timestamps, the video's title, channel, length, publish date,
 * description and chapters, the segments SponsorBlock marks, and keeps
 * what it fetched under `root` — a video is watched from the network once
 * a day at most, a transcript too long for one message is read again from
 * the file, a range at a time, and the stamped sheets are kept beside the
 * video once made. YouTube goes through its own player API (`youtube.mjs`);
 * whatever refuses it, and every other site, goes through yt-dlp
 * (`yt-dlp.mjs`).
 *
 * @typedef {{ code: string, kind: 'manual' | 'auto', name: string }} KeptTrack
 * @typedef {{
 *   key: string, id: string, url: string, title: string, channel: string,
 *   durationSeconds: number | null, views: number | null, likes: number | null,
 *   publishedAt: string | null, description: string, live: boolean, fetchedAt: number,
 *   source: 'youtube' | 'yt-dlp', tracks: KeptTrack[],
 *   transcripts: Record<string, { kind: 'manual' | 'auto', name: string, cues: import('./captions.mjs').Cue[] }>,
 *   storyboards: import('./storyboards.mjs').Storyboard[], segments: import('./sponsorblock.mjs').Segment[],
 *   upload?: { id: string, path: string, heard: string, shots: number, sheets: number },
 * }} Watched one video as kept under `root`; `upload` marks one the user uploaded (`src/local-video.mjs`)
 * @typedef {{ title?: string, url?: string, lang?: string, path?: string, fromMs?: number, toMs?: number, chars?: number, part?: [number, number], sheets?: number }} WatchDetails
 * @typedef {{ type: 'text', text: string } | { type: 'image', data: string, mimeType: string }} ToolContent
 * @typedef {{ content: ToolContent[], details: WatchDetails, isError?: boolean }} ToolResult
 * @typedef {{ startMs: number, line: string }} Line a paragraph of the transcript, stamped
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { chaptersOf, clock, paragraphs, parseRange, pickTrack } from './captions.mjs'
import { stamp } from './ffmpeg.mjs'
import { segmentLabel } from './sponsorblock.mjs'
import { labelsOf, tilesOf } from './storyboards.mjs'
import { prosodyLine } from './video-index.mjs'
import { videoReference, videoReferences } from './youtube.mjs'

/** A transcript up to this many characters goes into one message: about three hours of speech. */
export const INLINE_CHARS = 160_000

/** An uploaded video goes by the first sixteen characters of its sha256 (`src/local-video.mjs`). */
const UPLOAD_KEY = /^[0-9a-f]{16}$/

/** A video watched this recently is not asked of the network again. */
export const FRESH_MS = 24 * 60 * 60_000

/** How many video links in one message are watched ahead of the model. */
export const WARM_LINKS = 3

/** How many storyboard sheets one watch shows; a longer video's are spaced evenly. */
export const MAX_SHEETS = 6

/** A throttled sheet download waits this long before its one retry. */
export const RETRY_MS = 1500
const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))

const DESCRIPTION_CHARS = 1200
const LISTED_LANGUAGES = 20
const LISTED_CHAPTERS = 40

/** A failure the model can read and act on. */
class WatchError extends Error {}

/** A video YouTube serves with no caption track at all: not a failure to retry elsewhere. */
class NoCaptions extends Error {
  /**
   * @param {{ title: string, url: string, live: boolean }} video
   */
  constructor(video) {
    super(`${video.title} has no captions`)
    this.video = video
  }
}

/**
 * @param {unknown} error
 * @returns {string} what an error says, on one line
 */
const reason = (error) =>
  (error instanceof Error ? error.message : String(error)).trim().split('\n')[0] ?? ''

/**
 * @param {number} n a count
 * @returns {string} `25.7M`, `574K`, `12`
 */
const compact = (n) => {
  if (n >= 1e6) return `${Number((n / 1e6).toFixed(1))}M`
  if (n >= 1e3) return `${Number((n / 1e3).toFixed(1))}K`
  return String(n)
}

/**
 * The start of a description: blank runs folded, cut at DESCRIPTION_CHARS.
 *
 * @param {string} description
 * @returns {string}
 */
const excerpt = (description) => {
  const folded = description.replace(/\n{3,}/g, '\n\n').trim()
  return folded.length <= DESCRIPTION_CHARS
    ? folded
    : `${folded.slice(0, DESCRIPTION_CHARS)}\n… (the first ${DESCRIPTION_CHARS} of ${folded.length} characters)`
}

/**
 * The transcript as stamped paragraphs, one per line.
 *
 * @param {import('./captions.mjs').Cue[]} cues
 * @returns {Line[]}
 */
const linesOf = (cues) =>
  paragraphs(cues).map((paragraph) => ({
    startMs: paragraph.startMs,
    line: `[${clock(paragraph.startMs)}] ${paragraph.text}`,
  }))

/**
 * Lines cut into parts that each fit a message: `budget` characters,
 * counting a newline per line; a part always holds one line at least.
 *
 * @param {Line[]} lines
 * @param {number} budget
 * @returns {Line[][]}
 */
const partsOf = (lines, budget) => {
  /** @type {Line[][]} */
  const parts = [[]]
  let size = 0
  for (const line of lines) {
    const current = parts.at(-1)
    if (current === undefined) continue
    if (size + line.line.length + 1 > budget && current.length > 0) {
      parts.push([line])
      size = line.line.length + 1
      continue
    }
    current.push(line)
    size += line.line.length + 1
  }
  return parts
}

/**
 * A map of the other languages a video has captions in.
 *
 * @param {Watched} watched
 * @param {string} read the language being read
 * @returns {string} `Other languages: …`, empty when there are none
 */
const otherLanguages = (watched, read) => {
  const others = [...new Set(watched.tracks.map((track) => track.code))].filter(
    (code) => code !== read,
  )
  if (others.length === 0) return ''
  const shown = others.slice(0, LISTED_LANGUAGES)
  const rest = others.length - shown.length
  return `Other languages: ${shown.join(', ')}${rest > 0 ? ` and ${rest} more` : ''} — call again with lang: "${shown[0] ?? read}".`
}

/**
 * What the model reads for a video: its header, then the storyboard sheets
 * it is shown, then the part of the transcript that fits, then where to
 * read on.
 *
 * @param {{ watched: Watched, code: string, asked: boolean, lang: string | undefined, path: string, lines: Line[], range: { fromMs: number, toMs: number } | null, startMs: number | null, budget: number, sheets: Buffer[], storyboard: string | null, notes: string[] }} view
 * @returns {ToolResult}
 */
const render = ({
  watched,
  code,
  asked,
  lang,
  path,
  lines,
  range,
  startMs,
  budget,
  sheets,
  storyboard,
  notes,
}) => {
  const transcript = watched.transcripts[code]
  if (transcript === undefined)
    throw new Error(`The ${code} transcript went missing for ${watched.url}`)
  const endMs = Math.max((watched.durationSeconds ?? 0) * 1000, transcript.cues.at(-1)?.endMs ?? 0)
  const span = range ?? { fromMs: 0, toMs: endMs }
  const [first, ...rest] = partsOf(lines, budget)
  if (first === undefined || first.length === 0) {
    return {
      content: [
        {
          type: 'text',
          text: `Nothing is said between ${clock(span.fromMs)} and ${clock(span.toMs)}; the transcript runs 0:00–${clock(endMs)}.`,
        },
      ],
      details: { url: watched.url },
      isError: true,
    }
  }
  const from = first[0]?.startMs ?? span.fromMs
  const shownTo = rest[0]?.[0]?.startMs ?? span.toMs
  const lead = `Transcript ${clock(from)}–${clock(shownTo)}`
  const opening =
    rest.length === 0
      ? range === null
        ? 'Transcript:'
        : `Transcript ${clock(span.fromMs)}–${clock(span.toMs)}, as asked for:`
      : range === null
        ? `${lead} of ${clock(endMs)} — too long for one message, so this is part 1 of ${rest.length + 1}. Read on with watch_video and ${ranges(rest, span.toMs)} (or read the transcript file with the read tool).`
        : `${lead} of the ${clock(span.fromMs)}–${clock(span.toMs)} asked for — too long for one message; read on with range "${clock(shownTo)}-${clock(span.toMs)}".`

  const facts = [
    watched.url,
    watched.durationSeconds !== null ? clock(watched.durationSeconds * 1000) : null,
    watched.publishedAt === null ? null : `published ${watched.publishedAt}`,
    watched.views === null ? null : `${compact(watched.views)} views`,
    watched.likes === null ? null : `${compact(watched.likes)} likes`,
  ].filter((fact) => fact !== null)
  const others = otherLanguages(watched, code)
  const noted = lang === undefined || asked
  const captions = noted
    ? `Captions: ${transcript.name}.`
    : `No ${lang} captions; reading the ${transcript.name} ones.`
  const head = [
    `${watched.title} — ${watched.channel}`,
    facts.join(' · '),
    others === '' ? captions : noted ? `${captions}\n${others}` : `${captions} ${others}`,
    `Transcript file: ${path} (${lines.length} ${lines.length === 1 ? 'line' : 'lines'})`,
  ]
  if (startMs !== null && range === null) head.push(`The link opens at ${clock(startMs)}.`)
  const durationMs = (watched.durationSeconds ?? 0) * 1000
  const chapters = chaptersOf(watched.description)
    .filter((chapter) => durationMs === 0 || chapter.startMs < durationMs)
    .slice(0, LISTED_CHAPTERS)
  if (chapters.length > 0)
    head.push(
      'Chapters:',
      ...chapters.map((chapter) => `- ${clock(chapter.startMs)} ${chapter.title}`),
    )
  const sponsors = sponsorsOf(watched.segments)
  if (sponsors !== null) head.push(sponsors)
  if (watched.description.trim() !== '') head.push('Description:', excerpt(watched.description))
  if (storyboard !== null) head.push(storyboard)
  head.push(...notes)
  const content = /** @type {ToolContent[]} */ ([
    { type: 'text', text: [...head, '', opening].join('\n') },
    ...sheets.map((sheet) => ({
      type: /** @type {const} */ ('image'),
      data: sheet.toString('base64'),
      mimeType: 'image/jpeg',
    })),
    { type: 'text', text: `\n${first.map((line) => line.line).join('\n')}` },
  ])
  return {
    content,
    details: {
      title: watched.title,
      url: watched.url,
      lang: code,
      path,
      fromMs: from,
      toMs: shownTo,
      chars: first.reduce((sum, line) => sum + line.line.length, 0),
      ...(sheets.length > 0 ? { sheets: sheets.length } : {}),
      ...(rest.length > 0 ? { part: /** @type {[number, number]} */ ([1, rest.length + 1]) } : {}),
    },
  }
}

/**
 * The segments SponsorBlock marks, as one line; nothing when it marks none.
 *
 * @param {import('./sponsorblock.mjs').Segment[] | undefined} segments
 * @returns {string | null}
 */
const sponsorsOf = (segments) => {
  if (segments === undefined || segments.length === 0) return null
  const listed = segments.map(
    (segment) =>
      `${segmentLabel(segment.category)} ${clock(segment.startMs)}–${clock(segment.endMs)}`,
  )
  return `SponsorBlock: ${listed.join(' · ')}.`
}

/**
 * The ranges to read the rest of a long transcript in.
 *
 * @param {Line[][]} rest
 * @param {number} endMs
 * @returns {string} `range "2:40-5:00", then "…"`
 */
const ranges = (rest, endMs) => {
  const spans = rest.map((part, index) => {
    const from = part[0]?.startMs ?? endMs
    const to = rest[index + 1]?.[0]?.startMs ?? endMs
    return `"${clock(from)}-${clock(to)}"`
  })
  return spans.length === 1
    ? `range ${spans[0] ?? ''}`
    : `range ${spans[0] ?? ''}, then ${spans.slice(1).join(', ')}`
}

/**
 * The font size a sheet's stamps take: legible on a tile, small next to it.
 *
 * @param {number} tileWidth
 * @returns {number} pixels
 */
const stampSize = (tileWidth) => Math.min(20, Math.max(14, Math.round(tileWidth / 10)))

/**
 * The sheets one watch shows out of a run of them: those covering the
 * range asked for, else all of them — spaced evenly when there are more
 * than the budget shows.
 *
 * @param {{ fromMs: number, toMs: number }[]} items
 * @param {{ fromMs: number, toMs: number } | null} range
 * @param {number} budget
 * @returns {{ picked: number[], all: number, spaced: boolean }}
 */
const pickIndices = (items, range, budget) => {
  const every = items.map((_, n) => n)
  const inRange =
    range === null
      ? every
      : items.flatMap((item, n) =>
          item.toMs >= range.fromMs && item.fromMs < range.toMs ? [n] : [],
        )
  if (inRange.length <= budget) return { picked: inRange, all: items.length, spaced: false }
  const step = (inRange.length - 1) / (budget - 1)
  return {
    picked: Array.from({ length: budget }, (_, i) => inRange[Math.round(i * step)] ?? 0),
    all: items.length,
    spaced: true,
  }
}

/**
 * What each sheet of a storyboard level shows, in time.
 *
 * @param {import('./storyboards.mjs').Storyboard} level
 * @returns {Array<{ fromMs: number, toMs: number }>}
 */
const sheetSpans = (level) =>
  level.sheets.map((_, n) => {
    const tiles = tilesOf(level, n)
    return { fromMs: tiles[0]?.tMs ?? 0, toMs: (tiles.at(-1)?.tMs ?? 0) + level.intervalMs }
  })

/**
 * The line that tells the model what the sheets that follow are.
 *
 * @param {'Storyboard' | 'Shot sheets'} kind
 * @param {string} read what a sheet holds and how to read it
 * @param {number[]} picked the sheets shown
 * @param {number} all the sheets there are
 * @param {boolean} spaced whether the ones shown were picked from more
 * @param {{ fromMs: number, toMs: number } | null} range
 * @returns {string}
 */
const sheetsLine = (kind, read, picked, all, spaced, range) => {
  const numbered = picked.map((sheet) => sheet + 1)
  const noun = picked.length === 1 ? 'sheet' : 'sheets'
  const verb = picked.length === 1 ? 'follows' : 'follow'
  if (!spaced && all === picked.length) return `${kind}: ${picked.length} ${noun} ${verb}, ${read}`
  const coveringText = spaced
    ? ''
    : `, covering ${clock(range?.fromMs ?? 0)}–${clock(range?.toMs ?? 0)}`
  return `${kind}: ${noun} ${numbered.join(', ')} of ${all} ${verb}${coveringText}, ${read}`
}

/** How the indexing steps read to the model. */
const INDEXING = /** @type {Record<string, string>} */ ({
  download: 'downloading',
  shots: 'finding its shots',
  sheets: 'tiling its sheets',
  tone: 'reading its tone',
  done: 'finishing',
})

/**
 * @param {{ step: string, done: number, total: number }} status
 * @returns {string}
 */
const indexingLine = (status) =>
  `The video is being indexed locally for sharp frames (${INDEXING[status.step] ?? status.step}); video_frame will wait for it.`

/**
 * Build the `watch_video` ToolDefinition handed to every pi session.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown },
 *   youtube: Source,
 *   ytdlp: Source,
 *   root: string,
 *   now?: () => number,
 *   inlineChars?: number,
 *   freshMs?: number,
 *   maxSheets?: number,
 *   sheets?: import('./ffmpeg.mjs').Stamper,
 *   sponsorblock?: { segments(id: string, signal?: AbortSignal): Promise<import('./sponsorblock.mjs').Segment[]> },
 *   index?: { ensure(watched: { key: string, url: string, title: string }, options?: { onProgress?: (step: string, done: number, total: number) => void, signal?: AbortSignal }): Promise<import('./video-index.mjs').Index>, status(key: string): Promise<import('./video-index.mjs').Status>, get(key: string): Promise<import('./video-index.mjs').Index | null> },
 * }} deps `index` is the local video index (`video-index.mjs`); given,
 *   a video's shot sheets replace its storyboard once it is indexed
 * @typedef {{
 *   lookup(idOrUrl: string, signal?: AbortSignal): Promise<import('./youtube.mjs').VideoInfo | { video: import('./youtube.mjs').VideoInfo } | { playlist: { entries: Array<{ title: string, url: string }> } }>,
 *   captions(track: import('./captions.mjs').Track, signal?: AbortSignal): Promise<import('./captions.mjs').Cue[]>,
 *   sheets(level: import('./storyboards.mjs').Storyboard, signal?: AbortSignal): Promise<Buffer[]>,
 * }} Source a source of videos, their captions and storyboard sheets
 */
export const createWatchTool = ({
  type,
  youtube,
  ytdlp,
  root,
  now = Date.now,
  inlineChars = INLINE_CHARS,
  freshMs = FRESH_MS,
  maxSheets = MAX_SHEETS,
  sheets = stamp,
  sponsorblock = { segments: async () => [] },
  index = undefined,
}) => {
  /** @type {Map<string, Promise<Loaded>>} */
  const loading = new Map()
  /** The storyboard sheets downloaded this run, by video and level. */
  const downloaded = /** @type {Map<string, Buffer[]>} */ (new Map())
  /** The sheets being made, by their file, shared by everyone asking. */
  const making = /** @type {Map<string, Promise<Buffer>>} */ (new Map())

  /**
   * @param {string} code
   * @returns {string} the code as a file name can hold it
   */
  const safeCode = (code) => code.replace(/[^A-Za-z0-9-]/g, '_')

  /**
   * @param {string} watchedKey
   * @param {string} [code]
   */
  const fileOf = (watchedKey, code) =>
    code === undefined
      ? join(root, `${watchedKey}.json`)
      : join(root, `${watchedKey}.${safeCode(code)}.txt`)

  /**
   * A watched video from its file, null when there is none or it does not
   * parse. A video kept before storyboards and segments existed has none.
   *
   * @param {string} key
   * @returns {Promise<Watched | null>}
   */
  const read = async (key) => {
    try {
      const parsed = JSON.parse(await readFile(fileOf(key), 'utf8'))
      if (parsed === null || typeof parsed !== 'object' || typeof parsed.transcripts !== 'object') {
        return null
      }
      return {
        ...parsed,
        storyboards: Array.isArray(parsed.storyboards) ? parsed.storyboards : [],
        segments: Array.isArray(parsed.segments) ? parsed.segments : [],
      }
    } catch {
      return null
    }
  }

  /**
   * The transcript file behind a watched video, written when it is gone.
   *
   * @param {Watched} watched
   * @param {string} code
   * @returns {Promise<string>} its path
   */
  const keepText = async (watched, code) => {
    const path = fileOf(watched.key, code)
    const transcript = watched.transcripts[code]
    if (transcript === undefined)
      throw new WatchError(`The ${code} transcript went missing for ${watched.url}`)
    if ((await stat(path).catch(() => null)) === null) {
      const lines = linesOf(transcript.cues)
      await write(
        path,
        [
          `${watched.title} — ${watched.channel}`,
          [
            watched.url,
            watched.durationSeconds !== null ? clock(watched.durationSeconds * 1000) : null,
          ]
            .filter((fact) => fact !== null)
            .join(' · '),
          `Captions: ${transcript.name}`,
          '',
          ...lines.map((line) => line.line),
        ].join('\n'),
      )
    }
    return path
  }

  /**
   * @param {string} path
   * @param {string | Buffer} text
   */
  const write = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    const part = `${path}.${process.pid}.${randomUUID()}.part`
    await writeFile(part, text)
    try {
      await rename(part, path)
    } catch (error) {
      await unlink(part).catch(() => undefined)
      if ((await stat(path).catch(() => null)) === null) throw error
    }
  }

  /**
   * A watched video to its file, with the transcript files beside it.
   *
   * @param {Watched} watched
   */
  const save = async (watched) => {
    await write(fileOf(watched.key), JSON.stringify(watched))
    for (const code of Object.keys(watched.transcripts)) await keepText(watched, code)
  }

  /**
   * Ask the sources in turn: YouTube's own API for a YouTube video, then
   * yt-dlp. The first that serves the video and its captions wins; a video
   * served with no captions at all ends the asking.
   *
   * @param {{ url: string, reference: ReturnType<typeof videoReference>, key: string, lang: string | undefined, signal: AbortSignal | undefined }} ask
   * @returns {Promise<Loaded>}
   * @throws {WatchError} when no source serves the video
   */
  const fetchVideo = async ({ url, reference, key, lang, signal }) => {
    /** @type {Array<[string, Source, string]>} */
    const sources = []
    if (reference !== null) sources.push(['YouTube', youtube, reference.id])
    sources.push(['yt-dlp', ytdlp, url])
    /** @type {string[]} */
    const failures = []
    for (const [name, source, argument] of sources) {
      try {
        const answer = await source.lookup(argument, signal)
        if ('playlist' in answer) return { playlist: answer.playlist }
        const video = 'video' in answer ? answer.video : answer
        const { track, asked } = pickTrack(video.tracks, lang)
        if (track === null) throw new NoCaptions(video)
        const cues = await source.captions(track, signal)
        const watched = /** @type {Watched} */ ({
          key,
          id: video.id,
          url: video.url,
          title: video.title,
          channel: video.channel,
          durationSeconds: video.durationSeconds,
          views: video.views,
          likes: video.likes,
          publishedAt: video.publishedAt,
          description: video.description,
          live: video.live,
          source: name === 'YouTube' ? 'youtube' : 'yt-dlp',
          tracks: video.tracks.map(({ code, kind, name: trackName, default: isDefault }) => ({
            code,
            kind,
            name: trackName,
            ...(isDefault ? { default: true } : {}),
          })),
          transcripts: { [track.code]: { kind: track.kind, name: track.name, cues } },
          storyboards: video.storyboards,
          segments:
            reference === null
              ? []
              : await sponsorblock
                  .segments(reference.id, signal)
                  .catch(() => /** @type {import('./sponsorblock.mjs').Segment[]} */ ([])),
          fetchedAt: now(),
        })
        await save(watched)
        return { watched, code: track.code, asked }
      } catch (error) {
        if (error instanceof NoCaptions) throw new WatchError(withoutCaptions(error.video))
        failures.push(`${name}: ${reason(error)}`)
      }
    }
    throw new WatchError(`Could not watch ${url}. ${failures.join(' ')}`)
  }

  /**
   * The video a link points at: from the file when watched recently enough
   * in the language asked for, else from the network. Loads of one video
   * take turns, so a link watched ahead of the model is watched once.
   *
   * @param {string} url
   * @param {string | undefined} lang
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Loaded>}
   * @throws {WatchError} when the link is not one video's, or no source serves it
   */
  const load = async (url, lang, signal) => {
    const reference = videoReference(url)
    if (reference === null && UPLOAD_KEY.test(url)) {
      const kept = await read(url)
      if (kept !== null && kept.upload !== undefined) {
        const { track, asked } = pickTrack(kept.tracks, lang)
        if (track !== null && kept.transcripts[track.code] !== undefined) {
          return { watched: kept, code: track.code, asked }
        }
      }
    }
    if (reference === null && !/^https?:\/\/\S+$/i.test(url)) {
      throw new WatchError(
        `"${url}" is not a video link. Pass the page address of one video: a YouTube link, a video page on any other site, or the key of an uploaded video.`,
      )
    }
    const key =
      reference !== null
        ? reference.id
        : createHash('sha256').update(url).digest('hex').slice(0, 16)
    const pending = loading.get(key)
    if (pending !== undefined) await pending.catch(() => undefined)
    const started = loadNow(url, reference, key, lang, signal)
    loading.set(key, started)
    try {
      return await started
    } finally {
      if (loading.get(key) === started) loading.delete(key)
    }
  }

  /**
   * @param {string} url
   * @param {ReturnType<typeof videoReference>} reference
   * @param {string} key
   * @param {string | undefined} lang
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Loaded>}
   */
  const loadNow = async (url, reference, key, lang, signal) => {
    const kept = await read(key)
    if (kept !== null && now() - kept.fetchedAt <= freshMs) {
      const { track, asked } = pickTrack(kept.tracks, lang)
      if (
        kept.tracks.length === 0 ||
        (track !== null && kept.transcripts[track.code] !== undefined)
      ) {
        return { watched: kept, code: track?.code ?? '', asked }
      }
    }
    return fetchVideo({ url, reference, key, lang, signal })
  }

  /**
   * The folder a video's stamped storyboard sheets are kept in.
   *
   * @param {Watched} watched
   * @returns {string}
   */
  const sheetsDir = (watched) => join(root, watched.key, 'sheets')

  /**
   * The source that served a video, which also serves its sheets.
   *
   * @param {Watched} watched
   * @returns {Source}
   */
  const sourceOf = (watched) => (watched.source === 'youtube' ? youtube : ytdlp)

  /**
   * One sheet of a storyboard level, every tile stamped with its time:
   * from its file when it was made before, else downloaded with the
   * level's other sheets (once a run), stamped and kept.
   *
   * @param {Watched} watched
   * @param {import('./storyboards.mjs').Storyboard} level
   * @param {number} sheet
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Buffer>}
   * @throws {WatchError} when the level's sheets do not download
   */
  const sheetOf = async (watched, level, sheet, signal) => {
    const path = join(sheetsDir(watched), `sb-${level.level}-${sheet}.jpg`)
    const kept = await readFile(path).catch(() => null)
    if (kept !== null) return kept
    let pending = making.get(path)
    if (pending === undefined) {
      pending = makeSheet(watched, level, sheet, path, signal)
      making.set(path, pending)
      pending.catch(() => making.delete(path))
    }
    return pending
  }

  /**
   * Download a level's sheets when they are not at hand, trying once more
   * after a pause when YouTube throttles.
   *
   * @param {Watched} watched
   * @param {import('./storyboards.mjs').Storyboard} level
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Buffer[]>}
   * @throws {WatchError} when the level's sheets do not download
   */
  const sheetsOf = async (watched, level, signal) => {
    const cacheKey = `${watched.key}:${level.level}`
    const atHand = downloaded.get(cacheKey)
    if (atHand !== undefined) return atHand
    for (let attempt = 1; ; attempt++) {
      try {
        const fetched = await sourceOf(watched).sheets(level, signal)
        downloaded.set(cacheKey, fetched)
        return fetched
      } catch (error) {
        if (attempt >= 2) throw new WatchError(`Storyboard sheets did not load: ${reason(error)}.`)
        await pause(RETRY_MS)
      }
    }
  }

  /**
   * One sheet made: its level's sheets downloaded (shared), this one
   * stamped and kept at its path.
   *
   * @param {Watched} watched
   * @param {import('./storyboards.mjs').Storyboard} level
   * @param {number} sheet
   * @param {string} path
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Buffer>}
   */
  const makeSheet = async (watched, level, sheet, path, signal) => {
    const all = await sheetsOf(watched, level, signal)
    const jpeg = all[sheet]
    if (jpeg === undefined)
      throw new WatchError(`Storyboard sheets did not load: YouTube sent no sheet ${sheet}.`)
    const stamped = await sheets(jpeg, labelsOf(level, sheet), { fontSize: stampSize(level.width) })
    await write(path, stamped)
    return stamped
  }

  /**
   * What one watch shows of a video's storyboard, and the line that says
   * what it is: nothing to a model that cannot see images, or for a video
   * without a storyboard. Sheets that do not load cost the sheets, not
   * the watch.
   *
   * @param {Watched} watched
   * @param {{ fromMs: number, toMs: number } | null} range
   * @param {boolean} sees whether the model sees images
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<{ sheets: Buffer[], line: string | null }>}
   */
  const shownSheets = async (watched, range, sees, signal) => {
    const level = watched.storyboards.at(-1)
    if (!sees || level === undefined) return { sheets: [], line: null }
    const { picked, all, spaced } = pickIndices(sheetSpans(level), range, maxSheets)
    if (picked.length === 0) return { sheets: [], line: null }
    try {
      const shown = await Promise.all(picked.map((sheet) => sheetOf(watched, level, sheet, signal)))
      return {
        sheets: shown,
        line: sheetsLine(
          'Storyboard',
          `${level.columns}×${level.rows} tiles of ${level.width}×${level.height}, one tile every ${Number((level.intervalMs / 1000).toFixed(1))} s, read row-major; each tile is stamped with its time.`,
          picked,
          all,
          spaced,
          range,
        ),
      }
    } catch (error) {
      if (signal?.aborted === true) throw error
      return {
        sheets: [],
        line:
          error instanceof WatchError
            ? error.message
            : `Storyboard sheets did not load: ${reason(error)}.`,
      }
    }
  }

  /**
   * Make a video's sheets ahead of the model: the ones a first watch
   * shows. Never throws; a sheet that fails is simply not ahead.
   *
   * @param {Watched} watched
   */
  const warmSheets = (watched) => {
    const level = watched.storyboards.at(-1)
    if (level === undefined) return
    const { picked } = pickIndices(sheetSpans(level), null, maxSheets)
    Promise.all(picked.map((sheet) => sheetOf(watched, level, sheet, undefined))).catch(
      () => undefined,
    )
  }

  /**
   * What a video's local index adds to a watch: once made, its shot
   * sheets in place of the storyboard and the video's tone; until then a
   * note of how the indexing stands, the storyboard still shown. An index
   * that has not started is started here.
   *
   * @param {Watched} watched
   * @param {{ fromMs: number, toMs: number } | null} range
   * @param {boolean} sees whether the model sees images
   * @returns {Promise<{ sheets: Buffer[], line: string | null, notes: string[] }>}
   */
  const shownIndex = async (watched, range, sees) => {
    if (index === undefined) return { sheets: [], line: null, notes: [] }
    const status = await index.status(watched.key)
    if (status.state === 'failed') {
      return {
        sheets: [],
        line: null,
        notes: [`The video could not be indexed locally: ${status.error}.`],
      }
    }
    if (status.state === 'none') {
      index.ensure(watched).catch(() => undefined)
      return {
        sheets: [],
        line: null,
        notes: [indexingLine({ step: 'download', done: 0, total: 1 })],
      }
    }
    if (status.state === 'building')
      return { sheets: [], line: null, notes: [indexingLine(status)] }
    const made = await index.get(watched.key)
    if (made === null || made.sheets.length === 0) return { sheets: [], line: null, notes: [] }
    const tone = prosodyLine(made.prosody)
    const notes = tone === null ? [] : [tone]
    if (!sees) return { sheets: [], line: null, notes }
    const { picked, all, spaced } = pickIndices(made.sheets, range, maxSheets)
    const shown = await Promise.all(
      picked.map((n) =>
        readFile(/** @type {import('./video-index.mjs').Sheet} */ (made.sheets[n]).file),
      ),
    )
    return {
      sheets: shown,
      line: sheetsLine(
        'Shot sheets',
        `4×4 tiles of 320×180, one per shot and every 10 s inside a long one, each stamped with its time (${made.shots.length} shots, indexed from the ${made.source.width}×${made.source.height} copy).`,
        picked,
        all,
        spaced,
        range,
      ),
      notes,
    }
  }

  /**
   * What a video with no captions leaves the model with.
   *
   * @param {{ title: string, url: string, live: boolean }} video
   * @returns {string}
   */
  const withoutCaptions = (video) =>
    `${video.title} has no captions: nobody wrote subtitles for it and YouTube's automatic ones are not there${
      video.live ? ' — it is a live stream' : ''
    }. There is nothing to read yet. If it must be watched, download its audio with yt-dlp and transcribe it with the phone's speech model: yt-dlp -x -f "ba/b" --audio-format mp3 -o "$TMPDIR/%(id)s.%(ext)s" "${video.url}", then ~/whisper.cpp/build/bin/parakeet-cli -m ~/whisper.cpp/models/ggml-parakeet-tdt-0.6b-v3-q8_0.bin -np "$TMPDIR/<id>.mp3" — it costs minutes of the phone's CPU per ten minutes of video.`

  return {
    name: 'watch_video',
    label: 'Watch Video',
    description:
      'Watch a video by reading its captions. Returns the transcript with [m:ss] timestamps plus the title, channel, length, publish date, description, chapters and the segments SponsorBlock marks, saves the transcript to a file, and — when you can see images — the video’s sheets: tiles stamped with their time. For YouTube links (any form, or a bare video id); other sites go through yt-dlp, more slowly; an uploaded video by its key. Call it before answering anything about a video.',
    promptSnippet:
      'watch_video — read a video by its transcript: YouTube in about a second, with [m:ss] timestamps and storyboard sheets',
    promptGuidelines: [
      'When a message carries a video link, YouTube above all, call watch_video before you say anything about the video, whatever the question: it returns the transcript with [m:ss] timestamps, usually in about a second.',
      'A message that is only a video link: watch it with watch_video, reply with a short overview of what it covers, then wait for the question.',
      'Quote the [m:ss] timestamps watch_video gives when you refer to a moment of a video, so the user can jump there. A very long video arrives in parts: read every part before describing it as a whole.',
      'watch_video reads words, and shows the video coarse: the sheets that follow its header carry one tile per shot (or every few seconds), stamped with its time. Read them for what is on screen, the transcript for what is said; a range asks for the sheets covering it.',
      'For a detail the sheets cannot resolve — a crop, a face, text on screen, how something moves — call video_frame with the moment’s clock time; it looks at the video’s own frames sharply.',
      'A user message may carry a line starting with [retina]: pictures of the video the message is about were attached with it, chosen on the phone by the message’s words — the line says which moments they show and what else was mentioned. Look at those pictures first; video_frame shows any other moment or crop.',
      'An uploaded video arrives as a <document kind="video"> block with its key: what was heard in it is the transcript, its shots are indexed, and its key is what watch_video, video_frame and the [retina] line all go by.',
    ],
    parameters: type.Object({
      url: type.String({
        description:
          'The video’s page address: a YouTube link in any form, a bare video id, or a video page on any site yt-dlp knows.',
      }),
      lang: type.Optional(
        type.String({
          description:
            'Language code of the captions to read, such as "en", "hi", "es". Omit for English when it exists, else the video’s own language.',
        }),
      ),
      range: type.Optional(
        type.String({
          description:
            'Only this part of the video, as "from-to" clock times: "45:00-1:10:00". Omit for the whole transcript. A very long video arrives in parts; the result names the range to ask for next.',
        }),
      ),
    }),
    /**
     * @param {string} _toolCallId
     * @param {Record<string, unknown>} params
     * @param {AbortSignal | undefined} signal
     * @param {unknown} _onUpdate
     * @param {unknown} _ctx
     * @returns {Promise<ToolResult>}
     */
    execute: async (_toolCallId, params, signal, _onUpdate, _ctx) => {
      const url = typeof params.url === 'string' ? params.url.trim() : ''
      if (url === '') return failed('watch_video needs the video link in `url`.')
      const lang =
        typeof params.lang === 'string' && params.lang.trim() !== ''
          ? params.lang.trim().toLowerCase()
          : undefined
      const rangeText = typeof params.range === 'string' ? params.range.trim() : ''
      try {
        const loaded = await load(url, lang, signal)
        if (loaded.playlist !== undefined) return listed(loaded.playlist)
        const { watched, code, asked } = loaded
        const transcript = watched.transcripts[code]
        if (transcript === undefined)
          return failed(`The ${code} transcript went missing for ${watched.url}.`)
        const lines = linesOf(transcript.cues)
        const endMs = Math.max(
          (watched.durationSeconds ?? 0) * 1000,
          transcript.cues.at(-1)?.endMs ?? 0,
        )
        const range = rangeText === '' ? null : parseRange(rangeText, endMs)
        if (rangeText !== '' && range === null) {
          return failed(
            'range must look like "45:00-1:10:00": a from time and a to time, as clock times.',
          )
        }
        const chosen =
          range === null
            ? lines
            : lines.filter((line) => line.startMs >= range.fromMs && line.startMs < range.toMs)
        const ctx = /** @type {{ model?: { input?: unknown } }} */ (_ctx)
        const sees = Array.isArray(ctx?.model?.input) && ctx.model.input.includes('image')
        const local = await shownIndex(watched, range, sees)
        const shown =
          local.sheets.length > 0
            ? local
            : { ...(await shownSheets(watched, range, sees, signal)), notes: local.notes }
        return render({
          watched,
          code,
          asked,
          lang,
          path: await keepText(watched, code),
          lines: chosen,
          range,
          startMs: videoReference(url)?.startMs ?? null,
          budget: inlineChars,
          sheets: shown.sheets,
          storyboard: shown.line,
          notes: shown.notes,
        })
      } catch (error) {
        if (signal?.aborted === true) return failed(`Watching ${url} was aborted.`)
        return failed(
          error instanceof WatchError ? error.message : `Could not watch ${url}: ${reason(error)}`,
        )
      }
    },

    /**
     * Start watching the video links in a message before the model asks:
     * by the time it calls `watch_video`, the transcript is usually kept,
     * and for a model with eyes the storyboard sheets are made. Never
     * throws; a link that fails is simply not ahead.
     *
     * @param {string} text the user's message
     */
    warm(text) {
      for (const reference of videoReferences(text).slice(0, WARM_LINKS)) {
        load(`https://www.youtube.com/watch?v=${reference.id}`, undefined, undefined)
          .then((loaded) => {
            if (loaded.watched === undefined) return
            warmSheets(loaded.watched)
            index?.ensure(loaded.watched).catch(() => undefined)
          })
          .catch(() => undefined)
      }
    },

    /**
     * A video as kept, null when it was never watched.
     *
     * @param {string} key
     * @returns {Promise<Watched | null>}
     */
    kept: (key) => read(key),

    /**
     * The stamped storyboard sheets of a kept video that cover a stretch
     * of it, at most two: what the pre-turn pick shows until the video is
     * indexed.
     *
     * @param {string} key
     * @param {number} fromMs
     * @param {number} toMs
     * @returns {Promise<Buffer[]>} the sheets that loaded — nothing for a video
     *   without a storyboard, or when none of them loads
     */
    async sheetsFor(key, fromMs, toMs) {
      const watched = await read(key)
      const level = watched?.storyboards.at(-1)
      if (watched === null || level === undefined) return []
      const { picked } = pickIndices(sheetSpans(level), { fromMs, toMs }, 2)
      const loaded = await Promise.allSettled(
        picked.map((sheet) => sheetOf(watched, level, sheet, undefined)),
      )
      return loaded.flatMap((each) => (each.status === 'fulfilled' ? [each.value] : []))
    },
  }
}

/**
 * @typedef {{ playlist: { entries: Array<{ title: string, url: string }> }, watched?: undefined } | { watched: Watched, code: string, asked: boolean, playlist?: undefined }} Loaded
 */

/**
 * @param {string} text
 * @returns {ToolResult}
 */
const failed = (text) => ({ content: [{ type: 'text', text }], details: {}, isError: true })

/**
 * A playlist is named, never watched whole.
 *
 * @param {{ entries: Array<{ title: string, url: string }> }} playlist
 * @returns {ToolResult}
 */
const listed = (playlist) => {
  const entries = playlist.entries
  const count = entries.length
  return {
    content: [
      {
        type: 'text',
        text: `That is a playlist of ${count} ${count === 1 ? 'video' : 'videos'}, not one video. Watch them one at a time:\n${entries
          .map((entry) => `- ${entry.title} — ${entry.url}`)
          .join('\n')}`,
      },
    ],
    details: {},
  }
}

/**
 * A pi extension that watches the video links of a user message the moment
 * a run starts, while the model is still reading: the model's first round
 * trip then overlaps the download, and `watch_video` finds the transcript
 * kept. It changes nothing about the run itself.
 *
 * @param {{ warm: (text: string) => void }} deps
 * @returns {(pi: { on(event: string, handler: (event: unknown) => unknown): unknown }) => void}
 */
export const videoPrewarmExtension =
  ({ warm }) =>
  (pi) => {
    pi.on('before_agent_start', (event) => {
      const start = /** @type {{ messageType?: unknown, prompt?: unknown }} */ (
        /** @type {unknown} */ (event)
      )
      if (start.messageType === 'user' && typeof start.prompt === 'string') warm(start.prompt)
      return undefined
    })
  }
