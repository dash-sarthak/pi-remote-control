/**
 * yt-dlp as the source behind the fast path: slower, since it is a Python
 * runtime extracting every format, but kept up with YouTube's changes and
 * the only way to another site's video. Asked only for what it knows (`-j`
 * prints a video's info without touching the media): the caption files it
 * lists are then read here, one request each, the way YouTube serves them
 * best.
 *
 * @typedef {{ code: number, stdout: string, stderr: string }} Run
 * @typedef {(args: string[], options?: { signal?: AbortSignal, timeoutMs?: number }) => Promise<Run>} Runner
 * @typedef {{ status: number, text(): Promise<string>, arrayBuffer(): Promise<ArrayBuffer | SharedArrayBuffer> }} FetchResponse
 * @typedef {(url: string, init?: { headers?: Record<string, string>, signal?: AbortSignal }) => Promise<FetchResponse>} Fetcher
 * @typedef {{
 *   id: string, url: string, title: string, channel: string, durationSeconds: number | null,
 *   views: number | null, likes: number | null, publishedAt: string | null, description: string,
 *   live: boolean, tracks: import('./captions.mjs').Track[],
 *   storyboards: import('./storyboards.mjs').Storyboard[]
 * }} VideoInfo
 * @typedef {{ entries: Array<{ title: string, url: string }> }} Playlist
 */

import { spawn } from 'node:child_process'
import { cuesOfJson3, cuesOfVtt } from './captions.mjs'
import { videoReference } from './youtube.mjs'

/** yt-dlp gets this long for one video: it is slow on a phone, and slower on a long video. */
export const YTDLP_TIMEOUT_MS = 60_000

/** A playlist is listed, not watched: this many of its entries are named. */
export const LISTED_ENTRIES = 60

/** A search lists this many videos at most. */
export const SEARCH_HITS = 10

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>} the value itself when it is an object, else an empty one
 */
const record = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}

/**
 * @param {unknown} value
 * @returns {unknown[]} the value itself when it is an array, else an empty one
 */
const array = (value) => (Array.isArray(value) ? value : [])

/**
 * @param {unknown} value
 * @returns {string} the value itself when it is a string, else nothing
 */
const text = (value) => (typeof value === 'string' ? value : '')

/**
 * A count out of what yt-dlp reports, or null.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
const count = (value) => {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * Run a command to the end, collecting what it prints. Killed when the
 * timeout passes, or when the signal aborts; a command that cannot start
 * is reported, not thrown.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<Run>}
 */
export const runCommand = (command, args, { signal, timeoutMs = YTDLP_TIMEOUT_MS } = {}) =>
  new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable>} */
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: `${command} could not start: ${String(error)}` })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let failed = false
    let done = false
    const kill = () => child.kill('SIGKILL')
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    signal?.addEventListener('abort', kill, { once: true })
    if (signal?.aborted === true) kill()
    child.stdout.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
      stderr += chunk
    })
    child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      failed = true
      stderr +=
        error.code === 'ENOENT'
          ? `${command} is not installed\n`
          : `${command} could not run: ${error.message}\n`
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      const took = timeoutMs < 1000 ? `${timeoutMs}ms` : `${Math.round(timeoutMs / 1000)}s`
      resolve({
        code: failed ? -1 : (code ?? -1),
        stdout,
        stderr: timedOut ? `${command} did not finish in ${took}` : stderr,
      })
    })
  })

/**
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<Run>}
 */
export const runYtdlp = (args, options) => runCommand('yt-dlp', args, options)

/**
 * The JSON documents yt-dlp printed, one per line; a line that is not JSON
 * is dropped.
 *
 * @param {string} stdout
 * @returns {unknown[]}
 */
export const infoLines = (stdout) =>
  stdout.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })

/**
 * @param {Record<string, unknown>} info
 * @returns {string | null} the day a video was published, as `YYYY-MM-DD`
 */
const publishedOf = (info) => {
  const stamp = count(info.timestamp)
  if (stamp !== null) return new Date(stamp * 1000).toISOString().slice(0, 10)
  const uploaded = text(info.upload_date)
  return /^\d{8}$/.test(uploaded)
    ? `${uploaded.slice(0, 4)}-${uploaded.slice(4, 6)}-${uploaded.slice(6, 8)}`
    : null
}

/**
 * Every caption track yt-dlp knows of, each with the one file that is
 * read best: json3 before WebVTT before SubRip, a file with an address
 * before one carried in the answer itself. The track in the video's own
 * language is its default.
 *
 * @param {Record<string, unknown>} info
 * @returns {import('./captions.mjs').Track[]}
 */
