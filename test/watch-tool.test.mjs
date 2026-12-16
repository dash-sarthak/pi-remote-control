import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { storyboardsOf } from '../src/storyboards.mjs'
import { VideoError } from '../src/youtube.mjs'
import { createWatchTool, videoPrewarmExtension } from '../src/watch-tool.mjs'

/**
 * A minimal stand-in for the TypeBox module, producing the plain schema
 * objects pi validates tool parameters against.
 */
const type = {
  /**
   * @param {Record<string, { optional?: boolean }>} properties
   */
  Object: (properties) => ({
    type: 'object',
    properties,
    required: Object.entries(properties)
      .filter(([, schema]) => schema.optional !== true)
      .map(([key]) => key),
  }),
  /**
   * @param {Record<string, unknown>} [opts]
   */
  String: (opts) => ({ type: 'string', ...opts }),
  /**
   * @param {{ optional?: boolean }} schema
   */
  Optional: (schema) => ({ ...schema, optional: true }),
}

/** @typedef {import('../src/captions.mjs').Cue} Cue */
/** @typedef {import('../src/captions.mjs').Track} Track */
/**
 * A source of videos, the fast YouTube path and yt-dlp alike, answering
 * from its script and recording what it was asked.
 * @typedef {{
 *   lookups: string[],
 *   captioned: Track[],
 *   sheeted: import('../src/storyboards.mjs').Storyboard[],
 *   video: (id: string) => { id: string, url: string, title: string, channel: string, durationSeconds: number | null, views: number | null, likes: number | null, publishedAt: string | null, description: string, live: boolean, tracks: Track[], storyboards: import('../src/storyboards.mjs').Storyboard[] },
 *   source: {
 *     lookup(urlOrId: string, signal?: AbortSignal): Promise<any>,
 *     captions(track: Track, signal?: AbortSignal): Promise<Cue[]>,
 *     sheets(level: import('../src/storyboards.mjs').Storyboard, signal?: AbortSignal): Promise<Buffer[]>,
 *   },
 * }} FakeSource
 */

/** Five minutes of speech: a sentence every five seconds. */
const CUES = /** @type {Cue[]} */ (
  Array.from({ length: 60 }, (_, i) => ({
    startMs: i * 5000,
    endMs: i * 5000 + 4500,
    text: `Sentence number ${i} about the topic at hand.`,
  }))
)

/** @param {string} code @param {'manual' | 'auto'} kind @param {string} name @param {boolean} [isDefault] */
const track = (code, kind, name, isDefault = false) => ({
  code,
  kind,
  name,
  url: `https://example.test/timedtext?lang=${code}`,
  ext: 'json3',
  ...(isDefault ? { default: true } : {}),
})

const ENGLISH = [track('en', 'manual', 'English', true), track('es', 'manual', 'Spanish')]
const HINDI = [
  track('hi', 'auto', 'Hindi (auto-generated)', true),
  track('mr', 'auto', 'Marathi (auto-generated)'),
]
const MANY = [
  track('en', 'manual', 'English', true),
  track('hi', 'auto', 'Hindi (auto-generated)'),
  track('mr', 'auto', 'Marathi (auto-generated)'),
]

const DESCRIPTION =
  'A video about things.\n\n0:00 Intro\n0:30 Middle\n1:00 End\n\nhttps://example.test/more'

/** A storyboard spec as YouTube's player answer carries it: two levels for a 2-minute video. */
const SPEC =
  'https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L$L/$N.jpg?sqp=abc|80#45#24#10#10#0#default#rs$A0|160#90#24#4#4#5000#M$M#rs$A1'

/** A JPEG as far as the tests care. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9])

/**
 * A source that answers from its script and records what it was asked.
 *
 * @param {{
 *   tracks?: Track[], cues?: Cue[], fail?: () => Error | null,
 *   playlist?: { entries: Array<{ title: string, url: string }> },
 *   spec?: string, sheetsFail?: () => Error | null,
 * }} [script]
 * @returns {FakeSource}
 */
const fakeSource = (script = {}) => {
  /** @type {FakeSource} */
  const source = /** @type {any} */ ({
    lookups: [],
    captioned: [],
    sheeted: [],
    video: (/** @type {string} */ argument) => {
      const id = argument.replace(/^https:\/\/www\.youtube\.com\/watch\?v=/, '')
      return {
        id,
        url: `https://www.youtube.com/watch?v=${id}`,
        title: `The video ${id}`,
        channel: 'Some Channel',
        durationSeconds: 300,
        views: 25_673_264,
        likes: 574_042,
        publishedAt: '2017-10-05',
        description: DESCRIPTION,
        live: false,
        tracks: script.tracks ?? ENGLISH,
        storyboards: script.spec === undefined ? [] : storyboardsOf(script.spec, 300),
      }
    },
  })
  source.source = {
    /** @param {string} urlOrId @param {AbortSignal} [_signal] */
    lookup: async (urlOrId, _signal) => {
      source.lookups.push(urlOrId)
      const failure = script.fail?.()
      if (failure) throw failure
      if (script.playlist) return { playlist: script.playlist }
      return source.video(urlOrId)
    },
    /** @param {Track} asked @param {AbortSignal} [_signal] */
    captions: async (asked, _signal) => {
      source.captioned.push(asked)
      return script.cues ?? CUES
    },
    /**
     * @param {import('../src/storyboards.mjs').Storyboard} level
     * @param {AbortSignal} [_signal]
     */
    sheets: async (level, _signal) => {
      source.sheeted.push(level)
      const failure = script.sheetsFail?.()
      if (failure) throw failure
      return level.sheets.map((_, sheet) => Buffer.concat([JPEG, Buffer.from([sheet])]))
    },
  }
  return source
}

