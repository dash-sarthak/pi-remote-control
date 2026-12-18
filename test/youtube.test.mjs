import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  VideoError,
  createYouTube,
  videoReference,
  videoReferences,
  withFormat,
} from '../src/youtube.mjs'

/**
 * A clock the tests move themselves: `sleep` advances it by what it is
 * asked to wait, `now` reads it.
 */
const fakeClock = () => {
  let now = 0
  /** @type {number[]} */
  const waits = []
  return {
    waits,
    now: () => now,
    /** @param {number} ms */
    sleep: async (ms) => {
      waits.push(ms)
      now += ms
    },
  }
}

/**
 * A response like the undici one the real `fetch` returns: `text()` is
 * brand-checked, answering only when called on the instance itself.
 */
class FakeResponse {
  /**
   * @param {number} status
   * @param {string | Buffer} body
   */
  constructor(status, body) {
    this.status = status
    this.body = body
  }
  /** @returns {Promise<string>} the body */
  text() {
    if (!(this instanceof FakeResponse)) throw new TypeError('Illegal invocation')
    return Promise.resolve(this.body.toString())
  }
  /** @returns {Promise<ArrayBuffer>} the body as bytes */
  arrayBuffer() {
    if (!(this instanceof FakeResponse)) throw new TypeError('Illegal invocation')
    const bytes =
      this.body instanceof Buffer
        ? this.body.buffer.slice(this.body.byteOffset, this.body.byteOffset + this.body.byteLength)
        : new TextEncoder().encode(this.body.toString()).buffer
    return Promise.resolve(/** @type {ArrayBuffer} */ (bytes))
  }
}

/** A JPEG as far as the tests care: the markers ffmpeg and the model read. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])

/**
 * @typedef {{ url: string, at: number, init?: { headers?: Record<string, string>, body?: string } }} Call
 * @typedef {{ calls: Call[], fetch: import('../src/youtube.mjs').Fetcher, clock: ReturnType<typeof fakeClock> }} Fake
 */

/**
 * YouTube as the tests need it: the embed page always answers with a
 * session, the player API answers per client, captions come from
 * `captions`, the search API from `search` in order, storyboard sheets
 * from `sheets`.
 *
 * @param {{
 *   players?: Record<string, unknown | ((body: any) => unknown)>,
 *   captions?: Array<() => { status: number, text: () => Promise<string> }>,
 *   embed?: () => { status: number, text: () => Promise<string> },
 *   search?: unknown[],
 *   sheets?: Array<() => { status: number, bytes?: Buffer }>,
 * }} [script]
 * @returns {Fake}
 */
const fakeYouTube = (script = {}) => {
  const clock = fakeClock()
  /** @type {Call[]} */
  const calls = []
  /** @type {import('../src/youtube.mjs').Fetcher} */
  const fetch = async (url, init = {}) => {
    const headers = Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    )
    calls.push({ url, at: clock.now(), init: { headers, body: init.body } })
    const client = headers['x-youtube-client-name']
    if (url.startsWith('https://www.youtube.com/embed/')) {
      const scripted = script.embed?.()
      return scripted === undefined
        ? new FakeResponse(200, EMBED)
        : new FakeResponse(scripted.status, await scripted.text())
    }
    if (url.startsWith('https://www.youtube.com/youtubei/v1/player')) {
      const answer = script.players?.[client ?? ''] ?? OK[/** @type {string} */ (client)]
      return new FakeResponse(
        200,
        JSON.stringify(
          typeof answer === 'function' ? answer(JSON.parse(init.body ?? '{}')) : answer,
        ),
      )
    }
    if (url.startsWith('https://www.youtube.com/youtubei/v1/search')) {
      const next = script.search?.shift()
      return new FakeResponse(200, JSON.stringify(next ?? SEARCH))
    }
    if (url.startsWith('https://www.youtube.com/api/timedtext')) {
      const next = script.captions?.shift()
      const scripted = next?.()
      return scripted === undefined
        ? new FakeResponse(200, JSON.stringify(CAPTIONS))
        : new FakeResponse(scripted.status, await scripted.text())
    }
    if (url.startsWith('https://i.ytimg.com/sb/')) {
      const scripted = script.sheets?.shift()?.()
      return scripted === undefined
        ? new FakeResponse(200, JPEG)
        : new FakeResponse(scripted.status, scripted.bytes ?? Buffer.alloc(0))
    }
    throw new TypeError(`fetch failed: no route for ${url}`)
  }
  return { calls, fetch, clock }
}

