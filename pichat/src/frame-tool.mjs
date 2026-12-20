/**
 * The `video_frame` tool: the model's eyes on a video at full
 * resolution, for the moment it chooses. `watch_video` shows a video
 * coarse, every few seconds; this looks at one moment sharply — the whole
 * frame, a crop of it, or a strip of frames across a second or two for
 * motion — out of the copy the video index keeps (`video-index.mjs`),
 * seeking straight to it. A `full` look fetches a 1080p stretch of the
 * video from YouTube, since the indexed copy is 480p and is never
 * upscaled; when that cannot be had, the look falls back to the copy and
 * says so. Every frame made is kept beside the video.
 *
 * @typedef {{ x: number, y: number, w: number, h: number }} Crop fractions of the frame
 * @typedef {{ seconds: number, frames: number }} Span
 * @typedef {{ tMs: number, crop?: Crop, size: 'tile' | 'frame' | 'full', span?: Span }} Look
 * @typedef {{ file: string, width: number, height: number, fps: number, durationMs: number, startMs?: number }} Source `startMs` is the video's own time at which the file opens, when it is a stretch of a longer video
 * @typedef {{ type: 'text', text: string } | { type: 'image', data: string, mimeType: string }} ToolContent
 * @typedef {{ content: ToolContent[], details: { video: string, looks: Array<{ tMs: number, size: string, width: number, height: number, file: string }> } | Record<string, never>, isError?: boolean }} ToolResult
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { clock } from './captions.mjs'
import { FONT, jpegOf, runFfmpeg, runFfprobe, stampArgs } from './ffmpeg.mjs'
import { chosenOf, hamming, signatureOf } from './video-index.mjs'
import { videoReference } from './youtube.mjs'
import { runCommand } from './yt-dlp.mjs'

/** How many looks one call shows. */
export const MAX_LOOKS = 12

/** How wide each size comes out, in pixels; a picture is never made bigger than its source. */
export const SIZES = /** @type {Record<Look['size'], number>} */ ({
  tile: 320,
  frame: 854,
  full: 1568,
})

/** A span shows this many seconds and frames at most, and at least two frames. */
export const SPAN_SECONDS = 10
export const SPAN_FRAMES = 8

/** A full look's 1080p stretch reaches this far either side of the moment. */
const SECTION_MARGIN_MS = 2500

/** A full look's stretch gets this long to download. */
const SECTION_TIMEOUT_MS = 2 * 60_000

/** An uploaded video goes by the first sixteen characters of its sha256 (`src/local-video.mjs`). */
const UPLOAD_KEY = /^[0-9a-f]{16}$/

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>} the value itself when it is an object, else an empty one
 */
const record = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}

/**
 * A moment as people write them — `m:ss`, `h:mm:ss`, each with an
 * optional fraction — or a number of seconds.
 *
 * @param {unknown} value
 * @returns {number | null} milliseconds, null for anything else
 */
const momentOf = (value) => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
    return Math.round(value * 1000)
  if (typeof value !== 'string') return null
  const parts = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(value.trim())
  if (parts !== null) {
    if (Number(parts[3]) >= 60) return null
    const seconds = Number(parts[1] || 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3])
    return seconds * 1000 + Number((parts[4] ?? '').padEnd(3, '0'))
  }
  const bare = /^(\d+(?:\.\d+)?)\s*(?:s|sec(?:onds?)?)?$/.exec(value.trim())
  return bare === null ? null : Math.round(Number(bare[1]) * 1000)
}

/**
 * A clock time with its tenth of a second when it has one: `3:12.5`, `0:26`.
 *
 * @param {number} ms
 * @returns {string}
 */
const stamp = (ms) => {
  const tenth = Math.floor((ms % 1000) / 100)
  return tenth === 0 ? clock(ms) : `${clock(ms)}.${tenth}`
}

/**
 * The fraction two decimals long, as a person reads it: `0.20`, `1.00`.
 *
 * @param {number} n
 * @returns {string}
 */
const fraction = (n) => n.toFixed(2)

/**
 * The looks asked of a video, read and checked; what is wrong with each
 * is said in `errors`, and the call shows nothing until all is right.
 *
 * @param {{ looks?: unknown }} params
 * @returns {{ looks: Look[], errors: string[] }}
 */
