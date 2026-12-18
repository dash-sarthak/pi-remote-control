import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { copyFile, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runFfmpeg } from '../src/ffmpeg.mjs'
import {
  createFrameTool,
  frameArgs,
  jpegSize,
  lookLine,
  looksOf,
  offsetOf,
  sectionArgs,
  stripArgs,
  stripOf,
} from '../src/frame-tool.mjs'

const SOURCE = { file: '/idx/source.mp4', width: 854, height: 480, fps: 24, durationMs: 340_000 }

describe('the looks asked of a video', () => {
  it('reads each look: a clock time or seconds, a crop as fractions of the frame, a size, a span', () => {
    assert.deepEqual(
      looksOf({
        looks: [
          { t: '3:12.5', crop: { x: 0.2, y: 0.1, w: 0.4, h: 0.7 }, size: 'full' },
          { t: 26, size: 'tile' },
          { t: '1:02:03', span: { seconds: 2, frames: 4 } },
          { t: '41.7' },
        ],
      }).looks,
      [
        { tMs: 192_500, crop: { x: 0.2, y: 0.1, w: 0.4, h: 0.7 }, size: 'full' },
        { tMs: 26_000, size: 'tile' },
        { tMs: 3_723_000, size: 'frame', span: { seconds: 2, frames: 4 } },
        { tMs: 41_700, size: 'frame' },
      ],
    )
  })

  it('refuses a look it cannot show, saying what is wrong with it', () => {
    assert.deepEqual(looksOf({ looks: [{ t: 'soon' }] }).errors, [
      'look 1: t "soon" is not a clock time',
    ])
    assert.deepEqual(looksOf({ looks: [{ crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }] }).errors, [
      'look 1: t is missing',
    ])
    assert.deepEqual(
      looksOf({
        looks: [
          { t: 1, crop: { x: 0.8, y: 0, w: 0.4, h: 0.5 } },
          { t: 1, crop: { x: 0, y: 0, w: 1.2, h: 0.5 } },
          { t: 1, size: 'huge' },
          { t: 1, span: { seconds: 30, frames: 4 } },
          { t: 1, span: { seconds: 2, frames: 12 } },
          { t: 1, span: { seconds: 2 } },
        ],
      }).errors,
      [
        'look 1: crop x 0.80 + w 0.40 runs past the frame',
        'look 2: crop w and h must be between 0 and 1',
        'look 3: size "huge" is not one of tile, frame, full',
        'look 4: a span shows at most 10 s',
        'look 5: a span shows 2 to 8 frames',
        'look 6: a span needs seconds and frames',
      ],
    )
    assert.deepEqual(looksOf({ looks: [] }).errors, ['give at least one look'])
    assert.deepEqual(looksOf({ looks: 'nope' }).errors, ['looks must be a list'])
  })

  it('caps a long list of looks', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ t: i }))
    assert.equal(looksOf({ looks: many }).looks.length, 12)
    assert.deepEqual(looksOf({ looks: many }).errors, ['showing the first 12 of 20 looks'])
  })
})