const EMBED =
  '<html><script>var ytcfg={n:()=>{},set:a=>{}};ytcfg.set({"INNERTUBE_CLIENT_NAME":56,"VISITOR_DATA":"VISITOR-abc"});</script></html>'

const CAPTIONS = {
  wireMagic: 'pb3',
  events: [
    { tStartMs: 1360, dDurationMs: 1680, segs: [{ utf8: '[♪♪♪]' }] },
    { tStartMs: 18640, dDurationMs: 3240, segs: [{ utf8: "♪ We're no strangers to love ♪" }] },
  ],
}

/** What the search API answers: two videos among the section renderers. */
const SEARCH = {
  contents: {
    twoColumnSearchResultsRenderer: {
      primaryContents: {
        sectionListRenderer: {
          contents: [
            {
              itemSectionRenderer: {
                contents: [
                  {
                    videoRenderer: {
                      videoId: 'aircAruvnKk',
                      title: { runs: [{ text: 'But what is a neural network?' }] },
                      ownerText: { runs: [{ text: '3Blue1Brown' }] },
                      lengthText: { simpleText: '18:40' },
                      viewCountText: { simpleText: '19,313,056 views' },
                      publishedTimeText: { simpleText: '8 years ago' },
                    },
                  },
                  {
                    compactVideoRenderer: {
                      videoId: 'dQw4w9WgXcQ',
                      title: { simpleText: 'Rick Astley - Never Gonna Give You Up' },
                      longBylineText: { runs: [{ text: 'Rick Astley' }] },
                      lengthText: { runs: [{ text: '3:33' }] },
                      viewCountText: { runs: [{ text: '1,699,929,059 views' }] },
                      publishedTimeText: { runs: [{ text: '17 years ago' }] },
                    },
                  },
                ],
              },
            },
            { itemSectionRenderer: { contents: [{ continuationItemRenderer: {} }] } },
          ],
        },
      },
    },
  },
}

describe('the search', () => {
  it('finds videos for a query, each with its link, length and reach', async () => {
    const youtube = fakeYouTube()
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    assert.deepEqual(await yt.search('neural networks'), [
      {
        id: 'aircAruvnKk',
        url: 'https://www.youtube.com/watch?v=aircAruvnKk',
        title: 'But what is a neural network?',
        channel: '3Blue1Brown',
        durationSeconds: 1120,
        views: 19_313_056,
        published: '8 years ago',
      },
      {
        id: 'dQw4w9WgXcQ',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: 'Rick Astley - Never Gonna Give You Up',
        channel: 'Rick Astley',
        durationSeconds: 213,
        views: 1_699_929_059,
        published: '17 years ago',
      },
    ])
  })

  it('asks the search API with the query and the session YouTube trusts', async () => {
    const youtube = fakeYouTube()
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    await yt.search('neural networks')
    const [, search] = youtube.calls
    assert.equal(search?.init?.headers?.['x-goog-visitor-id'], 'VISITOR-abc')
    assert.equal(JSON.parse(search?.init?.body ?? '{}').query, 'neural networks')
    assert.match(search?.url ?? '', /youtubei\/v1\/search/)
    assert.deepEqual(route(youtube.calls), ['embed', 'search'])
  })

  it('asks the next client when one sends no videos', async () => {
    const youtube = fakeYouTube({ search: [{ contents: {} }, undefined] })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    const hits = await yt.search('neural networks')
    assert.deepEqual(route(youtube.calls), ['embed', 'search', 'search'])
    assert.equal(hits.length, 2)
  })

  it('gives up when no client sends a video', async () => {
    const youtube = fakeYouTube({ search: [{}, {}, {}, {}] })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    await assert.rejects(
      yt.search('neural networks'),
      (/** @type {unknown} */ error) => error instanceof VideoError && error.code === 'network',
    )
  })
})

const VIDEO_DETAILS = {
  videoId: 'aircAruvnKk',
  title: 'But what is a neural network? | Deep learning chapter 1',
  lengthSeconds: '1120',
  viewCount: '25673264',
  author: '3Blue1Brown',
  shortDescription: 'What are the neurons, and why are there layers?',
  isLiveContent: false,
}

