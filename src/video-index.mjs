/**
 * A video indexed on the phone, once, so the model can look at any moment
 * of it sharply and find its way by what it saw: the video downloaded
 * small (480p at most), cut into shots by ffmpeg's scene score, each shot
 * shown as one tile stamped with its time — a tile more inside a long
 * shot, flash cuts merged into the shot before them, tiles that look
 * alike dropped — the tiles tiled into sheets of sixteen, and the tone of
 * the audio read as pauses and loud stretches. Kept under `root/<key>/`:
 * `source.mp4`, `index.json`, `tiles/`, `sheets/`. Built in the
 * background; a second ask finds it made.
 *
 * @typedef {{ startMs: number, endMs: number }} Shot
 * @typedef {{ tMs: number, shot: number, filler: boolean, file: string }} Tile
 * @typedef {{ index: number, tiles: Tile[], file: string, fromMs: number, toMs: number }} Sheet
 * @typedef {{ startMs: number, endMs: number }} Span
 * @typedef {{ pauses: Span[], loud: Span[], integrated: number | null }} Prosody
 * @typedef {{ file: string, width: number, height: number, fps: number, durationMs: number }} Source
 * @typedef {{
 *   key: string, url: string, title: string, source: Source, shots: Shot[], tiles: Tile[],
 *   sheets: Sheet[], prosody: Prosody, builtAt: number, elapsedMs: number,
 * }} Index
 * @typedef {{ state: 'none' } | { state: 'building', step: string, done: number, total: number } | { state: 'ready' } | { state: 'failed', error: string }} Status
 * @typedef {(step: string, done: number, total: number) => void} Progress
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clock } from './captions.mjs'
import { FONT, runFfmpeg, runFfprobe } from './ffmpeg.mjs'
import { runCommand } from './yt-dlp.mjs'

/** A frame whose scene score passes this starts a new shot (measured on the test video: 60 of 61 cuts). */
export const SCENE_THRESHOLD = 0.35

/** A shot shorter than this is a flash, and belongs to the shot before it. */
export const MIN_SHOT_MS = 500

/** A shot's tile shows this long after its cut: a cut's first frame is often a transition. */
export const SHOT_INSET_MS = 500

/** A shot longer than this gets another tile every so often. */
export const FILLER_MS = 10_000

export const TILE_WIDTH = 320
export const SHEET_COLUMNS = 4
export const SHEET_ROWS = 4
export const TILES_PER_SHEET = SHEET_COLUMNS * SHEET_ROWS

/** Tiles whose difference hashes sit closer than this are the same picture. */
export const DUPLICATE_DISTANCE = 6

/** A download may take this long: 480p of a long video over a phone's network. */
export const DOWNLOAD_TIMEOUT_MS = 20 * 60_000

/** A stamp sits this far inside its tile's corner. */
const STAMP_INSET = 4
const STAMP_SIZE = 20

/** yt-dlp's choice: the best h264 picture no taller than 480p with its audio, else whatever is small. */
export const DOWNLOAD_FORMAT =
  'bv*[height<=480][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b'

/**
 * The moments a pass over the video selected frames for: each frame's
 * time as showinfo prints it.
 *
 * @param {string} stderr what the pass printed
 * @returns {number[]} milliseconds, in order
 */
export const chosenOf = (stderr) =>
  [...stderr.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)].map((found) =>
    Math.round(Number(found[1]) * 1000),
  )

/** The moments the detection pass found: every frame past a cut, by the time showinfo gives it. */
export const cutsOf = chosenOf

/**
 * The shots of a video from the cuts its detection pass found: the first
 * starts at 0, each ends where the next begins, the last at the video's
 * end; a flash shorter than MIN_SHOT_MS is no cut of its own.
 *
 * @param {number[]} cuts milliseconds, in order
 * @param {number} durationMs
 * @returns {Shot[]}
 */
export const shotsOf = (cuts, durationMs) => {
  /** @type {number[]} */
  const starts = [0]
  for (const cut of cuts) {
    if (cut >= durationMs) break
    if (cut - /** @type {number} */ (starts.at(-1)) < MIN_SHOT_MS) continue
    starts.push(cut)
  }
  /** @type {Shot[]} */
  const shots = []
  starts.forEach((startMs, i) => {
    const next = starts[i + 1]
    const endMs = next === undefined ? durationMs : next
    if (endMs > startMs) shots.push({ startMs, endMs })
  })
  return shots
}

