import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createFileStore } from '../src/files.mjs'

/**
 * A body arriving in chunks, the way a request streams.
 *
 * @param {...(string | Buffer)} chunks
 */
async function* streamOf(...chunks) {
  for (const chunk of chunks) yield Buffer.from(chunk)
}

/** An mp4's opening bytes, then `megabytes` of whatever follows. */
const mp4 = (/** @type {number} */ megabytes) =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]),
    Buffer.alloc(megabytes * 1024 * 1024, 1),
  ])

/** What the adapter answers for a video it has indexed and heard. */
const HEARD = {
  key: '0123456789abcdef',
  url: 'upload:0123456789abcdef',
  title: 'clip.mp4',
  durationSeconds: 45.678,
  transcripts: {
    en: {
      kind: 'auto',
      name: 'English (heard)',
      cues: [
        { startMs: 240, endMs: 2080, text: 'And so my American' },
        { startMs: 7000, endMs: 7400, text: 'friends' },
      ],
    },
  },
  upload: { id: '0123456789abcdef', path: '/x', heard: 'ok', shots: 12, sheets: 1 },
}

describe('the video store', () => {
  /** @type {string[]} */
  const roots = []
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })
  /** @param {{ pdftotext?: any, video?: any, videoWaitMs?: number }} [tools] */
  const store = (tools = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'pichat-videos-spec-'))
    roots.push(root)
    return createFileStore(root, tools)
  }
  /**
   * A store over a video adapter that remembers what it was asked.
   *
   * @param {{ watch: (file: any, options?: any) => Promise<any>, keyOf: (file: any) => string }} video
   */
  const withVideo = (video) => store({ video, videoWaitMs: 50 })
  const saved = (
    /** @type {Awaited<ReturnType<ReturnType<typeof createFileStore>['save']>>} */ result,
  ) => {
    assert.ok(!('error' in result), 'error' in result ? result.error : '')
    return result.file
  }

  it('streams a video of up to 200 MB in, as a document of kind video', async () => {
    const files = store()
    const body = mp4(30)
    const file = saved(
      await files.save(
        streamOf(body.subarray(0, 1024 * 1024), body.subarray(1024 * 1024)),
        'clip.mp4',
      ),
    )
    assert.equal(file.kind, 'video')
    assert.equal(file.bytes, body.length)
    assert.equal(file.id, createHash('sha256').update(body).digest('hex'))
  })

  it('still stops anything that is not a video at 20 MB', async () => {
    const files = store()
    const result = await files.save(streamOf(Buffer.alloc(21 * 1024 * 1024, 0x78)), 'big.log')
    assert.equal('error' in result && result.status, 413)
    assert.match('error' in result ? result.error : '', /limit 20 MB/)
  })

  it('indexes and hears a video once it is stored, and tells the model what it has', async () => {
    /** @type {string[]} */
    const asked = []
    const files = withVideo({
      keyOf: () => '0123456789abcdef',
      watch: async (file, options) => {
        asked.push(`${file.name}:${options === undefined}`)
        return HEARD
      },
    })
    const file = saved(await files.save(streamOf(mp4(1)), 'clip.mp4'))
    await files.prepare(file)
    await files.prepare(file)
    assert.deepEqual(asked, ['clip.mp4:true'])
    const block = await files.blockFor(file)
    assert.match(
      block,
      /^<document name="clip\.mp4" kind="video" size="1\.0 MB" lines="1" path="[^"]+" key="0123456789abcdef" duration="0:45" shots="12" sheets="1" heard="ok" chars="\d+" note="[^"]*">/,
    )
    assert.match(block, /\n\[0:00\] And so my American friends\n<\/document>$/)
  })

  it('tells the model when the video is still being indexed, and how to come back to it', async () => {
    const files = withVideo({
      keyOf: () => '0123456789abcdef',
      watch: () => new Promise(() => undefined),
    })
    const file = saved(await files.save(streamOf(mp4(1)), 'clip.mp4'))
    const block = await files.blockFor(file)
    assert.match(block, /kind="video"[^>]*key="0123456789abcdef"/)
    assert.match(
      block,
      /note="Still being indexed: its transcript and shots are not ready yet; ask again in a moment, or watch_video with url &quot;0123456789abcdef&quot;\."/,
    )
  })

  it('says when the video could not be heard, and still shows it', async () => {
    const files = withVideo({
      keyOf: () => '0123456789abcdef',
      watch: async () => ({
        ...HEARD,
        transcripts: { en: { kind: 'auto', name: 'English (heard)', cues: [] } },
        upload: { ...HEARD.upload, heard: 'the transcriber failed: no model' },
      }),
    })
    const file = saved(await files.save(streamOf(mp4(1)), 'clip.mp4'))
    await files.prepare(file)
    const block = await files.blockFor(file)
    assert.match(block, /heard="the transcriber failed: no model"/)
    assert.match(block, /note="Nothing was heard in it[^"]*video_frame/)
  })
})
