import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { copyFile, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runFfmpeg } from '../src/ffmpeg.mjs'
import {
  FILLER_MS,
  MIN_SHOT_MS,
  TILES_PER_SHEET,
  alike,
  chosenOf,
  createVideoIndex,
  cutsOf,
  dedupe,
  dhash,
  hamming,
  keptIndices,
  prosodyLine,
  prosodyOf,
  selectWindows,
  sheetArgs,
  sheetsOf,
  shotsOf,
  signatureOf,
  tilesOf,
} from '../src/video-index.mjs'

/** What pass 1 prints for the frames past a cut: the first frame of each shot, as showinfo lines. */
const SHOWINFO = `
[Parsed_showinfo_1 @ 0x123] [info] n:   0 pts:      0 pts_time:0       pos:      0 fmt:yuv420p
[Parsed_showinfo_1 @ 0x123] [info] n:   1 pts:  52224 pts_time:3.44    pos:   1000 fmt:yuv420p
[Parsed_showinfo_1 @ 0x123] [info] n:   2 pts:  63744 pts_time:4.198   pos:   2000 fmt:yuv420p
[Parsed_showinfo_1 @ 0x123] [info] n:   3 pts:  64512 pts_time:4.2487  pos:   2100 fmt:yuv420p
[Parsed_showinfo_1 @ 0x123] [info] n:   4 pts: 111360 pts_time:7.328   pos:   3000 fmt:yuv420p
`

describe('the shot list', () => {
  it('reads the cut moments out of what the detection pass prints', () => {
    assert.deepEqual(cutsOf(SHOWINFO), [0, 3440, 4198, 4249, 7328])
    assert.deepEqual(cutsOf(''), [])
  })

  it('merges a flash shorter than half a second into the shot before it', () => {
    const shots = shotsOf(cutsOf(SHOWINFO), 10_000)
    assert.deepEqual(shots, [
      { startMs: 0, endMs: 3440 },
      { startMs: 3440, endMs: 4198 },
      { startMs: 4198, endMs: 7328 },
      { startMs: 7328, endMs: 10_000 },
    ])
    assert.equal(MIN_SHOT_MS, 500)
  })

  it('shows each shot a little after its cut, and a long shot again every ten seconds', () => {
    const tiles = tilesOf([
      { startMs: 0, endMs: 600 },
      { startMs: 600, endMs: 1500 },
      { startMs: 1500, endMs: 1500 + 25_400 },
      { startMs: 26_900, endMs: 27_100 },
    ])
    assert.deepEqual(tiles, [
      { tMs: 300, shot: 0, filler: false },
      { tMs: 1050, shot: 1, filler: false },
      { tMs: 2000, shot: 2, filler: false },
      { tMs: 11_500, shot: 2, filler: true },
      { tMs: 21_500, shot: 2, filler: true },
      { tMs: 27_000, shot: 3, filler: false },
    ])
    assert.equal(FILLER_MS, 10_000)
  })

  it('asks ffmpeg for the frames around those moments, one window each', () => {
    const windows = selectWindows([{ tMs: 300 }, { tMs: 1100 }], 41.7)
    assert.equal(windows, "select='between(t\\,0.27915\\,0.32085)+between(t\\,1.07915\\,1.12085)'")
    assert.equal(selectWindows([], 41.7), '')
  })

  it('reads back which moments the extraction pass actually produced', () => {
    const chosen = chosenOf(SHOWINFO)
    assert.deepEqual(chosen, [0, 3440, 4198, 4249, 7328])
  })

  it('groups the tiles into sheets of sixteen', () => {
    const tiles = Array.from({ length: 35 }, (_, i) => ({ tMs: i * 1000, shot: i, filler: false }))
    const sheets = sheetsOf(tiles)
    assert.equal(TILES_PER_SHEET, 16)
    assert.deepEqual(
      sheets.map((sheet) => [sheet.index, sheet.tiles.length]),
      [
        [0, 16],
        [1, 16],
        [2, 3],
      ],
    )
    assert.deepEqual(sheetsOf([]), [])
  })
})