const tracksOf = (info) => {
  /** @type {import('./captions.mjs').Track[]} */
  const tracks = []
  const language = text(info.language).toLowerCase().split('-')[0] ?? ''
  /** @type {Array<[string, 'manual' | 'auto']>} */
  const groups = [
    ['subtitles', 'manual'],
    ['automatic_captions', 'auto'],
  ]
  for (const [group, kind] of groups) {
    for (const [code, files] of Object.entries(record(info[group]))) {
      if (!Array.isArray(files)) continue
      const wanted = files
        .map(record)
        .find((file) => ['json3', 'vtt', 'srt'].includes(text(file.ext)) && text(file.url) !== '')
      const carried = files
        .map(record)
        .find((file) => ['vtt', 'srt'].includes(text(file.ext)) && text(file.data) !== '')
      const file = wanted ?? carried
      if (file === undefined) continue
      const data = text(file.data)
      tracks.push({
        code,
        kind,
        name: code,
        url: text(file.url),
        ext: text(file.ext),
        ...(data === '' ? {} : { data }),
        ...(sameLanguage(code, language) ? { default: true } : {}),
      })
    }
  }
  return tracks
}

/**
 * Whether a caption code is the video's language itself: the same language,
 * with no region or an uppercase one. yt-dlp names a machine translation
 * `en-de` (English captions turned German), which is not an English track.
 *
 * @param {string} code
 * @param {string} language
 * @returns {boolean}
 */
const sameLanguage = (code, language) => {
  const [primary, region] = code.split('-')
  return (
    (primary ?? '').toLowerCase() === language &&
    (region === undefined || region === region.toUpperCase())
  )
}

/**
 * The storyboard levels yt-dlp lists as `sb` formats — YouTube numbers
 * them finest first, so they come back coarsest first, like the player's
 * own spec. Frames per sheet and in the video come from the format's
 * frame rate; a video without storyboards has none.
 *
 * @param {Record<string, unknown>} info
 * @param {number | null} durationSeconds
 * @returns {import('./storyboards.mjs').Storyboard[]}
 */
const storyboardsOfInfo = (info, durationSeconds) =>
  array(info.formats)
    .map(record)
    .filter((format) => text(format.format_note) === 'storyboard')
    .map((format) => {
      const sheets = array(format.fragments)
        .map(record)
        .map((fragment) => text(fragment.url))
        .filter((url) => url !== '')
      return {
        width: count(format.width),
        height: count(format.height),
        fps: count(format.fps),
        columns: count(format.columns),
        rows: count(format.rows),
        sheets,
      }
    })
    .filter(
      (level) =>
        level.width !== null &&
        level.height !== null &&
        level.fps !== null &&
        level.fps > 0 &&
        level.columns !== null &&
        level.rows !== null &&
        level.sheets.length > 0,
    )
    .sort((a, b) => /** @type {number} */ (a.width) - /** @type {number} */ (b.width))
    .map((level, index) => ({
      level: index,
      width: /** @type {number} */ (level.width),
      height: /** @type {number} */ (level.height),
      frameCount:
        durationSeconds === null
          ? level.sheets.length *
            /** @type {number} */ (level.columns) *
            /** @type {number} */ (level.rows)
          : Math.round(durationSeconds * /** @type {number} */ (level.fps)),
      columns: /** @type {number} */ (level.columns),
      rows: /** @type {number} */ (level.rows),
      intervalMs: Math.round(1000 / /** @type {number} */ (level.fps)),
      sheets: level.sheets,
    }))

/**
 * A video out of yt-dlp's info document.
 *
 * @param {Record<string, unknown>} info
 * @param {string} fallbackUrl where the video was asked of by
 * @returns {VideoInfo}
 */
export const videoFromInfo = (info, fallbackUrl) => {
  const durationSeconds = count(info.duration)
  return {
    id: text(info.id),
    url: text(info.webpage_url) || fallbackUrl,
    title: text(info.title),
    channel: text(info.uploader) || text(info.channel) || text(info.creator),
    durationSeconds,
    views: count(info.view_count),
    likes: count(info.like_count),
    publishedAt: publishedOf(info),
    description: text(info.description),
    live: ['is_live', 'post_live', 'is_upcoming'].includes(text(info.live_status)),
    tracks: tracksOf(info),
    storyboards: storyboardsOfInfo(info, durationSeconds),
  }
}

/**
 * yt-dlp as a source of videos and their captions.
 *
 * @param {{ run?: Runner, fetch: Fetcher, timeoutMs?: number }} deps `run` runs
 *   yt-dlp; injectable so specs never spawn it
 */