export const looksOf = ({ looks }) => {
  if (!Array.isArray(looks))
    return {
      looks: [],
      errors: [looks === undefined ? 'looks is missing' : 'looks must be a list'],
    }
  if (looks.length === 0) return { looks: [], errors: ['give at least one look'] }
  /** @type {string[]} */
  const errors = []
  if (looks.length > MAX_LOOKS)
    errors.push(`showing the first ${MAX_LOOKS} of ${looks.length} looks`)
  /** @type {Look[]} */
  const read = []
  looks.slice(0, MAX_LOOKS).forEach((entry, i) => {
    const look = record(entry)
    const say = (/** @type {string} */ problem) => errors.push(`look ${i + 1}: ${problem}`)
    const tMs = momentOf(look.t)
    if (look.t === undefined) say('t is missing')
    else if (tMs === null) say(`t ${JSON.stringify(look.t)} is not a clock time`)
    /** @type {Crop | undefined} */
    let crop
    if (look.crop !== undefined) {
      const { x, y, w, h } = record(look.crop)
      const numbers = [x, y, w, h].map((n) =>
        typeof n === 'number' && Number.isFinite(n) ? n : null,
      )
      if (numbers.some((n) => n === null)) say('crop x, y, w and h must be numbers between 0 and 1')
      else {
        const [cx, cy, cw, ch] = /** @type {[number, number, number, number]} */ (numbers)
        if (!(cw > 0 && cw <= 1 && ch > 0 && ch <= 1)) say('crop w and h must be between 0 and 1')
        else if (cx + cw > 1.0001)
          say(`crop x ${fraction(cx)} + w ${fraction(cw)} runs past the frame`)
        else if (cy + ch > 1.0001)
          say(`crop y ${fraction(cy)} + h ${fraction(ch)} runs past the frame`)
        else crop = { x: cx, y: cy, w: cw, h: ch }
      }
    }
    const size = look.size === undefined ? 'frame' : look.size
    if (!(size === 'tile' || size === 'frame' || size === 'full')) {
      say(`size ${JSON.stringify(look.size)} is not one of tile, frame, full`)
    }
    /** @type {Span | undefined} */
    let span
    if (look.span !== undefined) {
      const { seconds, frames } = record(look.span)
      if (typeof seconds !== 'number' || typeof frames !== 'number')
        say('a span needs seconds and frames')
      else if (seconds > SPAN_SECONDS) say(`a span shows at most ${SPAN_SECONDS} s`)
      else if (frames < 2 || frames > SPAN_FRAMES) say(`a span shows 2 to ${SPAN_FRAMES} frames`)
      else span = { seconds, frames }
    }
    if (tMs === null || (size !== 'tile' && size !== 'frame' && size !== 'full')) return
    read.push({
      tMs,
      size,
      ...(crop === undefined ? {} : { crop }),
      ...(span === undefined ? {} : { span }),
    })
  })
  return { looks: read, errors }
}

/**
 * The crop as pixels of a picture.
 *
 * @param {Crop} crop
 * @param {Source} source
 * @returns {{ w: number, h: number, x: number, y: number }}
 */
const cropPixels = (crop, source) => ({
  x: Math.round(crop.x * source.width),
  y: Math.round(crop.y * source.height),
  w: Math.max(1, Math.round(crop.w * source.width)),
  h: Math.max(1, Math.round(crop.h * source.height)),
})

/**
 * The arguments that seek to a moment of a video and write one frame of
 * it: cropped as asked, then scaled to the size's width — or left alone
 * when the picture is already smaller.
 *
 * @param {Source} source
 * @param {Look} look
 * @param {string} out
 * @returns {string[]}
 */
export const frameArgs = (source, look, out) => {
  /** @type {string[]} */
  const filters = []
  if (look.crop !== undefined) {
    const { w, h, x, y } = cropPixels(look.crop, source)
    filters.push(`crop=${w}:${h}:${x}:${y}`)
  }
  filters.push(`scale=min(${SIZES[look.size]}\\,iw):-2`, 'format=yuvj420p')
  const seek = String((look.tMs - (source.startMs ?? 0)) / 1000)
  return [
    '-ss',
    seek,
    '-i',
    source.file,
    '-frames:v',
    '1',
    '-vf',
    filters.join(','),
    '-q:v',
    '3',
    out,
  ]
}