/**
 * The moments the shots are shown at: one per shot, SHOT_INSET_MS after
 * its cut or halfway through a shorter shot, and one more every FILLER_MS
 * inside a long shot.
 *
 * @param {Shot[]} shots
 * @returns {Array<{ tMs: number, shot: number, filler: boolean }>}
 */
export const tilesOf = (shots) =>
  shots.flatMap((shot, i) => {
    const length = shot.endMs - shot.startMs
    /** @type {Array<{ tMs: number, shot: number, filler: boolean }>} */
    const tiles = [
      { tMs: shot.startMs + Math.min(SHOT_INSET_MS, length / 2), shot: i, filler: false },
    ]
    for (let tMs = shot.startMs + FILLER_MS; tMs < shot.endMs - 250; tMs += FILLER_MS) {
      tiles.push({ tMs, shot: i, filler: true })
    }
    return tiles
  })

/**
 * The ffmpeg `select` that keeps the frames around given moments, a
 * window of half a frame either way each; nothing when there are none.
 *
 * @param {Array<{ tMs: number }>} tiles the moments to show
 * @param {number} frameMs the time between two frames
 * @returns {string}
 */
export const selectWindows = (tiles, frameMs) => {
  const half = frameMs / 2000
  const windows = tiles.map(
    (tile) =>
      `between(t\\,${(tile.tMs / 1000 - half).toFixed(5)}\\,${(tile.tMs / 1000 + half).toFixed(5)})`,
  )
  return windows.length === 0 ? '' : `select='${windows.join('+')}'`
}

/** @type {bigint[]} */
const BITS = Array.from({ length: 192 }, (_, bit) => 2n ** BigInt(bit))

/**
 * @typedef {{ hash: bigint, mean: [number, number, number] }} Signature what a thumbnail looks like
 */

/**
 * The difference hash of a 9×8 RGB thumbnail: per channel one bit for
 * each pair of neighbouring pixels in a row, set where the channel falls.
 *
 * @param {Buffer} rgb 216 bytes
 * @returns {bigint}
 */
export const dhash = (rgb) => {
  let hash = 0n
  for (let channel = 0; channel < 3; channel += 1) {
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        const left = rgb[(row * 9 + col) * 3 + channel] ?? 0
        const right = rgb[(row * 9 + col + 1) * 3 + channel] ?? 0
        if (left > right) hash |= BITS[channel * 64 + row * 8 + col] ?? 0n
      }
    }
  }
  return hash
}

/**
 * What a thumbnail looks like: its difference hash, and its mean colour —
 * a gradient hash maps every flat card to zero whatever its colour, and
 * title cards are flat.
 *
 * @param {Buffer} rgb 216 bytes
 * @returns {Signature}
 */
export const signatureOf = (rgb) => {
  let red = 0
  let green = 0
  let blue = 0
  for (let pixel = 0; pixel < 72; pixel += 1) {
    red += rgb[pixel * 3] ?? 0
    green += rgb[pixel * 3 + 1] ?? 0
    blue += rgb[pixel * 3 + 2] ?? 0
  }
  return { hash: dhash(rgb), mean: [red / 72, green / 72, blue / 72] }
}

/**
 * Whether two thumbnails are the same picture to the eye: near enough in
 * structure, and in colour.
 *
 * @param {Signature} a
 * @param {Signature} b
 * @param {number} [maxDistance]
 * @returns {boolean}
 */
export const alike = (a, b, maxDistance = DUPLICATE_DISTANCE) =>
  hamming(a.hash, b.hash) <= maxDistance &&
  a.mean.reduce((sum, value, channel) => sum + Math.abs(value - (b.mean[channel] ?? 0)), 0) <= 24

/**
 * How many bits two hashes differ in.
 *
 * @param {bigint} a
 * @param {bigint} b
 * @returns {number}
 */
export const hamming = (a, b) => {
  let diff = a ^ b
  let count = 0
  while (diff !== 0n) {
    diff &= diff - 1n
    count += 1
  }
  return count
}

/**
 * The indices of the frames worth a tile: not within a frame and a half
 * of the one kept before, and not the same picture as it either.
 *
 * @param {{ tMs: number, look: Signature }[]} frames in time order
 * @param {number} frameMs the time between two frames
 * @param {number} [maxDistance]
 * @returns {number[]} kept indices, in order
 */