const CAPTION_LIST = {
  playerCaptionsTracklistRenderer: {
    captionTracks: [
      {
        baseUrl: 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en',
        name: { simpleText: 'English' },
        vssId: '.en',
        languageCode: 'en',
        isTranslatable: true,
      },
      {
        baseUrl: 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&kind=asr&lang=en',
        name: { simpleText: 'English (auto-generated)' },
        vssId: 'a.en',
        languageCode: 'en',
        kind: 'asr',
        isTranslatable: true,
      },
    ],
    audioTracks: [
      { captionTrackIndices: [0, 1], defaultCaptionTrackIndex: 1, hasDefaultTrack: true },
    ],
  },
}

/** Player answers by the client's number: the web client knows the publish date. */
const SPEC =
  'https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L$L/$N.jpg?sqp=abc|80#45#70#10#10#5000#M$M#rs$A1|160#90#70#5#5#5000#M$M#rs$A2'
const OK = /** @type {Record<string, unknown>} */ ({
  101: {
    playabilityStatus: { status: 'OK' },
    videoDetails: VIDEO_DETAILS,
    captions: CAPTION_LIST,
    storyboards: { playerStoryboardSpecRenderer: { spec: SPEC } },
  },
  5: { playabilityStatus: { status: 'OK' }, videoDetails: VIDEO_DETAILS, captions: CAPTION_LIST },
  1: {
    playabilityStatus: { status: 'UNPLAYABLE', reason: 'The page needs to be reloaded.' },
    videoDetails: { videoId: 'aircAruvnKk' },
    microformat: {
      playerMicroformatRenderer: {
        publishDate: '2017-10-05T08:11:25-07:00',
        likeCount: '574042',
        category: 'Education',
      },
    },
  },
})

const INFO = {
  id: 'aircAruvnKk',
  url: 'https://www.youtube.com/watch?v=aircAruvnKk',
  title: 'But what is a neural network? | Deep learning chapter 1',
  channel: '3Blue1Brown',
  durationSeconds: 1120,
  views: 25_673_264,
  likes: 574_042,
  publishedAt: '2017-10-05',
  description: 'What are the neurons, and why are there layers?',
  live: false,
  tracks: [
    {
      code: 'en',
      kind: 'manual',
      name: 'English',
      url: 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en',
      ext: 'json3',
    },
    {
      code: 'en',
      kind: 'auto',
      name: 'English (auto-generated)',
      url: 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&kind=asr&lang=en',
      ext: 'json3',
      default: true,
    },
  ],
  storyboards: [
    {
      level: 0,
      width: 80,
      height: 45,
      frameCount: 70,
      columns: 10,
      rows: 10,
      intervalMs: 16_000,
      sheets: ['https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L0/M0.jpg?sqp=abc&sigh=rs$A1'],
    },
    {
      level: 1,
      width: 160,
      height: 90,
      frameCount: 70,
      columns: 5,
      rows: 5,
      intervalMs: 16_000,
      sheets: [
        'https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L1/M0.jpg?sqp=abc&sigh=rs$A2',
        'https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L1/M1.jpg?sqp=abc&sigh=rs$A2',
        'https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L1/M2.jpg?sqp=abc&sigh=rs$A2',
      ],
    },
  ],
}

/** @param {Call[]} calls */
const route = (calls) =>
  calls.map((call) => {
    if (call.url.includes('/embed/')) return 'embed'
    if (call.url.includes('/youtubei/v1/player'))
      return `player:${call.init?.headers?.['x-youtube-client-name']}`
    if (call.url.includes('/youtubei/v1/search')) return 'search'
    if (call.url.includes('/api/timedtext')) return 'captions'
    if (call.url.includes('i.ytimg.com/sb/'))
      return `sheet:${call.url.match(/storyboard3_L\d\/(\w+)\.jpg/)?.[1]}`
    return call.url
  })

/** The refusals of every client but the first. */
const ALL_REFUSED = (/** @type {string} */ status, /** @type {string} */ reason) =>
  Object.fromEntries(
    ['5', '3', '28'].map((client) => [client, { playabilityStatus: { status, reason } }]),
  )