describe('telling duplicate tiles apart', () => {
  /** 9×8 RGB thumbnails: a flat grey frame, one with a step in the middle of every row, a red card, a blue card. */
  const flat = Buffer.alloc(216, 100)
  const stepped = Buffer.alloc(216, 100)
  for (let row = 0; row < 8; row += 1) {
    for (let col = 4; col < 9; col += 1) {
      for (let channel = 0; channel < 3; channel += 1) stepped[(row * 9 + col) * 3 + channel] = 20
    }
  }
  const red = Buffer.alloc(216, 0)
  const blue = Buffer.alloc(216, 0)
  for (let pixel = 0; pixel < 72; pixel += 1) {
    red[pixel * 3] = 200
    blue[pixel * 3 + 2] = 200
  }

  it('hashes a thumbnail by where each channel falls from pixel to pixel', () => {
    assert.equal(dhash(flat), 0n)
    assert.notEqual(dhash(stepped), 0n)
    assert.equal(hamming(dhash(flat), dhash(flat)), 0)
    assert.equal(hamming(dhash(flat), dhash(stepped)), 24)
  })

  it('tells a red card from a blue one, which a gradient hash alone cannot', () => {
    assert.equal(dhash(red), dhash(blue))
    assert.equal(alike(signatureOf(flat), signatureOf(stepped)), false)
    assert.equal(alike(signatureOf(flat), signatureOf(flat)), true)
    assert.equal(alike(signatureOf(red), signatureOf(blue)), false)
  })

  it('drops a tile that is the same picture as the one before it, keeping the first of a run', () => {
    const tiles = [{ tMs: 0 }, { tMs: 500 }, { tMs: 1000 }, { tMs: 1500 }, { tMs: 2000 }]
    const looks = [flat, flat, stepped, stepped, flat].map(signatureOf)
    assert.deepEqual(
      dedupe(tiles, looks).map((tile) => tile.tMs),
      [0, 1000, 2000],
    )
    assert.deepEqual(dedupe([{ tMs: 0 }, { tMs: 2000 }], [red, blue].map(signatureOf)).length, 2)
    assert.deepEqual(
      keptIndices(
        [
          { tMs: 0, look: signatureOf(flat) },
          { tMs: 20, look: signatureOf(stepped) },
          { tMs: 1000, look: signatureOf(stepped) },
        ],
        40,
      ),
      [0, 2],
    )
  })
})

describe('a sheet of tiles', () => {
  it('tiles sixteen frames into one image and stamps each with its time', () => {
    const args = sheetArgs({
      tilesDir: '/idx/tiles',
      start: 17,
      file: '/idx/sheets/01.jpg',
      labels: [
        { x: 4, y: 4, text: '0:00' },
        { x: 324, y: 4, text: '0:12' },
      ],
      fontSize: 20,
    })
    assert.deepEqual(args.slice(0, 5), ['-start_number', '17', '-i', '/idx/tiles/%03d.jpg', '-vf'])
    const [tiles, ...stamps] = (args[5] ?? '').split(',')
    assert.equal(tiles, 'tile=4x4:color=black')
    assert.equal(stamps.length, 2)
    assert.match(
      stamps[0] ?? '',
      /^drawtext=fontfile='.*DejaVuSans-Bold\.ttf':text='0\\:00':x=4:y=4:fontsize=20/,
    )
    assert.match(stamps[1] ?? '', /text='0\\:12':x=324:y=4:fontsize=20/)
    assert.deepEqual(args.slice(6), [
      '-frames:v',
      '1',
      '-q:v',
      '3',
      '-update',
      '1',
      '/idx/sheets/01.jpg',
    ])
  })
})

describe('the tone of a video', () => {
  const STDERR = `
[silencedetect @ 0x1] silence_start: 1.2
[silencedetect @ 0x1] silence_end: 2.6 | silence_duration: 1.4
[silencedetect @ 0x1] silence_start: 178.03
[silencedetect @ 0x1] silence_end: 179.45 | silence_duration: 1.42

[Parsed_ebur128_0 @ 0x2] Summary:

  Integrated loudness:
    I:         -16.2 LUFS
    Threshold: -27.5 LUFS
`
  /** Momentary loudness every 100 ms: quiet for 10 s, loud for 8 s, quiet again. */
  const LOUD = [
    ...Array.from({ length: 100 }, () => -30),
    ...Array.from({ length: 80 }, () => -12),
    ...Array.from({ length: 100 }, () => -30),
  ]
    .map((value) => `[FRAME]\nlavfi.r128.M=${value}\n`)
    .join('')

  it('finds the pauses and the loud stretches, and the overall loudness', () => {
    assert.deepEqual(prosodyOf(STDERR, LOUD), {
      pauses: [
        { startMs: 1200, endMs: 2600 },
        { startMs: 178_030, endMs: 179_450 },
      ],
      loud: [{ startMs: 10_000, endMs: 18_000 }],
      integrated: -16.2,
    })
    assert.deepEqual(prosodyOf('', ''), { pauses: [], loud: [], integrated: null })
  })

  it('says it in one line of beats', () => {
    assert.equal(
      prosodyLine({
        pauses: [
          { startMs: 1200, endMs: 2600 },
          { startMs: 178_030, endMs: 179_450 },
        ],
        loud: [{ startMs: 53_000, endMs: 62_000 }],
        integrated: -16.2,
      }),
      'Tone: loud 0:53–1:02; pauses at 0:01 (1.4 s), 2:58 (1.4 s); −16.2 LUFS overall.',
    )
  })
})

