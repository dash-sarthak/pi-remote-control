import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cuesOf, createAsr, timedWords } from '../src/asr.mjs'

/** parakeet-cli's `-ps` stderr: one line per token, `t0`/`t1` in 10 ms frames, `word_start` marking word starts. */
const PS = [
  '  [ 0] id= 1976 frame=  3 dur_idx= 4 dur_val= 4 p=0.9995 t0=  24 t1=  56 word_start=true "▁And"',
  '  [ 1] id=  547 frame=  7 dur_idx= 4 dur_val= 4 p=0.9999 t0=  56 t1=  88 word_start=true "▁so"',
  '  [ 2] id=  912 frame=  9 dur_idx= 2 dur_val= 2 p=0.9990 t0=  88 t1= 104 word_start=true "▁my"',
  '  [ 3] id= 1103 frame= 13 dur_idx= 3 dur_val= 3 p=0.9996 t0= 104 t1= 128 word_start=true "▁Amer"',
  '  [ 4] id= 3213 frame= 22 dur_idx= 4 dur_val= 4 p=0.9999 t0= 176 t1= 208 "ican"',
  '  [ 5] id=  222 frame= 30 dur_idx= 4 dur_val= 4 p=0.9999 t0= 700 t1= 740 word_start=true "▁friends"',
].join('\n')

describe('the words a video says', () => {
  it('reads each word with its start and end off the transcriber’s timing lines', () => {
    assert.deepEqual(timedWords(PS), [
      { word: 'And', startMs: 240, endMs: 560 },
      { word: 'so', startMs: 560, endMs: 880 },
      { word: 'my', startMs: 880, endMs: 1040 },
      { word: 'American', startMs: 1040, endMs: 2080 },
      { word: 'friends', startMs: 7000, endMs: 7400 },
    ])
    assert.deepEqual(timedWords('parakeet_decode: starting decode with n_frames=138'), [])
  })

  it('groups the words into cues at pauses and at length', () => {
    const cues = cuesOf(timedWords(PS))
    assert.deepEqual(cues, [
      { startMs: 240, endMs: 2080, text: 'And so my American' },
      { startMs: 7000, endMs: 7400, text: 'friends' },
    ])
    const long = cuesOf(
      Array.from({ length: 30 }, (_, i) => ({
        word: `word${i}`,
        startMs: i * 300,
        endMs: i * 300 + 280,
      })),
    )
    assert.ok(long.length > 1)
    assert.equal(long[0]?.startMs, 0)
    assert.equal(long.at(-1)?.endMs, 29 * 300 + 280)
    for (const cue of long) assert.ok(cue.text.length <= 80 + 'word29'.length, cue.text)
    assert.deepEqual(cuesOf([]), [])
  })
})

describe('hearing an uploaded video', () => {
  /** @type {string[]} */
  const dirs = []
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  it('reads the video’s sound out as a wav, has the speech model hear it, and answers its cues', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asr-'))
    dirs.push(dir)
    /** @type {string[][]} */
    const ffmpeg = []
    /** @type {Array<{ label: string, command: string, args: string[] }>} */
    const runs = []
    const asr = createAsr({
      paths: {
        cli: '/w/build/bin/parakeet-cli',
        model: '/w/models/parakeet.bin',
        dir: '/w',
        serve: '/w/build/bin/parakeet-serve',
      },
      dir,
      run: async (args) => {
        ffmpeg.push(args)
        return { code: 0, stdout: Buffer.alloc(0), stderr: '' }
      },
      runner: async (step) => {
        runs.push(step)
        return { code: 0, output: '', stdout: 'And so my American friends\n', stderr: PS }
      },
    })
    const cues = await asr.cues('/files/abc/clip.mp4')
    assert.equal(ffmpeg.length, 1)
    assert.deepEqual(ffmpeg[0]?.slice(0, 8), [
      '-i',
      '/files/abc/clip.mp4',
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
    ])
    assert.equal(runs.length, 1)
    assert.equal(runs[0]?.command, '/w/build/bin/parakeet-cli')
    assert.equal(runs[0]?.args[0], '-m')
    assert.equal(runs[0]?.args[1], '/w/models/parakeet.bin')
    assert.ok(runs[0]?.args.includes('-ps'))
    assert.deepEqual(cues, [
      { startMs: 240, endMs: 2080, text: 'And so my American' },
      { startMs: 7000, endMs: 7400, text: 'friends' },
    ])
    assert.deepEqual(await readdir(dir), [])
  })

  it('says what the transcriber said when it fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asr-'))
    dirs.push(dir)
    const asr = createAsr({
      paths: {
        cli: '/w/build/bin/parakeet-cli',
        model: '/w/models/parakeet.bin',
        dir: '/w',
        serve: '',
      },
      dir,
      run: async () => ({ code: 0, stdout: Buffer.alloc(0), stderr: '' }),
      runner: async () => ({ code: 1, output: '', stdout: '', stderr: 'failed to load model' }),
    })
    await assert.rejects(asr.cues('/files/abc/clip.mp4'), /failed to load model/)
    const silent = createAsr({
      paths: {
        cli: '/w/build/bin/parakeet-cli',
        model: '/w/models/parakeet.bin',
        dir: '/w',
        serve: '',
      },
      dir,
      run: async () => ({
        code: 1,
        stdout: Buffer.alloc(0),
        stderr: 'Output file does not contain any stream',
      }),
      runner: async () => ({ code: 0, output: '', stdout: '', stderr: '' }),
    })
    assert.deepEqual(await silent.cues('/files/abc/clip.mp4'), [])
  })
})