describe('youtube links', () => {
  it('recognizes every YouTube video link form', () => {
    assert.deepEqual(videoReference('https://www.youtube.com/watch?v=aircAruvnKk'), {
      id: 'aircAruvnKk',
      startMs: null,
    })
    assert.deepEqual(videoReference('https://youtu.be/M7lc1UVf-VE?t=42'), {
      id: 'M7lc1UVf-VE',
      startMs: 42_000,
    })
    assert.deepEqual(
      videoReference(
        'https://www.youtube.com/watch?v=kCc8FmEb1nY&list=PLSBfQgm-B9&index=3&t=1h2m3s',
      ),
      { id: 'kCc8FmEb1nY', startMs: 3_723_000 },
    )
    assert.deepEqual(videoReference('m.youtube.com/watch?v=jNQXAC9IVRw&pp=YQ'), {
      id: 'jNQXAC9IVRw',
      startMs: null,
    })
    assert.deepEqual(videoReference('https://www.youtube.com/shorts/wdoQtBqYoko'), {
      id: 'wdoQtBqYoko',
      startMs: null,
    })
    assert.deepEqual(videoReference('https://www.youtube.com/live/rFZHOHl-L8A?hl=en'), {
      id: 'rFZHOHl-L8A',
      startMs: null,
    })
    assert.deepEqual(videoReference('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), {
      id: 'dQw4w9WgXcQ',
      startMs: null,
    })
    assert.deepEqual(videoReference('https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=abc'), {
      id: 'dQw4w9WgXcQ',
      startMs: null,
    })
    assert.deepEqual(videoReference('aircAruvnKk'), { id: 'aircAruvnKk', startMs: null })
  })

  it('refuses playlists, other sites and nonsense', () => {
    assert.equal(videoReference('https://www.youtube.com/playlist?list=PLSBfQgm-B9'), null)
    assert.equal(videoReference('https://vimeo.com/148751763'), null)
    assert.equal(videoReference('https://www.youtube.com/watch?v=tooshort'), null)
    assert.equal(videoReference('watch?v=aircAruvnKk'), null)
    assert.equal(videoReference(''), null)
  })

  it('finds the video links in a message, each once', () => {
    const message =
      'watch this https://youtu.be/M7lc1UVf-VE?t=42 and https://www.youtube.com/watch?v=aircAruvnKk, then youtu.be/M7lc1UVf-VE again (plus https://example.com/x).'
    assert.deepEqual(videoReferences(message), [
      { id: 'M7lc1UVf-VE', startMs: 42_000 },
      { id: 'aircAruvnKk', startMs: null },
    ])
    assert.deepEqual(videoReferences('no links here'), [])
  })
})