describe('the video index', () => {
  /** @type {string[]} */
  const dirs = []
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  /**
   * A clip with three shots — red, blue, green — and a silent track, as a
   * stand-in for the video yt-dlp would download.
   */
  const clip = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'index-clip-'))
    dirs.push(dir)
    const file = join(dir, 'clip.mp4')
    const run = await runFfmpeg([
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
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=16000:cl=mono',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]atrim=0:6.5[a]',
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '25',
      '-c:a',
      'aac',
      '-shortest',
      file,
    ])
    assert.equal(run.code, 0, run.stderr)
    return { dir, file }
  }

  it('indexes a video once: its shots as labelled tiles in sheets, kept beside it', async () => {
    const { dir, file } = await clip()
    const root = join(dir, 'videos')
    /** @type {string[]} */
    const progress = []
    /** @type {string[]} */
    const downloads = []
    const index = createVideoIndex({
      root,
      download: async (url, into) => {
        downloads.push(url)
        await copyFile(file, join(into, 'source.mp4'))
        return { file: join(into, 'source.mp4') }
      },
    })
    const watched = {
      key: 'abc12345678',
      url: 'https://www.youtube.com/watch?v=abc12345678',
      title: 'Three colours',
    }
    const built = await index.ensure(watched, {
      onProgress: (step, done, total) => progress.push(`${step} ${done}/${total}`),
    })
    assert.deepEqual(downloads, ['https://www.youtube.com/watch?v=abc12345678'])
    assert.equal(built.key, 'abc12345678')
    assert.deepEqual(
      built.shots.map((shot) => [Math.round(shot.startMs), Math.round(shot.endMs)]),
      [
        [0, 2000],
        [2000, 3000],
        [3000, 6500],
      ],
    )
    // the moments are met by the frames nearest them: a 25 fps clip frames 500 ms at 480
    assert.deepEqual(
      built.tiles.map((tile) => tile.tMs),
      [480, 2480, 3480],
    )
    assert.equal(built.sheets.length, 1)
    const sheet = await stat(join(root, 'abc12345678', 'sheets', '01.jpg'))
    assert.ok(sheet.size > 5000)
    const kept = JSON.parse(await readFile(join(root, 'abc12345678', 'index.json'), 'utf8'))
    assert.equal(kept.title, 'Three colours')
    assert.deepEqual(kept.source, built.source)
    assert.deepEqual(Object.keys(built.source).sort(), [
      'durationMs',
      'file',
      'fps',
      'height',
      'width',
    ])
    assert.equal(built.source.width, 320)
    assert.equal(built.source.height, 180)
    assert.equal(built.source.fps, 25)
    assert.deepEqual(
      built.prosody.pauses.map((pause) => Math.round(pause.endMs)),
      [6500],
    )
    assert.ok(progress.some((line) => /^download/.test(line)))
    assert.ok(progress.at(-1)?.startsWith('done'))

    const second = await index.ensure(watched, {})
    assert.deepEqual(second, built)
    assert.deepEqual(await readdir(join(root, 'abc12345678')), [
      'index.json',
      'sheets',
      'source.mp4',
      'tiles',
    ])
    assert.equal((await index.status('abc12345678')).state, 'ready')
    assert.equal((await index.status('zzz99999999')).state, 'none')
  })

  it('indexes an uploaded file where it lies, without downloading anything', async () => {
    const { file } = await clip()
    const dir = await mkdtemp(join(tmpdir(), 'index-upload-'))
    dirs.push(dir)
    /** @type {string[]} */
    const downloads = []
    const index = createVideoIndex({
      root: join(dir, 'videos'),
      download: async (url) => {
        downloads.push(url)
        throw new Error('should not download')
      },
    })
    const built = await index.ensure(
      { key: 'fedcba98765432', url: 'upload:fedcba98765432', title: 'clip.mp4' },
      { source: file },
    )
    assert.deepEqual(downloads, [])
    assert.equal(built.source.file, file)
    assert.equal(built.tiles.length, 3)
    assert.equal(built.key, 'fedcba98765432')
    assert.equal(built.url, 'upload:fedcba98765432')
    assert.equal((await index.status('fedcba98765432')).state, 'ready')
    assert.deepEqual(await readdir(join(dir, 'videos', 'fedcba98765432')), [
      'index.json',
      'sheets',
      'tiles',
    ])
  })

  it('says why it could not index a video, and tries again when asked next', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'index-fail-'))
    dirs.push(dir)
    /** @type {number[]} */
    const tried = []
    const index = createVideoIndex({
      root: join(dir, 'videos'),
      download: async () => {
        tried.push(1)
        throw new Error(tried.length === 1 ? 'HTTP Error 403: Forbidden' : 'still down')
      },
    })
    const watched = { key: 'abc12345678', url: 'https://x.test/v', title: 'X' }
    await assert.rejects(
      index.ensure(watched, {}),
      (/** @type {unknown} */ error) =>
        error instanceof Error && /HTTP Error 403: Forbidden/.test(error.message),
    )
    assert.equal(tried.length, 1)
    const failed = await index.status('abc12345678')
    assert.equal(failed.state, 'failed')
    assert.equal(failed.error, 'HTTP Error 403: Forbidden')
    await assert.rejects(index.ensure(watched, {}), /still down/)
    assert.equal(tried.length, 2)
  })
})