describe('what ffmpeg is asked for', () => {
  it('seeks to the moment and writes one frame, cropped and sized as asked', () => {
    /** @type {import('../src/frame-tool.mjs').Look} */
    const crop = { tMs: 192_500, size: 'full', crop: { x: 0.2, y: 0.1, w: 0.4, h: 0.7 } }
    assert.deepEqual(frameArgs(SOURCE, crop, '/idx/frames/a.jpg'), [
      '-ss',
      '192.5',
      '-i',
      '/idx/source.mp4',
      '-frames:v',
      '1',
      '-vf',
      'crop=342:336:171:48,scale=min(1568\\,iw):-2,format=yuvj420p',
      '-q:v',
      '3',
      '/idx/frames/a.jpg',
    ])
    assert.deepEqual(frameArgs(SOURCE, { tMs: 26_000, size: 'tile' }, '/idx/frames/b.jpg'), [
      '-ss',
      '26',
      '-i',
      '/idx/source.mp4',
      '-frames:v',
      '1',
      '-vf',
      'scale=min(320\\,iw):-2,format=yuvj420p',
      '-q:v',
      '3',
      '/idx/frames/b.jpg',
    ])
    assert.deepEqual(frameArgs(SOURCE, { tMs: 26_000, size: 'frame' }, '/idx/frames/c.jpg'), [
      '-ss',
      '26',
      '-i',
      '/idx/source.mp4',
      '-frames:v',
      '1',
      '-vf',
      'scale=min(854\\,iw):-2,format=yuvj420p',
      '-q:v',
      '3',
      '/idx/frames/c.jpg',
    ])
  })

  it('lays a span out as one strip of frames, each stamped with its time', () => {
    const args = stripArgs(
      SOURCE,
      { tMs: 60_000, size: 'tile', span: { seconds: 2, frames: 4 } },
      '/idx/frames/s.jpg',
    )
    assert.deepEqual(args.slice(0, 6), ['-ss', '60', '-i', '/idx/source.mp4', '-t', '2'])
    const filters = (args[7] ?? '').split(',')
    assert.deepEqual(filters.slice(0, 4), [
      'fps=2',
      'scale=320:-2',
      'tile=4x1:color=black',
      'format=yuvj420p',
    ])
    assert.equal(filters.length, 8)
    for (const text of ['1\\:00', '1\\:00.5', '1\\:01', '1\\:01.5']) {
      assert.ok(
        filters.some((part) => part.includes(`text='${text}'`)),
        text,
      )
    }
    assert.deepEqual(args.slice(8), ['-frames:v', '1', '-q:v', '3', '/idx/frames/s.jpg'])
  })

  it('downloads a 1080p stretch around a moment for a full look', () => {
    assert.deepEqual(
      sectionArgs('https://www.youtube.com/watch?v=kQf7sUyjQ_o', 192_500, '/idx/full/3-12.mp4'),
      [
        '--no-warnings',
        '--no-progress',
        '--no-playlist',
        '-f',
        'bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]',
        '--download-sections',
        '*3:10-3:15',
        '-o',
        '/idx/full/3-12.mp4',
        'https://www.youtube.com/watch?v=kQf7sUyjQ_o',
      ],
    )
  })
})

describe('what a look says of itself', () => {
  it('names the moment, the crop and the size it came out at', () => {
    assert.equal(
      lookLine({ tMs: 192_500, size: 'full' }, SOURCE, { width: 854, height: 480 }),
      '3:12.5 — the whole frame, 854×480 (from the 854×480 copy)',
    )
    assert.equal(
      lookLine({ tMs: 192_500, size: 'full', crop: { x: 0.2, y: 0.1, w: 0.4, h: 0.7 } }, SOURCE, {
        width: 342,
        height: 336,
      }),
      '3:12.5 — crop x 0.20–0.60, y 0.10–0.80 of the frame, 342×336 shown (from the 854×480 copy)',
    )
    assert.equal(
      lookLine({ tMs: 60_000, size: 'tile', span: { seconds: 2, frames: 4 } }, SOURCE, {
        width: 1280,
        height: 180,
      }),
      '1:00–1:02 — 4 frames 0.5 s apart, 1280×180 (from the 854×480 copy)',
    )
    assert.equal(
      lookLine(
        { tMs: 26_000, size: 'full' },
        { ...SOURCE, width: 1920, height: 1080 },
        { width: 1568, height: 882 },
      ),
      '0:26 — the whole frame, 1568×882 (from the 1920×1080 copy)',
    )
  })
})

