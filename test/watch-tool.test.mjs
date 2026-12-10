import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
 *   video: (id: string) => { id: string, url: string, title: string, channel: string, durationSeconds: number | null, views: number | null, likes: number | null, publishedAt: string | null, description: string, live: boolean, tracks: Track[] },
 *   source: {
 *     lookup(urlOrId: string, signal?: AbortSignal): Promise<any>,
 *     captions(track: Track, signal?: AbortSignal): Promise<Cue[]>,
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

/**
 * A source that answers from its script and records what it was asked.
 *
 * @param {{
 *   tracks?: Track[], cues?: Cue[], fail?: () => Error | null,
 *   playlist?: { entries: Array<{ title: string, url: string }> },
 * }} [script]
 * @returns {FakeSource}
 */
const fakeSource = (script = {}) => {
  /** @type {FakeSource} */
  const source = /** @type {any} */ ({
    lookups: [],
    captioned: [],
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
  }
  return source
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
    const tool = createWatchTool({
      type,
      youtube: youtube.source,
      ytdlp: ytdlp.source,
      root,
      now: clock.now,
      ...options,
    })
    return { tool, root, clock }
  }

  /** @param {ReturnType<typeof createWatchTool>} tool @param {Record<string, unknown>} params */
  const watch = (tool, params) => tool.execute('call-1', params, undefined, undefined, {})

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
