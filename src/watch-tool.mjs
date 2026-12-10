/**
 * The `watch_video` tool: a video read by its captions, in about a second.
 * It returns the transcript with `[m:ss]` timestamps, the video's title,
 * channel, length, publish date, description and chapters, and keeps what
 * it fetched under `root` — a video is watched from the network once a day
 * at most, and a transcript too long for one message is read again from
 * the file, a range at a time. YouTube goes through its own player API
 * (`youtube.mjs`); whatever refuses it, and every other site, goes through
 * yt-dlp (`yt-dlp.mjs`).
 *
 * @typedef {{ code: string, kind: 'manual' | 'auto', name: string }} KeptTrack
 * @typedef {{
 *   key: string, id: string, url: string, title: string, channel: string,
 *   durationSeconds: number | null, views: number | null, likes: number | null,
 *   publishedAt: string | null, description: string, live: boolean, fetchedAt: number,
 *   source: 'youtube' | 'yt-dlp', tracks: KeptTrack[],
 *   transcripts: Record<string, { kind: 'manual' | 'auto', name: string, cues: import('./captions.mjs').Cue[] }>
 * }} Watched one video as kept under `root`
 * @typedef {{ title?: string, url?: string, lang?: string, path?: string, fromMs?: number, toMs?: number, chars?: number, part?: [number, number] }} WatchDetails
 * @typedef {{ content: Array<{ type: 'text', text: string }>, details: WatchDetails, isError?: boolean }} ToolResult
 * @typedef {{ startMs: number, line: string }} Line a paragraph of the transcript, stamped
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chaptersOf, clock, paragraphs, parseRange, pickTrack } from './captions.mjs'
import { videoReference, videoReferences } from './youtube.mjs'

/** A transcript up to this many characters goes into one message: about three hours of speech. */
export const INLINE_CHARS = 160_000

/** A video watched this recently is not asked of the network again. */
export const FRESH_MS = 24 * 60 * 60_000

/** How many video links in one message are watched ahead of the model. */
export const WARM_LINKS = 3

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
 * What the model reads for a video: its header, then the part of the
 * transcript that fits, then where to read on.
 *
 * @param {{ watched: Watched, code: string, asked: boolean, lang: string | undefined, path: string, lines: Line[], range: { fromMs: number, toMs: number } | null, startMs: number | null, budget: number }} view
 * @returns {ToolResult}
 */
const render = ({ watched, code, asked, lang, path, lines, range, startMs, budget }) => {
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
  if (watched.description.trim() !== '') head.push('Description:', excerpt(watched.description))
  const text = [...head, '', opening, ...first.map((line) => line.line)].join('\n')
  return {
    content: [{ type: 'text', text }],
    details: {
      title: watched.title,
      url: watched.url,
      lang: code,
      path,
      fromMs: from,
      toMs: shownTo,
      chars: first.reduce((sum, line) => sum + line.line.length, 0),
      ...(rest.length > 0 ? { part: /** @type {[number, number]} */ ([1, rest.length + 1]) } : {}),
    },
  }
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
 * Build the `watch_video` ToolDefinition handed to every pi session.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown },
 *   youtube: { lookup(id: string, signal?: AbortSignal): Promise<import('./youtube.mjs').VideoInfo>, captions(track: import('./captions.mjs').Track, signal?: AbortSignal): Promise<import('./captions.mjs').Cue[]> },
 *   ytdlp: { lookup(url: string, signal?: AbortSignal): Promise<{ video: import('./youtube.mjs').VideoInfo } | { playlist: { entries: Array<{ title: string, url: string }> } }>, captions(track: import('./captions.mjs').Track, signal?: AbortSignal): Promise<import('./captions.mjs').Cue[]> },
 *   root: string,
 *   now?: () => number,
 *   inlineChars?: number,
 *   freshMs?: number,
 * }} deps
 */
export const createWatchTool = ({
  type,
  youtube,
  ytdlp,
  root,
  now = Date.now,
  inlineChars = INLINE_CHARS,
  freshMs = FRESH_MS,
}) => {
  /** @type {Map<string, Promise<Loaded>>} */
  const loading = new Map()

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
   * A watched video from its file, null when there is none or it does not parse.
   *
   * @param {string} key
   * @returns {Promise<Watched | null>}
   */
  const read = async (key) => {
    try {
      const parsed = JSON.parse(await readFile(fileOf(key), 'utf8'))
      return parsed !== null && typeof parsed === 'object' && typeof parsed.transcripts === 'object'
        ? /** @type {Watched} */ (parsed)
        : null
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
   * @param {string} text
   */
  const write = async (path, text) => {
    await mkdir(root, { recursive: true })
    const part = `${path}.${process.pid}.part`
    await writeFile(part, text)
    await rename(part, path)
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
    /** @type {Array<[string, typeof youtube | typeof ytdlp, string]>} */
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
    if (reference === null && !/^https?:\/\/\S+$/i.test(url)) {
      throw new WatchError(
        `"${url}" is not a video link. Pass the page address of one video: a YouTube link, or a video page on any other site.`,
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
      'Watch a video by reading its captions. Returns the transcript with [m:ss] timestamps plus the title, channel, length, publish date, description and chapters, and saves the transcript to a file. For YouTube links (any form, or a bare video id); other sites go through yt-dlp, more slowly. Call it before answering anything about a video.',
    promptSnippet:
      'watch_video — read a video by its transcript: YouTube in about a second, with [m:ss] timestamps',
    promptGuidelines: [
      'When a message carries a video link, YouTube above all, call watch_video before you say anything about the video, whatever the question: it returns the transcript with [m:ss] timestamps, usually in about a second.',
      'A message that is only a video link: watch it with watch_video, reply with a short overview of what it covers, then wait for the question.',
      'Quote the [m:ss] timestamps watch_video gives when you refer to a moment of a video, so the user can jump there. A very long video arrives in parts: read every part before describing it as a whole.',
      'watch_video reads words only. For what is on screen, download the video with yt-dlp, pull frames out with ffmpeg, and read the PNGs.',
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
     * by the time it calls `watch_video`, the transcript is usually kept.
     * Never throws; a link that fails is simply not ahead.
     *
     * @param {string} text the user's message
     */
    warm(text) {
      for (const reference of videoReferences(text).slice(0, WARM_LINKS)) {
        load(`https://www.youtube.com/watch?v=${reference.id}`, undefined, undefined).catch(
          () => undefined,
        )
      }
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