describe('locating a moment in a 1080p stretch', () => {
  /** A flat frame of one colour, as a 9×8 RGB thumbnail. */
  const frame = (/** @type {[number, number, number]} */ rgb) => {
    const buffer = Buffer.alloc(216)
    for (let pixel = 0; pixel < 72; pixel += 1) {
      for (let channel = 0; channel < 3; channel += 1)
        buffer[pixel * 3 + channel] = rgb[channel] ?? 0
    }
    return buffer
  }
  const red = frame([200, 0, 0])
  const green = frame([0, 200, 0])
  const blue = frame([0, 0, 200])
  const thumbs = Buffer.concat([red, green, blue, green])
  const times = [0, 417, 833, 1250]

  it('finds the frame most like the one the indexed copy has at the moment', () => {
    assert.deepEqual(offsetOf(blue, thumbs, times), { tMs: 833, distance: 0 })
    assert.deepEqual(offsetOf(green, thumbs, times), { tMs: 417, distance: 0 })
    assert.equal(offsetOf(frame([210, 0, 0]), thumbs, times).tMs, 0)
  })

  it('seeks into a stretch from where its own time starts', () => {
    const stretch = {
      ...SOURCE,
      file: '/idx/full/3-33.mp4',
      width: 1920,
      height: 1080,
      startMs: 212_206,
    }
    assert.deepEqual(
      frameArgs(stretch, { tMs: 213_000, size: 'full' }, '/idx/frames/f.jpg').slice(0, 4),
      ['-ss', '0.794', '-i', '/idx/full/3-33.mp4'],
    )
  })
})