export const keptIndices = (frames, frameMs, maxDistance = DUPLICATE_DISTANCE) => {
  /** @type {number[]} */
  const kept = []
  frames.forEach((frame, i) => {
    const last = kept.at(-1)
    if (last === undefined) {
      kept.push(i)
      return
    }
    const before = frames[last]
    if (before === undefined) return
    if (frame.tMs - before.tMs <= frameMs * 1.5) return
    if (alike(before.look, frame.look, maxDistance)) return
    kept.push(i)
  })
  return kept
}

/**
 * The tiles with the ones that are the same picture as the one kept
 * before them dropped.
 *
 * @template {{ tMs: number }} T
 * @param {T[]} tiles
 * @param {Signature[]} looks one per tile, in order
 * @param {number} [maxDistance]
 * @returns {T[]}
 */
export const dedupe = (tiles, looks, maxDistance = DUPLICATE_DISTANCE) => {
  /** @type {T[]} */
  const kept = []
  /** @type {Signature | null} */
  let last = null
  tiles.forEach((tile, i) => {
    const look = looks[i]
    if (look === undefined) return
    if (last !== null && alike(last, look, maxDistance)) return
    kept.push(tile)
    last = look
  })
  return kept
}

/**
 * The tiles grouped into sheets, in order.
 *
 * @template T
 * @param {T[]} tiles
 * @returns {Array<{ index: number, tiles: T[] }>}
 */
export const sheetsOf = (tiles) => {
  /** @type {Array<{ index: number, tiles: T[] }>} */
  const sheets = []
  for (let i = 0; i < tiles.length; i += TILES_PER_SHEET) {
    sheets.push({ index: sheets.length, tiles: tiles.slice(i, i + TILES_PER_SHEET) })
  }
  return sheets
}

/**
 * The arguments that tile up to sixteen numbered JPEGs from a folder into
 * one sheet, each stamped with its time where its label says.
 *
 * @param {{ tilesDir: string, start: number, file: string, labels: Array<{ x: number, y: number, text: string }>, fontSize?: number }} sheet `start` is the first tile's number
 * @returns {string[]}
 */
export const sheetArgs = ({ tilesDir, start, file, labels, fontSize = STAMP_SIZE }) => {
  const stamps = labels.map(
    (label) =>
      `drawtext=fontfile='${FONT}':text='${label.text.replaceAll(':', '\\:')}'` +
      `:x=${label.x}:y=${label.y}:fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.6`,
  )
  return [
    '-start_number',
    String(start),
    '-i',
    join(tilesDir, '%03d.jpg'),
    '-vf',
    [`tile=${SHEET_COLUMNS}x${SHEET_ROWS}:color=black`, ...stamps].join(','),
    '-frames:v',
    '1',
    '-q:v',
    '3',
    '-update',
    '1',
    file,
  ]
}

/**
 * The loud stretches of a momentary-loudness trace: where it sits at
 * least 6 LU over the median for a second or more.
 *
 * @param {number[]} momentary LUFS, one per step
 * @param {number} [stepMs]
 * @returns {Span[]}
 */
export const loudSpans = (momentary, stepMs = 100) => {
  if (momentary.length === 0) return []
  const sorted = [...momentary].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0
  /** @type {Span[]} */
  const spans = []
  let from = -1
  /** @param {number} to */
  const close = (to) => {
    if (from >= 0 && (to - from) * stepMs >= 1000) {
      spans.push({ startMs: from * stepMs, endMs: to * stepMs })
    }
  }
  momentary.forEach((value, i) => {
    if (value >= median + 6) {
      if (from < 0) from = i
      return
    }
    close(i)
    from = -1
  })
  close(momentary.length)
  return spans
}

/**
 * The tone of a video's audio from what one pass printed: the pauses
 * silencedetect found, the loud stretches of ebur128's momentary trace
 * and its integrated loudness.
 *
 * @param {string} stderr silencedetect's lines
 * @param {string} stdout ebur128's momentary loudness per 100 ms
 * @returns {Prosody}
 */
export const prosodyOf = (stderr, stdout) => {
  const starts = [...stderr.matchAll(/silence_start: (\d+(?:\.\d+)?)/g)].map(
    (found) => Number(found[1]) * 1000,
  )
  const ends = [...stderr.matchAll(/silence_end: (\d+(?:\.\d+)?)/g)].map(
    (found) => Number(found[1]) * 1000,
  )
  const pauses = starts.flatMap((startMs, i) => {
    const endMs = ends[i]
    return endMs === undefined ? [] : [{ startMs, endMs }]
  })
  const momentary = [...stdout.matchAll(/lavfi\.r128\.M=(-?[\d.]+)/g)].map((found) =>
    Number(found[1]),
  )
  const integrated = /I:\s+(-?[\d.]+) LUFS/.exec(stderr)
  return {
    pauses,
    loud: loudSpans(momentary),
    integrated: integrated === null ? null : Number(integrated[1]),
  }
}