/** A stamping ffmpeg that remembers the labels it was asked to draw, and leaves the bytes alone. */
const fakeStamp = () => {
  /** @type {Array<Array<{ x: number, y: number, text: string }>>} */
  const stamped = []
  /** @type {import('../src/ffmpeg.mjs').Stamper} */
  const stamp = async (jpeg, labels, style) => {
    void style
    stamped.push(labels)
    return jpeg
  }
  return { stamp, stamped }
}

/** Let the started loads run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 25))

/** @param {{ content?: Array<{ type?: unknown, text?: unknown }>, isError?: boolean }} result */
const textOf = (result) =>
  result.content
    ?.filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('') ?? ''

describe('the watch_video tool', () => {
  /** @type {string[]} */
  const dirs = []
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  /**
   * Wire the tool over two fake sources.
   *
   * @param {FakeSource} youtube
   * @param {FakeSource} ytdlp
   * @param {Partial<Parameters<typeof createWatchTool>[0]> & { now?: () => number }} [options]
   */
  const wired = async (youtube, ytdlp, options = {}) => {
    const root = await mkdtemp(join(tmpdir(), 'watch-'))
    dirs.push(root)
    const clock = { now: options.now ?? (() => 1_000_000) }
    const stamp = fakeStamp()
    const tool = createWatchTool({
      type,
      youtube: youtube.source,
      ytdlp: ytdlp.source,
      root,
      now: clock.now,
      sheets: stamp.stamp,
      sponsorblock: { segments: async () => [] },
      ...options,
    })
    return { tool, root, clock, stamp }
  }

  /**
   * @param {ReturnType<typeof createWatchTool>} tool
   * @param {Record<string, unknown>} params
   * @param {{ model?: { input: string[] } }} [ctx] what pi hands the tool about the session
   */
  const watch = (tool, params, ctx = {}) =>
    tool.execute('call-1', params, undefined, undefined, /** @type {any} */ (ctx))
  /** A model that sees images, as pi describes it to a tool. */
  const SEEING = { model: { input: ['text', 'image'] } }
  /** A text-only model. */
  const BLIND = { model: { input: ['text'] } }
  /** @param {Awaited<ReturnType<typeof watch>>} result */
  const imagesOf = (result) =>
    /** @type {any[]} */ (result.content).filter((part) => part.type === 'image')

  it('exposes a watch_video tool the model can call', async () => {
    const { tool } = await wired(fakeSource(), fakeSource())
    assert.equal(tool.name, 'watch_video')
    assert.equal(tool.label, 'Watch Video')
    assert.ok(tool.description.length > 40)
    assert.match(tool.promptSnippet, /watch_video/)
    assert.ok(tool.promptGuidelines.some((line) => /watch_video/.test(line) && /link/.test(line)))
    const parameters = /** @type {any} */ (tool.parameters)
    assert.deepEqual(tool.parameters, {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: parameters.properties.url.description },
        lang: {
          type: 'string',
          description: parameters.properties.lang.description,
          optional: true,
        },
        range: {
          type: 'string',
          description: parameters.properties.range.description,
          optional: true,
        },
      },
    })
  })

  it('returns the transcript with clock times, the video’s details and its chapters', async () => {
    const { tool, root } = await wired(fakeSource(), fakeSource())
    const result = await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' })
    const text = textOf(result)
    assert.equal(result.isError, undefined)
    assert.match(text, /^The video aircAruvnKk — Some Channel\n/)
    assert.match(
      text,
      /https:\/\/www\.youtube\.com\/watch\?v=aircAruvnKk · 5:00 · published 2017-10-05 · 25\.7M views · 574K likes\n/,
    )
    assert.match(text, /Captions: English\.\nOther languages: es — call again with lang: "es"\./)
    assert.match(text, new RegExp(`Transcript file: ${root}/aircAruvnKk\\.en\\.txt \\(8 lines\\)`))
    assert.match(text, /Chapters:\n- 0:00 Intro\n- 0:30 Middle\n- 1:00 End\n/)
    assert.match(text, /Description:\nA video about things\.\n\n0:00 Intro\n/)
    assert.match(
      text,
      /\nTranscript:\n\[0:00\] Sentence number 0 about the topic at hand\. Sentence number 1/,
    )
    assert.match(text, /\[4:40\] Sentence number 56 /)
    assert.equal(result.details?.title, 'The video aircAruvnKk')
    assert.equal(result.details?.url, 'https://www.youtube.com/watch?v=aircAruvnKk')
    assert.equal(result.details?.lang, 'en')
    assert.equal(result.details?.path, `${root}/aircAruvnKk.en.txt`)
    assert.equal(result.details?.fromMs, 0)
    assert.equal(result.details?.toMs, 300_000)
    assert.ok(typeof result.details?.chars === 'number' && result.details.chars > 2500)
  })

  it('saves the transcript to a file the model can read again', async () => {
    const { tool, root } = await wired(fakeSource(), fakeSource())
    await watch(tool, { url: 'https://youtu.be/aircAruvnKk' })
    const saved = await readFile(join(root, 'aircAruvnKk.en.txt'), 'utf8')
    assert.match(saved, /^The video aircAruvnKk — Some Channel\n/)
    assert.match(saved, /\nCaptions: English\n\n\[0:00\] Sentence number 0/)
    assert.equal(saved.trim().split('\n').length, 3 + 1 + 8)
    assert.ok((await stat(join(root, 'aircAruvnKk.json'))).isFile())
    assert.deepEqual((await readdir(root)).sort(), ['aircAruvnKk.en.txt', 'aircAruvnKk.json'])
  })

  it('serves the second watch of a video from the cache without the network', async () => {
    const youtube = fakeSource()
    const { tool } = await wired(youtube, fakeSource())
    await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' })
    await watch(tool, { url: 'https://youtu.be/aircAruvnKk?t=30' })
    assert.deepEqual(youtube.lookups, ['aircAruvnKk'])
    assert.equal(youtube.captioned.length, 1)
  })

  it('asks the network again once the cache has gone stale', async () => {
    const youtube = fakeSource()
    let now = 1_000_000
    const { tool } = await wired(youtube, fakeSource(), { now: () => now })
    await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' })
    now += 25 * 60 * 60_000
    await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' })
    assert.deepEqual(youtube.lookups, ['aircAruvnKk', 'aircAruvnKk'])
  })

  it('reads another language of a cached video, keeping the first', async () => {
    const youtube = fakeSource({ tracks: MANY })
    const { tool, root } = await wired(youtube, fakeSource())
    await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' })
    const hindi = await watch(tool, {
      url: 'https://www.youtube.com/watch?v=aircAruvnKk',
      lang: 'hi',
    })
    assert.equal(youtube.lookups.length, 2)
    assert.deepEqual(
      youtube.captioned.map((asked) => asked.code),
      ['en', 'hi'],
    )
    assert.match(textOf(hindi), /Captions: Hindi \(auto-generated\)\.\nOther languages: en, mr/)
    assert.match(textOf(hindi), /Transcript file: .*aircAruvnKk\.hi\.txt/)
    assert.deepEqual((await readdir(root)).sort(), [
      'aircAruvnKk.en.txt',
      'aircAruvnKk.hi.txt',
      'aircAruvnKk.json',
    ])
    await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk', lang: 'hi' })
    assert.equal(youtube.lookups.length, 2)
  })

  it('answers in the video’s own language when English captions do not exist, naming the others', async () => {
    const youtube = fakeSource({ tracks: HINDI })
    const { tool } = await wired(youtube, fakeSource())
    const text = textOf(await watch(tool, { url: 'https://www.youtube.com/watch?v=sfe8Clx2h5Q' }))
    assert.match(
      text,
      /Captions: Hindi \(auto-generated\)\.\nOther languages: mr — call again with lang: "mr"\./,
    )
    assert.deepEqual(
      youtube.captioned.map((asked) => asked.code),
      ['hi'],
    )
  })

  it('falls back to the best track there is when the asked language is missing, and says so', async () => {
    const youtube = fakeSource({ tracks: MANY })
    const { tool } = await wired(youtube, fakeSource())
    const text = textOf(
      await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk', lang: 'de' }),
    )
    assert.match(text, /No de captions; reading the English ones\. Other languages: hi, mr/)
    assert.deepEqual(
      youtube.captioned.map((asked) => asked.code),
      ['en'],
    )
  })

  it('watches a video the moment its link is posted, before the model asks', async () => {
    const youtube = fakeSource()
    const { tool } = await wired(youtube, fakeSource())
    tool.warm('have a look at https://youtu.be/M7lc1UVf-VE?t=42 when you can')
    await settle()
    assert.deepEqual(youtube.lookups, ['M7lc1UVf-VE'])
    const result = await watch(tool, { url: 'https://youtu.be/M7lc1UVf-VE?t=42' })
    assert.match(textOf(result), /The link opens at 0:42\./)
    assert.equal(youtube.lookups.length, 1)
  })

  it('lets a pre-warm that fails pass without a word', async () => {
    const youtube = fakeSource({
      fail: () => new VideoError('unavailable', 'This video is unavailable'),
    })
    const ytdlp = fakeSource({ fail: () => new Error('ERROR: This video is unavailable') })
    const { tool } = await wired(youtube, ytdlp)
    tool.warm('https://www.youtube.com/watch?v=aaaaaaaaaaa')
    tool.warm('https://www.youtube.com/playlist?list=PLSBfQgm-B9 no video here')
    await settle()
    assert.deepEqual(youtube.lookups, ['aaaaaaaaaaa'])
    assert.deepEqual(ytdlp.lookups, ['https://www.youtube.com/watch?v=aaaaaaaaaaa'])
  })

  it('sends a very long transcript in parts and says which range comes next', async () => {
    const youtube = fakeSource()
    const { tool } = await wired(youtube, fakeSource(), { inlineChars: 1500 })
    const first = textOf(await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' }))
    assert.match(
      first,
      /Transcript 0:00–2:40 of 5:00 — too long for one message, so this is part 1 of 2\. Read on with watch_video and range "2:40-5:00" \(/,
    )
    assert.match(first, /\[2:00\] Sentence number 24 /)
    assert.doesNotMatch(first, /\[2:40\]/)
    const second = await watch(tool, {
      url: 'https://www.youtube.com/watch?v=aircAruvnKk',
      range: '2:40-5:00',
    })
    const rest = textOf(second)
    assert.match(rest, /Transcript 2:40–5:00, as asked for:\n\[2:40\] Sentence number 32 /)
    assert.match(rest, /\[4:40\] Sentence number 56 /)
    assert.deepEqual(second.details.fromMs, 160_000)
    assert.equal(youtube.lookups.length, 1)
  })

  it('sends only the range asked for', async () => {
    const youtube = fakeSource()
    const { tool } = await wired(youtube, fakeSource())
    const text = textOf(
      await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk', range: '1:00-2:00' }),
    )
    assert.match(text, /Transcript 1:00–2:00, as asked for:\n\[1:20\] Sentence number 16 /)
    assert.doesNotMatch(text, /\[0:00\]|\[2:00\]/)
  })

  it('cuts a range that is itself too long, saying where to read on', async () => {
    const { tool } = await wired(fakeSource(), fakeSource(), { inlineChars: 900 })
    const text = textOf(
      await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk', range: '0:00-5:00' }),
    )
    assert.match(
      text,
      /Transcript 0:00–1:20 of the 0:00–5:00 asked for — too long for one message; read on with range "1:20-5:00"\./,
    )
  })

  it('says when nothing is said in the range asked for, and refuses a range that is not one', async () => {
    const { tool } = await wired(fakeSource(), fakeSource())
    const silent = await watch(tool, {
      url: 'https://www.youtube.com/watch?v=aircAruvnKk',
      range: '6:00-7:00',
    })
    assert.equal(silent.isError, true)
    assert.match(
      textOf(silent),
      /Nothing is said between 6:00 and 7:00; the transcript runs 0:00–5:00\./,
    )
    const nonsense = await watch(tool, {
      url: 'https://www.youtube.com/watch?v=aircAruvnKk',
      range: 'soon',
    })
    assert.equal(nonsense.isError, true)
    assert.match(textOf(nonsense), /range must look like "45:00-1:10:00"/)
  })

  it('falls back to yt-dlp when YouTube’s own pages refuse the video', async () => {
    const youtube = fakeSource({
      fail: () => new VideoError('blocked', "Sign in to confirm you're not a bot"),
    })
    const ytdlp = fakeSource()
    const { tool } = await wired(youtube, ytdlp)
    const result = await watch(tool, { url: 'https://www.youtube.com/watch?v=aircAruvnKk' })
    assert.equal(result.isError, undefined)
    assert.match(textOf(result), /The video aircAruvnKk/)
    assert.deepEqual(ytdlp.lookups, ['https://www.youtube.com/watch?v=aircAruvnKk'])
    assert.equal(youtube.lookups.length, 1)
  })

  it('goes straight to yt-dlp for another site’s video', async () => {
    const youtube = fakeSource()
    const ytdlp = fakeSource()
    const { tool } = await wired(youtube, ytdlp)
    await watch(tool, { url: 'https://vimeo.com/148751763' })
    assert.deepEqual(youtube.lookups, [])
    assert.deepEqual(ytdlp.lookups, ['https://vimeo.com/148751763'])
  })

  it('reports a video nobody can serve as an error, with every reason', async () => {
    const youtube = fakeSource({
      fail: () => new VideoError('unavailable', 'This video is unavailable'),
    })
    const ytdlp = fakeSource({
      fail: () => new Error('ERROR: [youtube] aaaaaaaaaaa: This video is unavailable'),
    })
    const { tool, root } = await wired(youtube, ytdlp)
    const result = await watch(tool, { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' })
    assert.equal(result.isError, true)
    assert.match(
      textOf(result),
      /Could not watch https:\/\/www\.youtube\.com\/watch\?v=aaaaaaaaaaa/,
    )
    assert.match(textOf(result), /YouTube: This video is unavailable/)
    assert.match(
      textOf(result),
      /yt-dlp: ERROR: \[youtube\] aaaaaaaaaaa: This video is unavailable/,
    )
    assert.deepEqual(await readdir(root), [])
  })

  it('says plainly when a video has no captions', async () => {
    const youtube = fakeSource({ tracks: [] })
    const ytdlp = fakeSource({ tracks: [] })
    const { tool } = await wired(youtube, ytdlp)
    const result = await watch(tool, { url: 'https://www.youtube.com/watch?v=rFZHOHl-L8A' })
    assert.equal(result.isError, true)
    assert.match(textOf(result), /has no captions/)
    assert.match(textOf(result), /yt-dlp/)
    assert.deepEqual(ytdlp.lookups, [])
  })

  it('lists a playlist’s videos instead of watching one', async () => {
    const playlist = {
      entries: [
        { title: 'YouTube Developers Live', url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE' },
        { title: 'Neural networks', url: 'https://www.youtube.com/watch?v=aircAruvnKk' },
      ],
    }
    const { tool, root } = await wired(fakeSource(), fakeSource({ playlist }))
    const result = await watch(tool, { url: 'https://www.youtube.com/playlist?list=PLSBfQgm-B9' })
    assert.equal(result.isError, undefined)
    assert.equal(
      textOf(result),
      'That is a playlist of 2 videos, not one video. Watch them one at a time:\n' +
        '- YouTube Developers Live — https://www.youtube.com/watch?v=M7lc1UVf-VE\n' +
        '- Neural networks — https://www.youtube.com/watch?v=aircAruvnKk',
    )
    assert.deepEqual(await readdir(root), [])
  })

  it('watches an uploaded video by its key, as the file store keeps it', async () => {
    const { tool, root } = await wired(fakeSource(), fakeSource())
    await writeFile(
      join(root, 'abcdef0123456789.json'),
      JSON.stringify({
        key: 'abcdef0123456789',
        id: 'upload:abcdef0123456789',
        url: 'upload:abcdef0123456789',
        title: 'clip.mp4',
        channel: '',
        durationSeconds: 60,
        views: null,
        likes: null,
        publishedAt: null,
        description: '',
        live: false,
        fetchedAt: 1_000_000,
        source: 'yt-dlp',
        tracks: [{ code: 'en', kind: 'auto', name: 'English (heard)' }],
        transcripts: {
          en: { kind: 'auto', name: 'English (heard)', cues: CUES.slice(0, 12) },
        },
        storyboards: [],
        segments: [],
        upload: {
          id: 'abcdef0123456789',
          path: '/files/clip.mp4',
          heard: 'ok',
          shots: 3,
          sheets: 1,
        },
      }),
    )
    const result = await watch(tool, { url: 'abcdef0123456789' }, BLIND)
    assert.equal(result.isError, undefined)
    const text = textOf(result)
    assert.match(
      text,
      /^clip\.mp4 — \nupload:abcdef0123456789 · 1:00\nCaptions: English \(heard\)\.\n/,
    )
    assert.match(text, /\[0:00\] Sentence number 0/)
    assert.equal(result.details?.title, 'clip.mp4')
  })

  it('refuses what is not a video link without asking anyone', async () => {
    const youtube = fakeSource()
    const ytdlp = fakeSource()
    const { tool } = await wired(youtube, ytdlp)
    const result = await watch(tool, { url: 'hello there' })
    assert.equal(result.isError, true)
    assert.match(textOf(result), /is not a video link/)
    const blank = await watch(tool, { url: '  ' })
    assert.equal(blank.isError, true)
    assert.equal(youtube.lookups.length + ytdlp.lookups.length, 0)
  })

  describe('a video’s storyboard', () => {
    const URL = 'https://www.youtube.com/watch?v=aircAruvnKk'

    it('keeps the storyboard levels of a video with its transcript', async () => {
      const { tool, root } = await wired(fakeSource({ spec: SPEC }), fakeSource())
      await watch(tool, { url: URL })
      const kept = JSON.parse(await readFile(join(root, 'aircAruvnKk.json'), 'utf8'))
      assert.deepEqual(
        kept.storyboards.map((/** @type {any} */ level) => [
          level.level,
          level.width,
          level.sheets.length,
        ]),
        [
          [0, 80, 1],
          [1, 160, 2],
        ],
      )
      assert.deepEqual(kept.segments, [])
    })

    it('shows the finest level’s sheets to a model that sees images, every tile stamped with its time', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool, stamp } = await wired(youtube, fakeSource())
      const result = await watch(tool, { url: URL }, SEEING)
      assert.equal(result.isError, undefined)
      const images = imagesOf(result)
      assert.equal(images.length, 2)
      assert.deepEqual(
        images.map((image) => image.mimeType),
        ['image/jpeg', 'image/jpeg'],
      )
      assert.equal(Buffer.from(images[0].data, 'base64').subarray(-1)[0], 0)
      assert.equal(Buffer.from(images[1].data, 'base64').subarray(-1)[0], 1)
      assert.deepEqual(stamp.stamped.map((labels) => labels[0]?.text).sort(), ['0:00', '3:20'])
      const first = stamp.stamped.find((labels) => labels[0]?.text === '0:00') ?? []
      assert.deepEqual(first.slice(0, 3), [
        { x: 4, y: 4, text: '0:00' },
        { x: 164, y: 4, text: '0:12' },
        { x: 324, y: 4, text: '0:25' },
      ])
      assert.equal(first.length, 16)
      assert.equal(Math.min(...stamp.stamped.map((labels) => labels.length)), 8)
      assert.deepEqual(
        youtube.sheeted.map((level) => level.level),
        [1],
      )
      const text = textOf(result)
      assert.match(
        text,
        /Storyboard: 2 sheets follow, 4×4 tiles of 160×90, one tile every 12\.5 s, read row-major; each tile is stamped with its time\./,
      )
      assert.match(text, /\nTranscript:\n\[0:00\] Sentence number 0/)
      const types = result.content.map((part) => part.type)
      assert.deepEqual(types, ['text', 'image', 'image', 'text'])
    })

    it('reads the sheets from its cache the second time, stamped once', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool, root, stamp } = await wired(youtube, fakeSource())
      await watch(tool, { url: URL }, SEEING)
      await watch(tool, { url: URL }, SEEING)
      assert.equal(youtube.sheeted.length, 1)
      assert.equal(stamp.stamped.length, 2)
      assert.deepEqual(await readdir(join(root, 'aircAruvnKk', 'sheets')), [
        'sb-1-0.jpg',
        'sb-1-1.jpg',
      ])
    })

    it('shows no sheets to a text-only model, and downloads none', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool } = await wired(youtube, fakeSource())
      const result = await watch(tool, { url: URL }, BLIND)
      assert.equal(imagesOf(result).length, 0)
      assert.doesNotMatch(textOf(result), /Storyboard/)
      assert.equal(youtube.sheeted.length, 0)
    })

    it('shows no sheets when the session tells it nothing about the model', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool } = await wired(youtube, fakeSource())
      const result = await watch(tool, { url: URL })
      assert.equal(imagesOf(result).length, 0)
      assert.equal(youtube.sheeted.length, 0)
    })

    it('shows only the sheets that cover the range asked for', async () => {
      const { tool, stamp } = await wired(fakeSource({ spec: SPEC }), fakeSource())
      const result = await watch(tool, { url: URL, range: '0:00-0:50' }, SEEING)
      assert.equal(imagesOf(result).length, 1)
      assert.deepEqual((stamp.stamped[0] ?? []).map((label) => label.text).slice(0, 2), [
        '0:00',
        '0:12',
      ])
      assert.match(
        textOf(result),
        /Storyboard: sheet 1 of 2 follows, covering 0:00–0:50, 4×4 tiles of 160×90/,
      )
    })

    it('spaces the sheets of a long video evenly, within its budget', async () => {
      const long =
        'https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L$L/$N.jpg?sqp=abc|160#90#600#5#5#5000#M$M#rs$A1'
      const { tool } = await wired(fakeSource({ spec: long }), fakeSource(), { maxSheets: 6 })
      const result = await watch(tool, { url: URL }, SEEING)
      assert.equal(imagesOf(result).length, 6)
      assert.match(textOf(result), /Storyboard: sheets 1, 6, 10, 15, 19, 24 of 24 follow/)
    })

    it('keeps watching when the sheets do not load, saying so', async () => {
      const { tool } = await wired(
        fakeSource({
          spec: SPEC,
          sheetsFail: () =>
            new VideoError('network', 'YouTube answered 404 for a storyboard sheet'),
        }),
        fakeSource(),
      )
      const result = await watch(tool, { url: URL }, SEEING)
      assert.equal(result.isError, undefined)
      assert.equal(imagesOf(result).length, 0)
      assert.match(
        textOf(result),
        /Storyboard sheets did not load: YouTube answered 404 for a storyboard sheet\./,
      )
    })

    it('warms a video’s sheets along with its transcript when its link is posted', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool, root } = await wired(youtube, fakeSource())
      tool.warm(`have a look at ${URL} when you can`)
      await settle()
      assert.deepEqual(
        youtube.sheeted.map((level) => level.level),
        [1],
      )
      assert.deepEqual(await readdir(join(root, 'aircAruvnKk', 'sheets')), [
        'sb-1-0.jpg',
        'sb-1-1.jpg',
      ])
    })

    it('shows a warmed video’s sheets only to a seeing model', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool } = await wired(youtube, fakeSource())
      tool.warm(URL)
      await settle()
      const result = await watch(tool, { url: URL }, BLIND)
      assert.equal(imagesOf(result).length, 0)
    })

    it('shares one download of a level’s sheets between everyone asking at once', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool } = await wired(youtube, fakeSource())
      await watch(tool, { url: URL }, BLIND)
      const [first, second, third] = await Promise.all([
        tool.sheetsFor('aircAruvnKk', 0, 300_000),
        tool.sheetsFor('aircAruvnKk', 0, 300_000),
        watch(tool, { url: URL }, SEEING).then((result) => imagesOf(result)),
      ])
      assert.equal(youtube.sheeted.length, 1)
      assert.equal(first.length, 2)
      assert.equal(second.length, 2)
      assert.equal(third.length, 2)
    })

    it('shows the sheets that loaded when one of them does not', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool } = await wired(youtube, fakeSource(), {
        sheets: async (jpeg, labels) => {
          if (labels[0]?.text === '0:00') throw new Error('stamp failed')
          return jpeg
        },
      })
      await watch(tool, { url: URL }, BLIND)
      const sheets = await tool.sheetsFor('aircAruvnKk', 0, 300_000)
      assert.deepEqual(
        sheets.map((sheet) => sheet.subarray(-1)[0]),
        [1],
      )
      assert.deepEqual(await tool.sheetsFor('zzzzzzzzzzz', 0, 1000), [])
    })

    it('hands the pre-turn pick the kept video and the storyboard sheets covering a stretch', async () => {
      const youtube = fakeSource({ spec: SPEC })
      const { tool, root } = await wired(youtube, fakeSource())
      await watch(tool, { url: URL })
      const kept = await tool.kept('aircAruvnKk')
      assert.equal(kept?.title, 'The video aircAruvnKk')
      assert.equal(kept?.transcripts.en?.cues.length, 60)
      assert.equal(await tool.kept('zzzzzzzzzzz'), null)
      const sheets = await tool.sheetsFor('aircAruvnKk', 100_000, 260_000)
      assert.equal(sheets.length, 2)
      assert.deepEqual(
        sheets.map((sheet) => sheet.subarray(-1)[0]),
        [0, 1],
      )
      assert.deepEqual(await tool.sheetsFor('aircAruvnKk', 400_000, 500_000), [])
      assert.deepEqual(await tool.sheetsFor('zzzzzzzzzzz', 0, 1000), [])
      assert.deepEqual(await readdir(join(root, 'aircAruvnKk', 'sheets')), [
        'sb-1-0.jpg',
        'sb-1-1.jpg',
      ])
    })
  })

  describe('a video’s sponsor segments', () => {
    const URL = 'https://www.youtube.com/watch?v=aircAruvnKk'
    const SEGMENTS = [
      { category: 'intro', startMs: 62_200, endMs: 65_800 },
      { category: 'sponsor', startMs: 277_600, endMs: 335_200 },
    ]

    it('names the segments SponsorBlock knows, and keeps them with the video', async () => {
      const youtube = fakeSource()
      /** @type {string[]} */
      const asked = []
      const { tool, root } = await wired(youtube, fakeSource(), {
        sponsorblock: {
          segments: async (id) => {
            asked.push(id)
            return SEGMENTS
          },
        },
      })
      const text = textOf(await watch(tool, { url: URL }))
      assert.deepEqual(asked, ['aircAruvnKk'])
      assert.match(text, /SponsorBlock: Intro 1:02–1:05 · Sponsor 4:37–5:35\./)
      const kept = JSON.parse(await readFile(join(root, 'aircAruvnKk.json'), 'utf8'))
      assert.deepEqual(kept.segments, SEGMENTS)
      await watch(tool, { url: URL })
      assert.deepEqual(asked, ['aircAruvnKk'])
    })

    it('watches without segments when SponsorBlock is down, asking yt-dlp for none', async () => {
      const ytdlp = fakeSource()
      const { tool } = await wired(fakeSource(), ytdlp, {
        sponsorblock: {
          segments: async () => {
            throw new VideoError('network', 'SponsorBlock did not answer')
          },
        },
      })
      const result = await watch(tool, { url: URL })
      assert.equal(result.isError, undefined)
      assert.doesNotMatch(textOf(result), /SponsorBlock/)
    })
  })

  describe('a video indexed locally', () => {
    const URL = 'https://www.youtube.com/watch?v=aircAruvnKk'
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9])

    /**
     * An index as the tests need it: a state to report, sheets to show,
     * and a memory of what it was asked to build.
     *
     * @param {string} root
     * @param {{ state: 'none' | 'building' | 'ready' | 'failed', error?: string }} state
     */
    const fakeIndex = async (root, state) => {
      const sheetsDir = join(root, 'aircAruvnKk', 'shot-sheets')
      await mkdir(sheetsDir, { recursive: true })
      await Promise.all([1, 2].map((n) => writeFile(join(sheetsDir, `0${n}.jpg`), JPEG)))
      /** @type {string[]} */
      const ensured = []
      const index = {
        key: 'aircAruvnKk',
        url: URL,
        title: 'The video',
        source: {
          file: join(root, 'aircAruvnKk', 'source.mp4'),
          width: 854,
          height: 480,
          fps: 24,
          durationMs: 300_000,
        },
        shots: [
          { startMs: 0, endMs: 150_000 },
          { startMs: 150_000, endMs: 300_000 },
        ],
        tiles: [],
        sheets: [
          { index: 0, tiles: [], file: join(sheetsDir, '01.jpg'), fromMs: 500, toMs: 149_500 },
          { index: 1, tiles: [], file: join(sheetsDir, '02.jpg'), fromMs: 150_500, toMs: 299_500 },
        ],
        prosody: {
          pauses: [{ startMs: 178_030, endMs: 179_450 }],
          loud: [{ startMs: 53_000, endMs: 62_000 }],
          integrated: -16.2,
        },
        builtAt: 1,
        elapsedMs: 1,
      }
      return {
        ensured,
        index,
        port: {
          ensure: async (/** @type {{ key: string }} */ watched) => {
            ensured.push(watched.key)
            if (state.state === 'failed') throw new Error(state.error ?? 'boom')
            return /** @type {any} */ (index)
          },
          status: async () => /** @type {import('../src/video-index.mjs').Status} */ (state),
          get: async () => /** @type {any} */ (state.state === 'ready' ? index : null),
        },
      }
    }

    /** Wire the tool over a YouTube with a storyboard and a local index in `state`. */
    const indexedTool = async (/** @type {import('../src/video-index.mjs').Status} */ state) => {
      const youtube = fakeSource({ spec: SPEC })
      const { root, stamp } = await wired(youtube, fakeSource())
      const made = await fakeIndex(root, state)
      const indexed = createWatchTool({
        type,
        youtube: youtube.source,
        ytdlp: fakeSource().source,
        root,
        sheets: stamp.stamp,
        sponsorblock: { segments: async () => [] },
        index: made.port,
      })
      return { ...made, tool: indexed, youtube }
    }

    it('builds the index in the background when the video’s link is posted', async () => {
      const { tool, ensured } = await indexedTool({
        state: 'building',
        step: 'download',
        done: 0,
        total: 1,
      })
      tool.warm(URL)
      await settle()
      assert.deepEqual(ensured, ['aircAruvnKk'])
    })

    it('shows the shot sheets once the video is indexed, with its tone, instead of the storyboard', async () => {
      const { tool, youtube } = await indexedTool({ state: 'ready' })
      const result = await watch(tool, { url: URL }, SEEING)
      assert.equal(imagesOf(result).length, 2)
      assert.equal(youtube.sheeted.length, 0)
      const text = textOf(result)
      assert.match(
        text,
        /Shot sheets: 2 sheets follow, 4×4 tiles of 320×180, one per shot and every 10 s inside a long one, each stamped with its time \(2 shots, indexed from the 854×480 copy\)\./,
      )
      assert.doesNotMatch(text, /Storyboard/)
      assert.match(text, /Tone: loud 0:53–1:02; pauses at 2:58 \(1\.4 s\); −16\.2 LUFS overall\./)
      assert.equal(result.details?.sheets, 2)
    })

    it('says the video is still being indexed, and shows the storyboard meanwhile', async () => {
      const { tool } = await indexedTool({
        state: 'building',
        step: 'download',
        done: 0,
        total: 1,
      })
      const result = await watch(tool, { url: URL }, SEEING)
      assert.equal(imagesOf(result).length, 2)
      assert.match(textOf(result), /Storyboard: 2 sheets follow/)
      assert.match(
        textOf(result),
        /The video is being indexed locally for sharp frames \(downloading\); video_frame will wait for it\./,
      )
    })

    it('says when the index failed, and carries on with the storyboard', async () => {
      const { tool } = await indexedTool({ state: 'failed', error: 'HTTP Error 403: Forbidden' })
      const result = await watch(tool, { url: URL }, SEEING)
      assert.equal(imagesOf(result).length, 2)
      assert.match(
        textOf(result),
        /The video could not be indexed locally: HTTP Error 403: Forbidden\./,
      )
    })

    it('shows a text-only model the tone only', async () => {
      const { tool } = await indexedTool({ state: 'ready' })
      const result = await watch(tool, { url: URL }, BLIND)
      assert.equal(imagesOf(result).length, 0)
      assert.match(textOf(result), /Tone: loud 0:53–1:02/)
      assert.doesNotMatch(textOf(result), /Shot sheets/)
    })
  })
})

describe('the video pre-warm extension', () => {
  it('starts watching the video links of a user message the moment the run starts', () => {
    /** @type {Record<string, Function>} */
    const handlers = {}
    /** @type {string[]} */
    const warmed = []
    videoPrewarmExtension({ warm: (text) => warmed.push(text) })({
      on: (/** @type {string} */ event, /** @type {Function} */ handler) => {
        handlers[event] = handler
      },
    })
    assert.equal(typeof handlers['before_agent_start'], 'function')
    const prompt = 'what does https://youtu.be/M7lc1UVf-VE say?'
    assert.equal(handlers['before_agent_start']?.({ messageType: 'user', prompt }), undefined)
    assert.deepEqual(warmed, [prompt])
    handlers['before_agent_start']?.({ messageType: 'custom', message: { content: 'go on' } })
    handlers['before_agent_start']?.({ messageType: 'user', prompt: 'no link in here' })
    assert.deepEqual(warmed, [prompt, 'no link in here'])
  })
})