export const createYtdlp = ({ run = runYtdlp, fetch, timeoutMs = YTDLP_TIMEOUT_MS }) => {
  /**
   * A video's details and caption tracks — or, for a playlist, its entries.
   * A playlist is only listed (`--flat-playlist`), never watched whole; one
   * of a single video is followed to that video.
   *
   * @param {string} url
   * @param {AbortSignal | undefined} [signal]
   * @returns {Promise<{ video: VideoInfo } | { playlist: Playlist }>}
   * @throws {Error} when yt-dlp fails or finds nothing
   */
  const lookup = async (url, signal = undefined) => {
    const listed = videoReference(url) === null
    const args = [
      '-j',
      '--no-warnings',
      '--no-progress',
      ...(listed ? ['--flat-playlist'] : ['--no-playlist']),
      url,
    ]
    const answer = await run(args, { signal, timeoutMs })
    const videos = infoLines(answer.stdout)
      .map(record)
      .filter((info) => info._type !== 'playlist' && text(info.id) !== '')
    if (videos.length === 0) {
      throw new Error(
        answer.stderr.trim().split('\n').at(-1) || `yt-dlp exited with ${answer.code}`,
      )
    }
    const entries = videos.filter((info) => info._type === 'url')
    const alone = entries.length === 1 ? text(entries[0]?.url) : ''
    if (alone !== '') return lookup(alone, signal)
    if (entries.length > 0) {
      return {
        playlist: {
          entries: entries
            .slice(0, LISTED_ENTRIES)
            .map((info) => ({ title: text(info.title), url: text(info.url) })),
        },
      }
    }
    return { video: videoFromInfo(/** @type {Record<string, unknown>} */ (videos[0]), url) }
  }

  return {
    lookup,

    /**
     * Videos a query finds on YouTube, through yt-dlp's own search: slower
     * than YouTube's API, and the path when the API refuses.
     *
     * @param {string} query
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<import('./youtube.mjs').SearchHit[]>}
     * @throws {Error} when yt-dlp finds nothing
     */
    async search(query, signal = undefined) {
      const answer = await run(
        [
          '-j',
          '--no-warnings',
          '--no-progress',
          '--flat-playlist',
          `ytsearch${SEARCH_HITS}:${query}`,
        ],
        { signal, timeoutMs },
      )
      const hits = infoLines(answer.stdout)
        .map(record)
        .flatMap((info) => {
          const id = text(info.id)
          const url = text(info.webpage_url) || text(info.url)
          if (id === '' || url === '') return []
          return [
            {
              id,
              url,
              title: text(info.title),
              channel: text(info.uploader) || text(info.channel) || text(info.creator),
              durationSeconds: count(info.duration),
              views: count(info.view_count),
              published: null,
            },
          ]
        })
      if (hits.length === 0)
        throw new Error(
          answer.stderr.trim().split('\n').at(-1) || `yt-dlp exited with ${answer.code}`,
        )
      return hits.slice(0, SEARCH_HITS)
    },

    /**
     * One caption track as timed lines: from the data yt-dlp carried, else
     * downloaded from its address.
     *
     * @param {import('./captions.mjs').Track} track
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<import('./captions.mjs').Cue[]>}
     * @throws {Error} when the track does not download or parse
     */
    async captions(track, signal = undefined) {
      let body = track.data ?? ''
      if (body === '') {
        const timeout = AbortSignal.timeout(timeoutMs)
        const response = await fetch(track.url, {
          headers: { 'user-agent': CHROME },
          signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        })
        if (response.status !== 200) throw new Error(`the captions answered ${response.status}`)
        body = await response.text()
      }
      if (track.ext === 'json3') {
        try {
          return cuesOfJson3(JSON.parse(body))
        } catch {
          throw new Error('the captions are not the JSON they claim to be')
        }
      }
      return cuesOfVtt(body)
    },

    /**
     * The sheets of one storyboard level, as the JPEGs YouTube serves
     * them, fetched together.
     *
     * @param {import('./storyboards.mjs').Storyboard} level
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<Buffer[]>}
     * @throws {Error} when a sheet does not download
     */
    async sheets(level, signal = undefined) {
      const sheet = async (/** @type {string} */ url) => {
        const timeout = AbortSignal.timeout(timeoutMs)
        const response = await fetch(url, {
          headers: { 'user-agent': CHROME },
          signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        })
        if (response.status !== 200)
          throw new Error(`a storyboard sheet answered ${response.status}`)
        const bytes = Buffer.from(await response.arrayBuffer())
        if (bytes.length === 0) throw new Error('a storyboard sheet answered nothing')
        return bytes
      }
      return Promise.all(level.sheets.map(sheet))
    },
  }
}