/**
 * The tone as one line of beats, as far as it has any.
 *
 * @param {Prosody} prosody
 * @returns {string | null}
 */
export const prosodyLine = (prosody) => {
  /** @type {string[]} */
  const parts = []
  if (prosody.loud.length > 0) {
    const loud = prosody.loud
      .slice(0, 6)
      .map((span) => `${clock(span.startMs)}–${clock(span.endMs)}`)
    parts.push(`loud ${loud.join(', ')}${prosody.loud.length > 6 ? ', …' : ''}`)
  }
  if (prosody.pauses.length > 0) {
    const pauses = prosody.pauses.slice(0, 8).map((span) => {
      const seconds = ((span.endMs - span.startMs) / 1000).toFixed(1)
      return `${clock(span.startMs)} (${seconds} s)`
    })
    parts.push(`pauses at ${pauses.join(', ')}${prosody.pauses.length > 8 ? ', …' : ''}`)
  }
  if (parts.length === 0) return null
  const overall =
    prosody.integrated === null
      ? ''
      : `; ${String(prosody.integrated).replace('-', '−')} LUFS overall`
  return `Tone: ${parts.join('; ')}${overall}.`
}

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
 * What a video file is: its picture's size, its frame rate, its length.
 *
 * @param {string} file
 * @returns {Promise<Source>}
 * @throws {Error} when ffprobe cannot read it
 */
export const probeSource = async (file) => {
  const { code, json, stderr } = await runFfprobe([
    '-show_entries',
    'stream=codec_type,width,height,r_frame_rate:format=duration',
    '-of',
    'json',
    file,
  ])
  const video =
    code === 0
      ? (json?.streams ?? []).find(
          (/** @type {{ codec_type?: string }} */ stream) => stream.codec_type === 'video',
        )
      : undefined
  if (code !== 0 || video === undefined) {
    throw new Error(`ffprobe could not read the video: ${lastLine(stderr)}`)
  }
  const [numerator, denominator] = String(video.r_frame_rate ?? '0/1')
    .split('/')
    .map(Number)
  const durationSeconds = Number(json?.format?.duration)
  return {
    file,
    width: Number(video.width),
    height: Number(video.height),
    fps: (numerator ?? 0) / (denominator || 1),
    durationMs: Math.round((Number.isFinite(durationSeconds) ? durationSeconds : 0) * 1000),
  }
}

/**
 * Download a video's small copy with yt-dlp into a folder, as `source.mp4`.
 *
 * @param {string} url
 * @param {string} into
 * @param {AbortSignal | undefined} [signal]
 * @returns {Promise<{ file: string }>}
 * @throws {Error} when yt-dlp fails
 */
export const downloadWithYtdlp = async (url, into, signal) => {
  const file = join(into, 'source.mp4')
  const run = await runCommand(
    'yt-dlp',
    [
      '--no-warnings',
      '--no-progress',
      '--no-playlist',
      '-f',
      DOWNLOAD_FORMAT,
      '--merge-output-format',
      'mp4',
      '--remux-video',
      'mp4',
      '-o',
      file,
      url,
    ],
    { signal, timeoutMs: DOWNLOAD_TIMEOUT_MS },
  )
  if (run.code !== 0) throw new Error(lastLine(run.stderr) || `yt-dlp exited with ${run.code}`)
  return { file }
}

/**
 * The video index: one built copy per video under `root/<key>/`.
 *
 * @param {{
 *   root: string,
 *   download?: (url: string, into: string, signal?: AbortSignal) => Promise<{ file: string }>,
 *   run?: typeof runFfmpeg,
 *   probe?: typeof probeSource,
 *   now?: () => number,
 * }} deps `download` fetches the video's small copy into a folder;
 *   injectable so specs never touch the network
 */
