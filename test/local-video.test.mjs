import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalVideo } from '../src/local-video.mjs'

const FILE = {
  id: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  name: 'clip.mp4',
  kind: 'video',
  bytes: 12_345_678,
  path: '/files/abcdef0123456789…/clip.mp4',
}

describe('an uploaded video as a watched video', () => {
  /** @type {string[]} */
  const dirs = []
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  /**
   * The adapter over fakes that remember what they were asked.
   *
   * @param {{ cues?: Array<{ startMs: number, endMs: number, text: string }>, hears?: string }} [script]
   */
  const wired = async (script = {}) => {
    const root = await mkdtemp(join(tmpdir(), 'local-'))
    dirs.push(root)
    /** @type {string[]} */
    const asked = []
    const local = createLocalVideo({
      root,
      index: {
        ensure: async (/** @type {any} */ watched, /** @type {any} */ options) => {
          asked.push(`index:${watched.key}:${watched.url}:${options?.source ?? ''}`)
          return {
            key: watched.key,
            url: watched.url,
            title: watched.title,
            source: { file: FILE.path, width: 1920, height: 1080, fps: 30, durationMs: 45_678 },
            shots: new Array(12).fill({ startMs: 0, endMs: 1000 }),
            tiles: [],
            sheets: [
              { index: 0, tiles: [], file: join(root, 'sheet.jpg'), fromMs: 0, toMs: 40_000 },
            ],
            prosody: { pauses: [], loud: [], integrated: -18 },
            builtAt: 1,
            elapsedMs: 1,
          }
        },
      },
      asr: {
        cues: async (/** @type {string} */ file) => {
          asked.push(`hear:${file}`)
          if (script.hears !== undefined) throw new Error(script.hears)
          return (
            script.cues ?? [
              { startMs: 240, endMs: 2080, text: 'And so my American' },
              { startMs: 7000, endMs: 7400, text: 'friends' },
            ]
          )
        },
      },
      now: () => 1_000_000,
    })
    return { root, local, asked }
  }

  it('indexes the file where it lies, hears it, and keeps it as a watched video under its key', async () => {
    const { root, local, asked } = await wired()
    const watched = await local.watch(FILE)
    assert.deepEqual(asked, [
      `index:abcdef0123456789:upload:${FILE.id}:${FILE.path}`,
      `hear:${FILE.path}`,
    ])
    assert.equal(watched.key, 'abcdef0123456789')
    assert.equal(watched.url, `upload:${FILE.id}`)
    assert.equal(watched.title, 'clip.mp4')
    assert.equal(watched.durationSeconds, 45.678)
    assert.deepEqual(watched.tracks, [{ code: 'en', kind: 'auto', name: 'English (heard)' }])
    assert.equal(watched.transcripts.en?.cues.length, 2)
    assert.deepEqual(watched.upload, {
      id: FILE.id,
      path: FILE.path,
      heard: 'ok',
      shots: 12,
      sheets: 1,
    })
    const kept = JSON.parse(await readFile(join(root, 'abcdef0123456789.json'), 'utf8'))
    assert.deepEqual(kept, watched)
    assert.equal((await local.watch(FILE)).key, 'abcdef0123456789')
    assert.deepEqual(asked.slice(2), [])
  })

  it('keeps a video it could not hear, saying so, and does not pretend a transcript', async () => {
    const { local } = await wired({ hears: 'the transcriber failed: no model' })
    const watched = await local.watch(FILE)
    assert.deepEqual(watched.transcripts.en?.cues, [])
    assert.equal(watched.upload?.heard, 'the transcriber failed: no model')
  })

  it('hears a video again whose hearing failed before, but not one that was heard', async () => {
    const { local, asked } = await wired({ hears: 'the transcriber failed: no model' })
    await local.watch(FILE)
    const second = await local.watch(FILE)
    assert.equal(asked.filter((line) => line.startsWith('hear:')).length, 2)
    assert.equal(second.upload?.heard, 'the transcriber failed: no model')
  })

  it('names the key a file goes by', () => {
    assert.equal(
      createLocalVideo({
        root: '/x',
        index: /** @type {any} */ ({}),
        asr: /** @type {any} */ ({}),
        now: () => 0,
      }).keyOf(FILE),
      'abcdef0123456789',
    )
  })
})