/**
 * The arguments that read a span of a video and lay its frames out as
 * one strip, each stamped with its time.
 *
 * @param {Source} source
 * @param {Look & { span: Span }} look
 * @param {string} out
 * @returns {string[]}
 */
export const stripArgs = (source, look, out) => {
  const { seconds, frames } = look.span
  const step = (seconds * 1000) / frames
  const labels = Array.from({ length: frames }, (_, i) => ({
    x: i * SIZES.tile + 4,
    y: 4,
    text: stamp(look.tMs + i * step),
  }))
  const stamps = labels.map(
    (label) =>
      `drawtext=fontfile='${FONT}':text='${label.text.replaceAll(':', '\\:')}'` +
      `:x=${label.x}:y=${label.y}:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.6`,
  )
  return [
    '-ss',
    String((look.tMs - (source.startMs ?? 0)) / 1000),
    '-i',
    source.file,
    '-t',
    String(seconds),
    '-vf',
    [
      `fps=${Number((frames / seconds).toFixed(4))}`,
      `scale=${SIZES.tile}:-2`,
      `tile=${frames}x1:color=black`,
      'format=yuvj420p',
      ...stamps,
    ].join(','),
    '-frames:v',
    '1',
    '-q:v',
    '3',
    out,
  ]
}

/**
 * The arguments that fetch a 1080p stretch of a YouTube video around a
 * moment with yt-dlp.
 *
 * @param {string} url
 * @param {number} tMs
 * @param {string} out
 * @returns {string[]}
 */
export const sectionArgs = (url, tMs, out) => [
  '--no-warnings',
  '--no-progress',
  '--no-playlist',
  '-f',
  'bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]',
  '--download-sections',
  `*${clock(tMs - SECTION_MARGIN_MS)}-${clock(tMs + SECTION_MARGIN_MS)}`,
  '-o',
  out,
  url,
]

/**
 * What a look says of itself: its moment, its crop, how it came out.
 *
 * @param {Look} look
 * @param {Source} source the copy it was read from
 * @param {{ width: number, height: number }} shown the picture's size
 * @param {string | null} [note] why it is not what was asked
 * @returns {string}
 */
export const lookLine = (look, source, shown, note = null) => {
  const from = `(from the ${source.width}×${source.height} copy${note === null ? '' : `; ${note}`})`
  const body =
    look.span !== undefined
      ? `${clock(look.tMs)}–${clock(look.tMs + look.span.seconds * 1000)} — ${look.span.frames} frames ${Number((look.span.seconds / look.span.frames).toFixed(1))} s apart, ${shown.width}×${shown.height}`
      : look.crop !== undefined
        ? `${stamp(look.tMs)} — crop x ${fraction(look.crop.x)}–${fraction(look.crop.x + look.crop.w)}, y ${fraction(look.crop.y)}–${fraction(look.crop.y + look.crop.h)} of the frame, ${shown.width}×${shown.height} shown`
        : `${stamp(look.tMs)} — the whole frame, ${shown.width}×${shown.height}`
  return `${body} ${from}`
}

/**
 * The size a JPEG declares, read from its frame header.
 *
 * @param {Buffer} jpeg
 * @returns {{ width: number, height: number } | null}
 */
export const jpegSize = (jpeg) => {
  let at = 2
  while (at + 9 < jpeg.length) {
    if (jpeg[at] !== 0xff) {
      at += 1
      continue
    }
    const marker = jpeg[at + 1] ?? 0
    const length = jpeg.readUInt16BE(at + 2)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) }
    }
    at += 2 + length
  }
  return null
}

/**
 * The frame of a stretch that is the one the indexed copy shows at a
 * moment: of every frame's thumbnail, the one whose picture differs least
 * from the reference's. A stretch yt-dlp cut from a video opens wherever
 * a keyframe let it, not where it was asked to.
 *
 * @param {Buffer} reference the indexed copy's frame at the moment, 216 bytes
 * @param {Buffer} thumbs every frame of the stretch, 216 bytes each
 * @param {number[]} times each frame's time in the stretch
 * @returns {{ tMs: number, distance: number }} the best frame's time and how far it sits from the reference
 * @throws {Error} when the stretch has no frames
 */