describe('the youtube lookup', () => {
  it('takes its session from the embed page once, then asks the player API for the video', async () => {
    const youtube = fakeYouTube()
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    assert.deepEqual(await yt.lookup('aircAruvnKk'), INFO)
    assert.deepEqual(route(youtube.calls), ['embed', 'player:101', 'player:1'])
    assert.equal(youtube.calls[1]?.init?.headers?.['x-goog-visitor-id'], 'VISITOR-abc')
    assert.match(String(youtube.calls[1]?.init?.body), /"videoId":"aircAruvnKk"/)
    await yt.lookup('kCc8FmEb1nY')
    assert.equal(route(youtube.calls).filter((name) => name === 'embed').length, 1)
  })

  it('moves on to the next client when one will not serve the video', async () => {
    const youtube = fakeYouTube({
      players: {
        101: { playabilityStatus: { status: 'UNPLAYABLE', reason: 'This video is not available' } },
      },
    })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    assert.equal((await yt.lookup('aircAruvnKk')).title, INFO.title)
    assert.deepEqual(route(youtube.calls), ['embed', 'player:101', 'player:1', 'player:5'])
  })

  it('renews the session once when YouTube asks for a sign-in', async () => {
    /** @type {number} */
    let embeds = 0
    const youtube = fakeYouTube({
      embed: () => ({
        status: 200,
        text: async () => EMBED.replace('VISITOR-abc', `VISITOR-${++embeds}`),
      }),
      players: {
        101: (/** @type {{ context: { client: { visitorData: string } } }} */ body) =>
          body.context.client.visitorData === 'VISITOR-1'
            ? {
                playabilityStatus: {
                  status: 'LOGIN_REQUIRED',
                  reason: "Sign in to confirm you're not a bot",
                },
              }
            : OK['101'],
      },
    })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    assert.equal((await yt.lookup('aircAruvnKk')).title, INFO.title)
    assert.deepEqual(route(youtube.calls), [
      'embed',
      'player:101',
      'player:1',
      'embed',
      'player:101',
    ])
  })

  it('reports an unavailable video with YouTube’s reason', async () => {
    const youtube = fakeYouTube({
      players: {
        ...ALL_REFUSED('ERROR', 'This video is unavailable'),
        101: { playabilityStatus: { status: 'ERROR', reason: 'This video is unavailable' } },
      },
    })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    await assert.rejects(yt.lookup('aaaaaaaaaaa'), (/** @type {unknown} */ error) => {
      assert.ok(error instanceof VideoError)
      assert.equal(error.code, 'unavailable')
      assert.match(error.message, /This video is unavailable/)
      return true
    })
  })

  it('says YouTube wants a sign-in when every client is refused that way', async () => {
    const reason = "Sign in to confirm you're not a bot"
    const youtube = fakeYouTube({
      players: {
        ...ALL_REFUSED('LOGIN_REQUIRED', reason),
        101: { playabilityStatus: { status: 'LOGIN_REQUIRED', reason } },
      },
    })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    await assert.rejects(
      yt.lookup('aircAruvnKk'),
      (/** @type {unknown} */ error) => error instanceof VideoError && error.code === 'blocked',
    )
  })

  it('gets the publish date and the likes from the web client, and does without them', async () => {
    const withDate = fakeYouTube()
    const yt = createYouTube({
      fetch: withDate.fetch,
      now: withDate.clock.now,
      sleep: withDate.clock.sleep,
    })
    assert.equal((await yt.lookup('aircAruvnKk')).publishedAt, '2017-10-05')
    const without = fakeYouTube({ players: { 1: { playabilityStatus: { status: 'ERROR' } } } })
    const yt2 = createYouTube({
      fetch: without.fetch,
      now: without.clock.now,
      sleep: without.clock.sleep,
    })
    const info = await yt2.lookup('aircAruvnKk')
    assert.equal(info.publishedAt, null)
    assert.equal(info.likes, null)
    assert.equal(info.title, INFO.title)
  })

  it('gives up on a network that is down, after one retry', async () => {
    /** @type {Call[]} */
    const calls = []
    /** @type {import('../src/youtube.mjs').Fetcher} */
    const fetch = async (url) => {
      calls.push({ url, at: 0 })
      throw new TypeError('fetch failed')
    }
    const clock = fakeClock()
    const yt = createYouTube({ fetch, now: clock.now, sleep: clock.sleep })
    await assert.rejects(
      yt.lookup('aircAruvnKk'),
      (/** @type {unknown} */ error) => error instanceof VideoError && error.code === 'network',
    )
    assert.equal(calls.length, 2)
    assert.equal(clock.waits.length, 1)
  })

  it('lists a video with no captions as such, without trying the other clients', async () => {
    const youtube = fakeYouTube({
      players: {
        101: {
          playabilityStatus: { status: 'OK' },
          videoDetails: { ...VIDEO_DETAILS, isLiveContent: true },
        },
      },
    })
    const yt = createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
    })
    const info = await yt.lookup('rFZHOHl-L8A')
    assert.deepEqual(info.tracks, [])
    assert.equal(info.live, true)
    assert.deepEqual(info.storyboards, [])
    assert.deepEqual(route(youtube.calls), ['embed', 'player:101', 'player:1'])
  })
})

describe('youtube storyboard sheets', () => {
  /** @param {Fake} youtube */
  const wired = (youtube) =>
    createYouTube({ fetch: youtube.fetch, now: youtube.clock.now, sleep: youtube.clock.sleep })
  const FINEST = /** @type {import('../src/storyboards.mjs').Storyboard} */ (INFO.storyboards[1])

  it('downloads the sheets of a storyboard level, in order, as the JPEGs YouTube serves', async () => {
    const youtube = fakeYouTube()
    const sheets = await wired(youtube).sheets(FINEST)
    assert.deepEqual(
      sheets.map((sheet) => sheet.equals(JPEG)),
      [true, true, true],
    )
    assert.deepEqual(route(youtube.calls), ['sheet:M0', 'sheet:M1', 'sheet:M2'])
    assert.match(
      /** @type {Call} */ (youtube.calls[0]).url,
      /^https:\/\/i\.ytimg\.com\/sb\/aircAruvnKk\/storyboard3_L1\/M0\.jpg\?sqp=abc&sigh=rs\$A2$/,
    )
  })

  it('says when a sheet does not download', async () => {
    const youtube = fakeYouTube({ sheets: [() => ({ status: 404, bytes: Buffer.alloc(0) })] })
    await assert.rejects(
      wired(youtube).sheets(FINEST),
      (/** @type {unknown} */ error) =>
        error instanceof VideoError && error.code === 'network' && /404/.test(error.message),
    )
    assert.equal(youtube.calls.length, 3)
  })
})