export const createVideoIndex = ({
  root,
  download = downloadWithYtdlp,
  run = runFfmpeg,
  probe = probeSource,
  now = Date.now,
}) => {
  /** @type {Map<string, { state: 'building', step: string, done: number, total: number } | { state: 'failed', error: string }>} */
  const memory = new Map()
  /** @type {Map<string, Promise<Index>>} */
  const building = new Map()

  /**
   * @param {string} key
   * @returns {string} the video's folder
   */
  const dirOf = (key) => join(root, key)

  /**
   * A made index from its file, null when there is none.
   *
   * @param {string} key
   * @returns {Promise<Index | null>}
   */
  const read = async (key) => {
    try {
      const parsed = JSON.parse(await readFile(join(dirOf(key), 'index.json'), 'utf8'))
      return parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.tiles)
        ? /** @type {Index} */ (parsed)
        : null
    } catch {
      return null
    }
  }

  /**
   * The frames at given moments, as files in a folder numbered from one
   * in time order, each 320 pixels wide, with a 9×8 RGB thumbnail per
   * frame in a raw file beside them. A moment with no frame near it
   * simply has none.
   *
   * @param {string} file the video
   * @param {string} into the folder to write `NNN.jpg` and `thumbs.raw` into
   * @param {Array<{ tMs: number }>} tiles the moments to show
   * @param {number} frameMs
   * @returns {Promise<{ produced: number[], thumbs: string }>}
   * @throws {Error} when ffmpeg fails
   */
  const extract = async (file, into, tiles, frameMs) => {
    const windows = selectWindows(tiles, frameMs)
    if (windows === '') return { produced: [], thumbs: '' }
    const thumbs = join(into, 'thumbs.raw')
    const extraction = await run([
      '-i',
      file,
      '-an',
      '-sn',
      '-dn',
      '-filter_complex',
      `[0:v]${windows},showinfo,split[a][b];[a]scale=${TILE_WIDTH}:-2[t];[b]scale=9:8,format=rgb24[h]`,
      '-map',
      '[t]',
      '-fps_mode',
      'vfr',
      '-q:v',
      '4',
      join(into, '%03d.jpg'),
      '-map',
      '[h]',
      '-fps_mode',
      'vfr',
      '-f',
      'rawvideo',
      thumbs,
    ])
    if (extraction.code !== 0) {
      throw new Error(`frame extraction failed: ${lastLine(extraction.stderr)}`)
    }
    return { produced: chosenOf(extraction.stderr), thumbs }
  }

  /**
   * Build a video's index, step by step, saying how far it has got. An
   * uploaded video is read where it lies; a linked one is downloaded.
   *
   * @param {{ key: string, url: string, title: string }} watched
   * @param {Progress} onProgress
   * @param {AbortSignal | undefined} signal
   * @param {string | undefined} source an uploaded file to index in place
   * @returns {Promise<Index>}
   * @throws {Error} when any step fails, saying which
   */
  const build = async (watched, onProgress, signal, source) => {
    const started = now()
    const dir = dirOf(watched.key)
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    onProgress('download', 0, 1)
    const file = source ?? (await download(watched.url, dir, signal)).file
    onProgress('download', 1, 1)
    const source_ = await probe(file)
    const frameMs = source_.fps > 0 ? 1000 / source_.fps : 41.7

    onProgress('shots', 0, 1)
    const detection = await run([
      '-i',
      file,
      '-an',
      '-sn',
      '-dn',
      `-vf`,
      `scale=160:-2,select='gt(scene\\,${SCENE_THRESHOLD})',showinfo`,
      '-fps_mode',
      'vfr',
      '-f',
      'null',
      '-',
    ])
    if (detection.code !== 0) {
      throw new Error(`scene detection failed: ${lastLine(detection.stderr)}`)
    }
    const shots = shotsOf(chosenOf(detection.stderr), source_.durationMs)
    const wanted = tilesOf(shots)
    onProgress('shots', 1, 1)

    const frames = join(dir, 'frames')
    const tilesDir = join(dir, 'tiles')
    await mkdir(frames, { recursive: true })
    const { produced, thumbs } = await extract(file, frames, wanted, frameMs)
    const raw = await readFile(thumbs).catch(() => Buffer.alloc(0))
    const framesFound = produced.map((tMs, i) => ({
      tMs,
      look: signatureOf(raw.subarray(i * 216, i * 216 + 216)),
    }))
    const tolerance = Math.max(frameMs, 60)
    await mkdir(tilesDir, { recursive: true })
    /** @type {Tile[]} */
    const tiles = []
    for (const i of keptIndices(framesFound, frameMs)) {
      const tMs = produced[i]
      if (tMs === undefined) continue
      const moment = wanted.find((tile) => Math.abs(tile.tMs - tMs) <= tolerance)
      const kept = `${String(tiles.length + 1).padStart(3, '0')}.jpg`
      await rename(join(frames, `${String(i + 1).padStart(3, '0')}.jpg`), join(tilesDir, kept))
      tiles.push({
        tMs,
        shot: moment?.shot ?? -1,
        filler: moment?.filler ?? false,
        file: join(tilesDir, kept),
      })
    }
    await rm(frames, { recursive: true, force: true })

    const tileHeight = Math.round((TILE_WIDTH * source_.height) / source_.width / 2) * 2
    const sheetsDir = join(dir, 'sheets')
    await mkdir(sheetsDir, { recursive: true })
    /** @type {Sheet[]} */
    const sheets = []
    const groups = sheetsOf(tiles)
    for (const group of groups) {
      onProgress('sheets', group.index + 1, groups.length)
      const file = join(sheetsDir, `${String(group.index + 1).padStart(2, '0')}.jpg`)
      const labels = group.tiles.map((tile, i) => ({
        x: (i % SHEET_COLUMNS) * TILE_WIDTH + STAMP_INSET,
        y: Math.floor(i / SHEET_COLUMNS) * tileHeight + STAMP_INSET,
        text: clock(tile.tMs),
      }))
      const sheet = await run(
        sheetArgs({ tilesDir, start: group.index * TILES_PER_SHEET + 1, file, labels }),
      )
      if (sheet.code !== 0) {
        throw new Error(`sheet ${group.index + 1} failed: ${lastLine(sheet.stderr)}`)
      }
      sheets.push({
        index: group.index,
        tiles: group.tiles,
        file,
        fromMs: group.tiles[0]?.tMs ?? 0,
        toMs: group.tiles.at(-1)?.tMs ?? 0,
      })
    }

    onProgress('tone', 0, 1)
    const tone = await run([
      '-i',
      file,
      '-vn',
      '-af',
      'silencedetect=n=-35dB:d=0.7,ebur128=metadata=1:peak=none,ametadata=print:key=lavfi.r128.M:file=-',
      '-f',
      'null',
      '-',
    ])
    const prosody =
      tone.code === 0
        ? prosodyOf(tone.stderr, tone.stdout.toString('utf8'))
        : { pauses: [], loud: [], integrated: null }

    /** @type {Index} */
    const index = {
      key: watched.key,
      url: watched.url,
      title: watched.title,
      source: source_,
      shots,
      tiles,
      sheets,
      prosody,
      builtAt: now(),
      elapsedMs: now() - started,
    }
    await writeFile(join(dir, 'index.json.part'), JSON.stringify(index))
    await rename(join(dir, 'index.json.part'), join(dir, 'index.json'))
    onProgress('done', sheets.length, sheets.length)
    return index
  }

  return {
    /**
     * The video's index: the one made before when there is one, else one
     * built now — asked for twice at once, built once.
     *
     * @param {{ key: string, url: string, title: string }} watched
     * @param {{ onProgress?: Progress, signal?: AbortSignal, source?: string }} [options] `source` is an uploaded file to index in place of a download
     * @returns {Promise<Index>}
     * @throws {Error} when the index cannot be built, saying why
     */
    async ensure(watched, { onProgress = () => undefined, signal, source } = {}) {
      const made = await read(watched.key)
      if (made !== null) return made
      const inFlight = building.get(watched.key)
      if (inFlight !== undefined) return inFlight
      const report = (
        /** @type {string} */ step,
        /** @type {number} */ done,
        /** @type {number} */ total,
      ) => {
        memory.set(watched.key, { state: 'building', step, done, total })
        onProgress(step, done, total)
      }
      report('download', 0, 1)
      const started = build(watched, report, signal, source)
      building.set(watched.key, started)
      try {
        const index = await started
        memory.delete(watched.key)
        return index
      } catch (error) {
        memory.set(watched.key, {
          state: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
        throw error
      } finally {
        if (building.get(watched.key) === started) building.delete(watched.key)
      }
    },

    /**
     * Where a video's index stands: none, building (and how far), ready,
     * or failed (and why).
     *
     * @param {string} key
     * @returns {Promise<Status>}
     */
    async status(key) {
      const known = memory.get(key)
      if (known?.state === 'failed') return known
      if (known?.state === 'building') {
        const made = await read(key).catch(() => null)
        return made === null ? known : { state: 'ready' }
      }
      return (await read(key)) !== null ? { state: 'ready' } : { state: 'none' }
    },

    /**
     * The index made before, or null; nothing is built.
     *
     * @param {string} key
     * @returns {Promise<Index | null>}
     */
    get: (key) => read(key),
    dirOf,
  }
}