export const offsetOf = (reference, thumbs, times) => {
  const want = signatureOf(reference)
  let best = { tMs: 0, distance: Number.POSITIVE_INFINITY }
  for (let i = 0; i * 216 + 216 <= thumbs.length; i += 1) {
    const look = signatureOf(thumbs.subarray(i * 216, i * 216 + 216))
    const distance =
      hamming(want.hash, look.hash) +
      want.mean.reduce((sum, value, c) => sum + Math.abs(value - (look.mean[c] ?? 0)), 0)
    if (distance < best.distance) best = { tMs: times[i] ?? 0, distance }
  }
  if (!Number.isFinite(best.distance)) throw new Error('the 1080p stretch has no frames')
  return best
}

/**
 * Every frame of a video file as a 9×8 RGB thumbnail, with its time.
 *
 * @param {string} file
 * @returns {Promise<{ thumbs: Buffer, times: number[] }>}
 * @throws {Error} when ffmpeg fails
 */
const thumbsOf = async (file) => {
  const run = await runFfmpeg([
    '-i',
    file,
    '-an',
    '-sn',
    '-dn',
    '-vf',
    'scale=9:8,format=rgb24,showinfo',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  if (run.code !== 0) throw new Error(`ffmpeg could not read the stretch: ${lastLine(run.stderr)}`)
  return { thumbs: run.stdout, times: chosenOf(run.stderr) }
}

/**
 * One frame of a video file as a 9×8 RGB thumbnail.
 *
 * @param {string} file
 * @param {number} tMs
 * @returns {Promise<Buffer>}
 * @throws {Error} when ffmpeg fails
 */
const thumbAt = async (file, tMs) => {
  const run = await runFfmpeg([
    '-ss',
    String(tMs / 1000),
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'scale=9:8,format=rgb24',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  if (run.code !== 0 || run.stdout.length < 216) {
    throw new Error(`ffmpeg could not read ${tMs} ms of the indexed copy`)
  }
  return run.stdout.subarray(0, 216)
}

/**
 * Fetch a 1080p stretch of a YouTube video around a moment, and find
 * where in the stretch the moment lies. A stretch already fetched is
 * reused, with what was found then.
 *
 * @param {string} url
 * @param {number} tMs
 * @param {string} file where the stretch is written
 * @param {Source} indexed the video's indexed copy, to match the moment by
 * @param {AbortSignal | undefined} [signal]
 * @returns {Promise<Source>}
 * @throws {Error} when yt-dlp or ffmpeg fails
 */
export const downloadSection = async (url, tMs, file, indexed, signal) => {
  const found = `${file}.json`
  const kept = await readFile(found, 'utf8')
    .then(JSON.parse)
    .catch(() => null)
  if (kept !== null && typeof kept.startMs === 'number') return { ...indexed, ...kept, file }
  const run = await runCommand('yt-dlp', sectionArgs(url, tMs, file), {
    signal,
    timeoutMs: SECTION_TIMEOUT_MS,
  })
  if (run.code !== 0) {
    throw new Error(
      run.stderr
        .trim()
        .split('\n')
        .filter((line) => line.trim() !== '')
        .at(-1) ?? `yt-dlp exited with ${run.code}`,
    )
  }
  const { code, json, stderr } = await runFfprobe([
    '-show_entries',
    'stream=width,height,r_frame_rate:format=duration',
    '-of',
    'json',
    file,
  ])
  if (code !== 0 || json === null) {
    throw new Error(`ffprobe could not read the stretch: ${stderr.trim()}`)
  }
  const [numerator, denominator] = String(json.streams?.[0]?.r_frame_rate ?? '0/1')
    .split('/')
    .map(Number)
  const { thumbs, times } = await thumbsOf(file)
  const located = offsetOf(await thumbAt(indexed.file, tMs), thumbs, times)
  const source = {
    file,
    width: Number(json.streams?.[0]?.width ?? 0),
    height: Number(json.streams?.[0]?.height ?? 0),
    fps: (numerator ?? 0) / (denominator || 1),
    durationMs: Math.round(Number(json.format?.duration ?? 0) * 1000),
    startMs: tMs - located.tMs,
  }
  await writeFile(
    found,
    JSON.stringify({
      width: source.width,
      height: source.height,
      fps: source.fps,
      durationMs: source.durationMs,
      startMs: source.startMs,
    }),
  )
  return source
}

/**
 * The copy a look is read from: the indexed one, or — for a full look
 * at a video indexed at less than 1080p — a 1080p stretch fetched
 * around the moment and kept beside the video; when that cannot be had,
 * the indexed copy, with a note saying so.
 *
 * @param {Look} look
 * @param {Source} indexed
 * @param {string} url
 * @param {AbortSignal | undefined} signal
 * @param {((url: string, tMs: number, file: string, indexed: Source, signal?: AbortSignal) => Promise<Source>) | undefined} section
 * @returns {Promise<Source & { note: string | null }>}
 */
const sourceFor = async (look, indexed, url, signal, section) => {
  if (look.size !== 'full' || indexed.height >= 1080 || section === undefined) {
    return { ...indexed, note: null }
  }
  const file = join(dirname(indexed.file), 'full', `${stamp(look.tMs).replaceAll(':', '-')}.mp4`)
  try {
    const stretch = await section(url, look.tMs, file, indexed, signal)
    if (stretch.height >= indexed.height) return { ...stretch, note: null }
    return { ...indexed, note: 'the 1080p stretch was no sharper than the indexed copy' }
  } catch (error) {
    return {
      ...indexed,
      note: `full wanted a 1080p stretch, which could not be fetched: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * @typedef {{ look: Look, source: Source & { note: string | null }, jpeg: Buffer, size: { width: number, height: number }, file: string }} Shown
 */

/**
 * The looks as pictures out of a made index: each read from its frame
 * cache beside the video when made before, else sought, cropped, sized
 * (or laid out as a strip) and kept.
 *
 * @param {{ made: { source: Source, [more: string]: unknown }, url: string, looks: Look[], run?: typeof runFfmpeg, section?: (url: string, tMs: number, file: string, indexed: Source, signal?: AbortSignal) => Promise<Source>, signal?: AbortSignal }} ask
 * @returns {Promise<Shown[]>}
 * @throws {Error} when a frame cannot be read
 */
export const looksToJpegs = async ({ made, url, looks, run = runFfmpeg, section, signal }) => {
  const frames = join(dirname(made.source.file), 'frames')
  await mkdir(frames, { recursive: true })
  /** @type {Shown[]} */
  const shown = []
  for (const look of looks) {
    const source = await sourceFor(look, made.source, url, signal, section)
    const id = createHash('sha1')
      .update(JSON.stringify([look, source.file, source.width, source.height]))
      .digest('hex')
      .slice(0, 16)
    const file = join(frames, `${id}.jpg`)
    let jpeg = await readFile(file).catch(() => null)
    if (jpeg === null) {
      const made_ = await run(
        look.span === undefined
          ? frameArgs(source, look, file)
          : stripArgs(source, { ...look, span: look.span }, file),
      )
      if (made_.code !== 0) {
        throw new Error(`ffmpeg could not read ${stamp(look.tMs)}: ${lastLine(made_.stderr)}`)
      }
      jpeg = await readFile(file)
    }
    shown.push({ look, source, jpeg, size: jpegSize(jpeg) ?? { width: 0, height: 0 }, file })
  }
  return shown
}

/**
 * The arguments that lay several tile JPEGs side by side as one strip,
 * each stamped with its time.
 *
 * @param {{ file: string }[]} tiles in order
 * @param {number[]} moments each tile's time
 * @param {string} out
 * @returns {string[]}
 */
export const hstackArgs = (tiles, moments, out) => {
  const stamps = moments.map((tMs, i) => ({ x: i * SIZES.tile + 4, y: 4, text: stamp(tMs) }))
  const labels = stamps.map(
    (label) =>
      `drawtext=fontfile='${FONT}':text='${label.text.replaceAll(':', '\\:')}'` +
      `:x=${label.x}:y=${label.y}:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.6`,
  )
  return [
    ...tiles.flatMap((tile) => ['-i', tile.file]),
    '-filter_complex',
    `${tiles.map((_, i) => `[${i}:v]`).join('')}hstack=inputs=${tiles.length}${labels.length === 0 ? '' : `,${labels.join(',')}`}`,
    '-frames:v',
    '1',
    '-q:v',
    '3',
    '-update',
    '1',
    out,
  ]
}

/**
 * Several moments of an indexed video as one strip of tiles, each stamped
 * with its time — the cheap way to show the places a message also
 * mentioned. Kept beside the video by its moments.
 *
 * @param {{ made: { source: Source, [more: string]: unknown }, url: string, moments: number[], run?: typeof runFfmpeg, signal?: AbortSignal }} ask
 * @returns {Promise<Buffer>}
 * @throws {Error} when a tile cannot be read
 */
export const stripOf = async ({ made, url, moments, run = runFfmpeg, signal }) => {
  const tiles = await looksToJpegs({
    made,
    url,
    looks: moments.map((tMs) => ({ tMs, size: 'tile' })),
    run,
    signal,
  })
  const out = join(
    dirname(made.source.file),
    'frames',
    `strip-${createHash('sha1').update(moments.join(',')).digest('hex').slice(0, 16)}.jpg`,
  )
  const kept = await readFile(out).catch(() => null)
  if (kept !== null) return kept
  const first = tiles[0]
  if (first === undefined) throw new Error('nothing to lay out')
  if (tiles.length === 1) {
    const stamped = await jpegOf(
      stampArgs([{ x: 4, y: 4, text: stamp(moments[0] ?? 0) }], { fontSize: 16 }),
      first.jpeg,
      { signal },
    )
    await writeFile(out, stamped)
    return stamped
  }
  const made_ = await run(hstackArgs(tiles, moments, out))
  if (made_.code !== 0)
    throw new Error(`ffmpeg could not lay the tiles out: ${lastLine(made_.stderr)}`)
  return readFile(out)
}

/**
 * Build the `video_frame` ToolDefinition, declared only to models that
 * see images (`visionTools` in `pi-sessions.mjs`).
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown, Array: (items: any) => unknown, Number: (opts?: Record<string, any>) => unknown, Union: (schemas: any[]) => unknown },
 *   index: { ensure(watched: { key: string, url: string, title: string }, options?: { onProgress?: (step: string, done: number, total: number) => void, signal?: AbortSignal, source?: string }): Promise<import('./video-index.mjs').Index>, status(key: string): Promise<import('./video-index.mjs').Status>, get(key: string): Promise<import('./video-index.mjs').Index | null> },
 *   section?: (url: string, tMs: number, file: string, indexed: Source, signal?: AbortSignal) => Promise<Source>,
 *   run?: typeof runFfmpeg,
 *   kept?: (key: string) => Promise<{ title?: string, upload?: { id: string, path: string } } | null>,
 * }} deps `section` fetches a 1080p stretch; injectable so specs never do;
 *   `kept` is the watch tool's kept video, which tells an uploaded one's file
 */
export const createFrameTool = ({
  type,
  index,
  section = downloadSection,
  run = runFfmpeg,
  kept,
}) => ({
  name: 'video_frame',
  label: 'Video Frame',
  description:
    'Look at moments of a video sharply: whole frames, crops of them, or a strip of frames across a second or two for motion, each returned as its own image stamped with its time. Works on a video watched with watch_video (its 480p copy is indexed first; the first look waits for that). Sizes: tile (~320 px wide), frame (~854 px, the default), full (~1568 px, which fetches a 1080p stretch of a YouTube video and is slow).',
  promptSnippet:
    'video_frame — look at a moment of a watched video sharply: a frame, a crop, or a strip for motion',
  promptGuidelines: [
    'Use video_frame for what watch_video’s sheets cannot resolve: a detail, a crop, a face, text on screen, or how something moves (a span of frames). Every look names its moment with a clock time like "3:12.5".',
    'Pass several looks in one call rather than calling again; crops are fractions of the frame (x, y, w, h from 0 to 1), so crop once you have seen the whole frame and know where to look.',
  ],
  parameters: type.Object({
    video: type.String({
      description:
        'The video: a YouTube link in any form, a bare video id, or the page address of one watched with watch_video.',
    }),
    looks: type.Array(
      type.Object({
        t: type.Union([
          type.String({ description: 'The moment, as a clock time: "3:12.5" or "0:26".' }),
          type.Number({ description: 'The moment, in seconds from the start.' }),
        ]),
        crop: type.Optional(
          type.Object({
            x: type.Number({ description: 'Left edge, as a fraction of the frame width (0–1).' }),
            y: type.Number({ description: 'Top edge, as a fraction of the frame height (0–1).' }),
            w: type.Number({ description: 'Width, as a fraction of the frame width (0–1).' }),
            h: type.Number({ description: 'Height, as a fraction of the frame height (0–1).' }),
          }),
        ),
        size: type.Optional(
          type.String({
            description:
              '"tile" (~320 px wide, cheapest), "frame" (~854 px, the default) or "full" (~1568 px; fetches a 1080p stretch of a YouTube video, slow).',
          }),
        ),
        span: type.Optional(
          type.Object({
            seconds: type.Number({
              description: 'How long a stretch to spread the frames over, 10 at most.',
            }),
            frames: type.Number({ description: 'How many frames, 2 to 8.' }),
          }),
        ),
      }),
    ),
  }),

  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   * @param {((update: { content: ToolContent[], details: Record<string, never> }) => void) | undefined} onUpdate
   * @param {unknown} ctx_ what pi hands a tool about its session, the model included
   * @returns {Promise<ToolResult>}
   */
  async execute(_toolCallId, params, signal, onUpdate, ctx_) {
    const ctx = /** @type {{ model?: { input?: unknown } }} */ (ctx_)
    if (!(Array.isArray(ctx?.model?.input) && ctx.model.input.includes('image'))) {
      return failed('This model cannot see images; video_frame has nothing to show it.')
    }
    const video = typeof params.video === 'string' ? params.video.trim() : ''
    const reference = videoReference(video)
    const upload = UPLOAD_KEY.test(video) ? await kept?.(video) : undefined
    if (reference === null && !/^https?:\/\/\S+$/i.test(video) && !UPLOAD_KEY.test(video)) {
      return failed(
        `"${video}" is not a video. Pass a YouTube link in any form, a bare video id, the page address of a video watched with watch_video, or an uploaded video's key.`,
      )
    }
    const { looks, errors } = looksOf(params)
    if (errors.some((error) => !error.startsWith('showing the first'))) {
      return failed(`${errors.join('; ')}.`)
    }
    const key =
      reference !== null
        ? reference.id
        : UPLOAD_KEY.test(video)
          ? video
          : createHash('sha256').update(video).digest('hex').slice(0, 16)
    const url =
      upload !== undefined && upload !== null
        ? `upload:${String(upload.upload?.id ?? key)}`
        : reference !== null
          ? `https://www.youtube.com/watch?v=${reference.id}`
          : video
    onUpdate?.({
      content: [{ type: 'text', text: 'Indexing the video for sharp frames…' }],
      details: {},
    })
    let made
    try {
      made = await index.ensure(
        { key, url, title: upload?.title ?? video },
        upload?.upload?.path ? { source: String(upload.upload.path), signal } : { signal },
      )
    } catch (error) {
      return failed(
        `${video} could not be indexed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (signal?.aborted === true) return failed('Looking at the video was aborted.')
    let shown
    try {
      shown = await looksToJpegs({ made, url, looks, run, section, signal })
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error))
    }
    /** @type {ToolContent[]} */
    const content = [
      {
        type: 'text',
        text: `${looks.length} ${looks.length === 1 ? 'look' : 'looks'} at ${made.title} (${key}), from the ${made.source.width}×${made.source.height} copy:`,
      },
    ]
    /** @type {Array<{ tMs: number, size: string, width: number, height: number, file: string }>} */
    const details = []
    for (const each of shown) {
      content.push(
        { type: 'text', text: lookLine(each.look, each.source, each.size, each.source.note) },
        { type: 'image', data: each.jpeg.toString('base64'), mimeType: 'image/jpeg' },
      )
      details.push({
        tMs: each.look.tMs,
        size: each.look.size,
        width: each.size.width,
        height: each.size.height,
        file: each.file,
      })
    }
    return { content, details: { video: key, looks: details } }
  },
})

/**
 * @param {string} text
 * @returns {string} the last line that says anything
 */
const lastLine = (text) =>
  text
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '')
    .at(-1) ?? ''

/**
 * @param {string} text
 * @returns {ToolResult}
 */
const failed = (text) => ({
  content: [{ type: 'text', text }],
  details: {},
  isError: true,
})