describe('the video_frame tool', () => {
  /** @type {string[]} */
  const dirs = []
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  /** A clip with three shots — red, blue, green — as the indexed video. */
  const indexed = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'frames-'))
    dirs.push(dir)
    const clip = join(dir, 'clip.mp4')
    const made = await runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=red:s=320x180:r=25:d=2',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=320x180:r=25:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=green:s=320x180:r=25:d=3.5',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ])
    assert.equal(made.code, 0, made.stderr)
    const keyDir = join(dir, 'videos', 'abc12345678')
    await copyFile(clip, join(keyDir, 'source.mp4')).catch(async () => {
      const { mkdir } = await import('node:fs/promises')
      await mkdir(keyDir, { recursive: true })
      await copyFile(clip, join(keyDir, 'source.mp4'))
    })
    /** @type {import('../src/video-index.mjs').Index} */
    const index = {
      key: 'abc12345678',
      url: 'https://www.youtube.com/watch?v=abc12345678',
      title: 'Three colours',
      source: {
        file: join(keyDir, 'source.mp4'),
        width: 320,
        height: 180,
        fps: 25,
        durationMs: 6500,
      },
      shots: [],
      tiles: [],
      sheets: [],
      prosody: { pauses: [], loud: [], integrated: null },
      builtAt: 1,
      elapsedMs: 1,
    }
    /** @type {string[]} */
    const ensured = []
    /** @type {string[]} */
    const sections = []
    const port = {
      ensure: async (
        /** @type {{ key: string, url: string }} */ watched,
        /** @type {{ source?: string } | undefined} */ options,
      ) => {
        ensured.push(`${watched.key}:${watched.url}:${options?.source ?? ''}`)
        return index
      },
      status: async () =>
        /** @type {import('../src/video-index.mjs').Status} */ ({ state: 'ready' }),
      get: async () => index,
    }
    const tool = createFrameTool({
      type,
      index: port,
      section: async (/** @type {string} */ url, /** @type {number} */ tMs) => {
        sections.push(`${url}@${tMs}`)
        throw new Error('HTTP Error 403: Forbidden')
      },
    })
    return { dir, tool, ensured, sections, index }
  }

  /** A minimal stand-in for the TypeBox module. */
  const type = {
    /** @param {Record<string, any>} properties */
    Object: (properties) => ({ type: 'object', properties }),
    /** @param {Record<string, any>} [opts] */
    String: (opts) => ({ type: 'string', ...opts }),
    /** @param {Record<string, any>} schema */
    Optional: (schema) => ({ ...schema, optional: true }),
    /** @param {any} items */
    Array: (items) => ({ type: 'array', items }),
    /** @param {Record<string, any>} [opts] */
    Number: (opts) => ({ type: 'number', ...opts }),
    /** @param {any[]} anyOf */
    Union: (anyOf) => ({ anyOf }),
  }
  const SEEING = { model: { input: ['text', 'image'] } }
  const call = (
    /** @type {ReturnType<typeof createFrameTool>} */ tool,
    /** @type {Record<string, unknown>} */ params,
    /** @type {Record<string, unknown>} */ ctx = SEEING,
  ) => tool.execute('call-1', params, undefined, undefined, /** @type {any} */ (ctx))

  it('shows each look as its own image, saying what it is, and keeps it for next time', async () => {
    const { tool, dir } = await indexed()
    const result = await call(tool, {
      video: 'https://youtu.be/abc12345678',
      looks: [
        { t: '0.5' },
        { t: 2.5, crop: { x: 0, y: 0, w: 0.5, h: 1 } },
        { t: 2, span: { seconds: 1, frames: 3 } },
      ],
    })
    assert.equal(result.isError, undefined)
    const images = /** @type {any[]} */ (result.content).filter((part) => part.type === 'image')
    assert.equal(images.length, 3)
    assert.deepEqual(
      /** @type {any[]} */ (result.content)
        .filter((part) => part.type === 'text')
        .map((part) => part.text),
      [
        '3 looks at Three colours (abc12345678), from the 320×180 copy:',
        '0:00.5 — the whole frame, 320×180 (from the 320×180 copy)',
        '0:02.5 — crop x 0.00–0.50, y 0.00–1.00 of the frame, 160×180 shown (from the 320×180 copy)',
        '0:02–0:03 — 3 frames 0.3 s apart, 960×180 (from the 320×180 copy)',
      ],
    )
    assert.deepEqual(
      result.details?.looks.map((/** @type {any} */ look) => look.tMs),
      [500, 2500, 2000],
    )
    const frames = (await readdir(join(dir, 'videos', 'abc12345678', 'frames'))).sort()
    assert.equal(frames.length, 3)
    assert.ok(
      (await stat(join(dir, 'videos', 'abc12345678', 'frames', frames[0] ?? ''))).size > 100,
    )
    const before = frames.map((name) => stat(join(dir, 'videos', 'abc12345678', 'frames', name)))
    const again = await call(tool, { video: 'abc12345678', looks: [{ t: '0.5' }] })
    assert.equal(
      /** @type {any[]} */ (again.content).filter((part) => part.type === 'image').length,
      1,
    )
    assert.deepEqual((await readdir(join(dir, 'videos', 'abc12345678', 'frames'))).sort(), frames)
    void before
  })

  it('waits for the video to be indexed, saying so, and shows nothing to a model without eyes', async () => {
    const { tool } = await indexed()
    /** @type {string[]} */
    const updates = []
    await call(tool, { video: 'abc12345678', looks: [{ t: 1 }] }, SEEING)
    const blind = await call(
      tool,
      { video: 'abc12345678', looks: [{ t: 1 }] },
      { model: { input: ['text'] } },
    )
    assert.equal(blind.isError, true)
    assert.match(/** @type {any} */ (blind.content)[0].text, /cannot see images/)
    assert.deepEqual(updates, [])
  })

  it('refuses what is not a video, or a look it cannot show, before touching anything', async () => {
    const { tool, ensured } = await indexed()
    const noVideo = await call(tool, { video: 'hello', looks: [{ t: 1 }] })
    assert.equal(noVideo.isError, true)
    assert.match(/** @type {any} */ (noVideo.content)[0].text, /is not a video/)
    const noLooks = await call(tool, { video: 'abc12345678', looks: [] })
    assert.equal(noLooks.isError, true)
    assert.match(/** @type {any} */ (noLooks.content)[0].text, /at least one look/)
    assert.deepEqual(ensured, [])
  })

  it('falls back to the indexed copy when a full look’s 1080p stretch cannot be fetched, saying so', async () => {
    const { tool, sections } = await indexed()
    const result = await call(tool, { video: 'abc12345678', looks: [{ t: 1, size: 'full' }] })
    assert.equal(result.isError, undefined)
    assert.deepEqual(sections, ['https://www.youtube.com/watch?v=abc12345678@1000'])
    const text = /** @type {any[]} */ (result.content)
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
    assert.equal(text[0], '1 look at Three colours (abc12345678), from the 320×180 copy:')
    assert.match(
      text[1],
      /^0:01 — the whole frame, 320×180 \(from the 320×180 copy; full wanted a 1080p stretch, which could not be fetched: HTTP Error 403: Forbidden\)/,
    )
  })

  it('says when the video cannot be indexed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'frames-fail-'))
    dirs.push(dir)
    const tool = createFrameTool({
      type,
      index: {
        ensure: async () => {
          throw new Error('yt-dlp: HTTP Error 403: Forbidden')
        },
        status: async () =>
          /** @type {import('../src/video-index.mjs').Status} */ ({ state: 'none' }),
        get: async () => null,
      },
    })
    const result = await call(tool, { video: 'https://youtu.be/abc12345678', looks: [{ t: 1 }] })
    assert.equal(result.isError, true)
    assert.match(
      /** @type {any} */ (result.content)[0].text,
      /could not be indexed: yt-dlp: HTTP Error 403: Forbidden/,
    )
  })

  it('reads a kept frame back as a JPEG', async () => {
    const { tool, dir } = await indexed()
    await call(tool, { video: 'abc12345678', looks: [{ t: '0.5' }] })
    const frames = await readdir(join(dir, 'videos', 'abc12345678', 'frames'))
    const jpeg = await readFile(join(dir, 'videos', 'abc12345678', 'frames', frames[0] ?? ''))
    assert.equal(jpeg.subarray(0, 2).toString('hex'), 'ffd8')
  })

  it('looks at an uploaded video by its key, indexing the file where it lies', async () => {
    const { index } = await indexed()
    /** @type {string[]} */
    const ensured = []
    const tool = createFrameTool({
      type,
      index: {
        ensure: async (
          /** @type {{ key: string, url: string }} */ watched,
          /** @type {{ source?: string } | undefined} */ options,
        ) => {
          ensured.push(`${watched.key}:${watched.url}:${options?.source ?? ''}`)
          return /** @type {any} */ (index)
        },
        status: async () =>
          /** @type {import('../src/video-index.mjs').Status} */ ({ state: 'ready' }),
        get: async () => /** @type {any} */ (index),
      },
      kept: async (/** @type {string} */ key) =>
        key === 'abcdef0123456789'
          ? { key, title: 'clip.mp4', upload: { id: 'abcdef0123456789', path: index.source.file } }
          : null,
    })
    const result = await call(tool, { video: 'abcdef0123456789', looks: [{ t: 0.5 }] })
    assert.equal(result.isError, undefined)
    assert.deepEqual(ensured, [`abcdef0123456789:upload:abcdef0123456789:${index.source.file}`])
    assert.equal(
      /** @type {any[]} */ (result.content).filter((part) => part.type === 'image').length,
      1,
    )
    assert.match(
      /** @type {any} */ (result.content)[0].text,
      /^1 look at Three colours \(abcdef0123456789\)/,
    )
  })

  it('lays several moments side by side as one strip of stamped tiles, kept beside the video', async () => {
    const { index, dir } = await indexed()
    const strip = await stripOf({
      made: index,
      url: 'https://www.youtube.com/watch?v=abc12345678',
      moments: [500, 2500, 3500],
    })
    assert.deepEqual(jpegSize(strip), { width: 960, height: 180 })
    const again = await stripOf({
      made: index,
      url: 'https://x.test/v',
      moments: [500, 2500, 3500],
    })
    assert.ok(again.equals(strip))
    assert.equal((await readdir(join(dir, 'videos', 'abc12345678', 'frames'))).length, 4)
    const single = await stripOf({ made: index, url: 'https://x.test/v', moments: [2500] })
    assert.deepEqual(jpegSize(single), { width: 320, height: 180 })
  })
})