describe('youtube captions', () => {
  const CAPTIONED = [
    { startMs: 1360, endMs: 3040, text: '[♪♪♪]' },
    { startMs: 18640, endMs: 21880, text: "♪ We're no strangers to love ♪" },
  ]
  /** @param {Fake} youtube @param {Partial<Parameters<typeof createYouTube>[0]>} [options] */
  const wired = (youtube, options) =>
    createYouTube({
      fetch: youtube.fetch,
      now: youtube.clock.now,
      sleep: youtube.clock.sleep,
      ...options,
    })
  /** @type {import('../src/captions.mjs').Track} */
  const MANUAL = {
    code: 'en',
    kind: 'manual',
    name: 'English',
    url: 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en',
    ext: 'json3',
  }

  it('fetches the chosen caption track as timed lines, in json3', async () => {
    const youtube = fakeYouTube()
    assert.deepEqual(await wired(youtube).captions(MANUAL), CAPTIONED)
    assert.equal(
      youtube.calls[0]?.url,
      'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en&fmt=json3',
    )
  })

  it('swaps the format a track already names', () => {
    assert.equal(
      withFormat('https://x.test/t?v=1&fmt=srv3&x=2', 'json3'),
      'https://x.test/t?v=1&fmt=json3&x=2',
    )
    assert.equal(withFormat('https://x.test/t?v=1', 'json3'), 'https://x.test/t?v=1&fmt=json3')
    assert.equal(withFormat('https://x.test/t?fmt=vtt', 'json3'), 'https://x.test/t?fmt=json3')
  })

  it('waits between caption downloads so YouTube does not throttle', async () => {
    const youtube = fakeYouTube()
    const yt = wired(youtube, { spacingMs: 400 })
    const auto = { ...MANUAL, kind: /** @type {const} */ ('auto'), url: `${MANUAL.url}&kind=asr` }
    await Promise.all([yt.captions(MANUAL), yt.captions(auto)])
    const captions = youtube.calls.filter((call) => call.url.includes('/api/timedtext'))
    assert.equal(captions.length, 2)
    assert.equal(/** @type {Call} */ (captions[1]).at - /** @type {Call} */ (captions[0]).at, 400)
  })

  it('retries a throttled caption download once', async () => {
    const youtube = fakeYouTube({
      captions: [
        () => ({ status: 429, text: async () => '<html>Sorry...</html>' }),
        () => ({ status: 200, text: async () => JSON.stringify(CAPTIONS) }),
      ],
    })
    assert.deepEqual(await wired(youtube, { retryDelayMs: 1500 }).captions(MANUAL), CAPTIONED)
    assert.deepEqual(youtube.clock.waits, [1500])
  })

  it('says when YouTube answers with nothing, without asking again', async () => {
    const youtube = fakeYouTube({ captions: [() => ({ status: 200, text: async () => '' })] })
    await assert.rejects(
      wired(youtube).captions(MANUAL),
      (/** @type {unknown} */ error) =>
        error instanceof VideoError && /nothing/i.test(error.message),
    )
    assert.equal(youtube.calls.length, 1)
    assert.deepEqual(youtube.clock.waits, [])
  })

  it('stops asking after a second throttle, saying so', async () => {
    const youtube = fakeYouTube({
      captions: [
        () => ({ status: 429, text: async () => '' }),
        () => ({ status: 429, text: async () => '' }),
      ],
    })
    await assert.rejects(
      wired(youtube).captions(MANUAL),
      (/** @type {unknown} */ error) => error instanceof VideoError && /429/.test(error.message),
    )
    assert.equal(youtube.calls.length, 2)
  })
})
