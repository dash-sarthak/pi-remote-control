import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createYtdlp, infoLines, runCommand, videoFromInfo } from '../src/yt-dlp.mjs'

/**
 * @typedef {{ code: number, stdout: string, stderr: string }} Run
 * @typedef {{ args: string[], options?: { signal?: AbortSignal, timeoutMs?: number } }} RunCall
 */

const CAPTIONS_URL = 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en'
const GERMAN = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nGuten Tag\n'

/** What `yt-dlp -j` prints for one YouTube video, cut to what is read. */
const VIDEO_INFO = {
  id: 'aircAruvnKk',
  title: 'But what is a neural network? | Deep learning chapter 1',
  uploader: '3Blue1Brown',
  channel_id: 'UCYO_jab_esuFRV4b17AJtAw',
  duration: 1120,
  timestamp: 1507217485,
  upload_date: '20171005',
  view_count: 25_673_264,
  like_count: 574_042,
  description: 'What are the neurons, and why are there layers?',
  webpage_url: 'https://www.youtube.com/watch?v=aircAruvnKk',
  language: 'en',
  live_status: 'not_live',
  subtitles: {
    en: [
      { ext: 'json3', url: CAPTIONS_URL },
      { ext: 'vtt', url: `${CAPTIONS_URL}&fmt=vtt` },
      { ext: 'ttml', url: `${CAPTIONS_URL}&fmt=ttml` },
    ],
    de: [{ ext: 'vtt', data: GERMAN }],
  },
  automatic_captions: {
    en: [{ ext: 'json3', url: 'https://www.youtube.com/api/timedtext?kind=asr&lang=en' }],
    'en-de': [{ ext: 'json3', url: 'https://www.youtube.com/api/timedtext?kind=asr&tlang=de' }],
  },
}

const VTT = `WEBVTT

00:00:01.000 --> 00:00:03.500
hello world

00:00:04.250 --> 00:00:06.000
second &amp; last line
`

/**
 * A yt-dlp that answers each call from `replies`, in order, and records
 * what it was asked.
 *
 * @param {Run[]} replies
 * @param {() => Promise<{ status: number, text: () => Promise<string> }>} [caption]
 */
const fakeYtdlp = (replies, caption) => {
  /** @type {RunCall[]} */
  const calls = []
  return {
    calls,
    source: createYtdlp({
      run: async (args, options) => {
        calls.push({ args, options })
        const reply = replies.shift()
        if (reply === undefined)
          throw new Error('yt-dlp was asked once more than the script answers')
        return reply
      },
      fetch: async () =>
        /** @type {Promise<{ status: number, text: () => Promise<string>, arrayBuffer: () => Promise<ArrayBuffer> }>} */ (
          caption === undefined ? Promise.reject(new TypeError('fetch failed')) : caption()
        ),
    }),
  }
}

const lines = (/** @type {unknown[]} */ infos) =>
  infos.map((info) => JSON.stringify(info)).join('\n')

describe('yt-dlp as a source', () => {
  it('reads a video’s details and caption tracks from yt-dlp’s info JSON', async () => {
    const ytdlp = fakeYtdlp([{ code: 0, stdout: lines([VIDEO_INFO]), stderr: '' }])
    const found = await ytdlp.source.lookup('https://www.youtube.com/watch?v=aircAruvnKk')
    assert.ok('video' in found)
    const video = found.video
    assert.deepEqual(ytdlp.calls[0]?.args, [
      '-j',
      '--no-warnings',
      '--no-progress',
      '--no-playlist',
      'https://www.youtube.com/watch?v=aircAruvnKk',
    ])
    assert.equal(video?.title, VIDEO_INFO.title)
    assert.equal(video?.channel, '3Blue1Brown')
    assert.equal(video?.durationSeconds, 1120)
    assert.equal(video?.views, 25_673_264)
    assert.equal(video?.likes, 574_042)
    assert.equal(video?.publishedAt, '2017-10-05')
    assert.equal(video?.description, VIDEO_INFO.description)
    assert.equal(video?.live, false)
    assert.equal(video?.url, 'https://www.youtube.com/watch?v=aircAruvnKk')
    assert.deepEqual(video?.tracks, [
      { code: 'en', kind: 'manual', name: 'en', url: CAPTIONS_URL, ext: 'json3', default: true },
      { code: 'de', kind: 'manual', name: 'de', url: '', ext: 'vtt', data: GERMAN },
      {
        code: 'en',
        kind: 'auto',
        name: 'en',
        url: 'https://www.youtube.com/api/timedtext?kind=asr&lang=en',
        ext: 'json3',
        default: true,
      },
      {
        code: 'en-de',
        kind: 'auto',
        name: 'en-de',
        url: 'https://www.youtube.com/api/timedtext?kind=asr&tlang=de',
        ext: 'json3',
      },
    ])
  })

  it('reads the storyboard levels out of yt-dlp’s sb formats, coarsest first', () => {
    const sheet = (/** @type {number} */ level, /** @type {number} */ n) =>
      `https://i.ytimg.com/sb/aircAruvnKk/storyboard3_L${level}/M${n}.jpg?sigh=s${level}`
    const video = videoFromInfo(
      /** @type {Record<string, unknown>} */ ({
        ...VIDEO_INFO,
        formats: [
          {
            format_id: 'sb0',
            format_note: 'storyboard',
            width: 320,
            height: 180,
            fps: 70 / 1120,
            rows: 3,
            columns: 3,
            fragments: Array.from({ length: 8 }, (_, n) => ({ url: sheet(2, n), duration: 140 })),
          },
          {
            format_id: 'sb2',
            format_note: 'storyboard',
            width: 80,
            height: 45,
            fps: 70 / 1120,
            rows: 10,
            columns: 10,
            fragments: [{ url: sheet(0, 0), duration: 1120 }],
          },
          { format_id: '137', ext: 'mp4', height: 1080, vcodec: 'avc1.640028', acodec: 'none' },
        ],
      }),
      VIDEO_INFO.webpage_url,
    )
    assert.deepEqual(video.storyboards, [
      {
        level: 0,
        width: 80,
        height: 45,
        frameCount: 70,
        columns: 10,
        rows: 10,
        intervalMs: 16_000,
        sheets: [sheet(0, 0)],
      },
      {
        level: 1,
        width: 320,
        height: 180,
        frameCount: 70,
        columns: 3,
        rows: 3,
        intervalMs: 16_000,
        sheets: Array.from({ length: 8 }, (_, n) => sheet(2, n)),
      },
    ])
  })

  it('lists a video without storyboards with none', () => {
    assert.deepEqual(
      videoFromInfo(/** @type {any} */ (VIDEO_INFO), VIDEO_INFO.webpage_url).storyboards,
      [],
    )
  })

  it('lists a playlist instead of watching it, and follows one of a single video', async () => {
    const entries = [
      {
        _type: 'url',
        id: 'M7lc1UVf-VE',
        title: 'YouTube Developers Live',
        url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
        duration: 3334,
      },
      {
        _type: 'url',
        id: 'aircAruvnKk',
        title: 'Neural networks',
        url: 'https://www.youtube.com/watch?v=aircAruvnKk',
        duration: 1120,
      },
      {
        _type: 'url',
        id: 'kCc8FmEb1nY',
        title: "Let's build GPT",
        url: 'https://www.youtube.com/watch?v=kCc8FmEb1nY',
        duration: 6980,
      },
    ]
    const ytdlp = fakeYtdlp([{ code: 0, stdout: lines(entries), stderr: '' }])
    const listed = await ytdlp.source.lookup('https://www.youtube.com/playlist?list=PLSBfQgm-B9')
    assert.deepEqual(ytdlp.calls[0]?.args, [
      '-j',
      '--no-warnings',
      '--no-progress',
      '--flat-playlist',
      'https://www.youtube.com/playlist?list=PLSBfQgm-B9',
    ])
    assert.deepEqual(listed, {
      playlist: {
        entries: [
          { title: 'YouTube Developers Live', url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE' },
          { title: 'Neural networks', url: 'https://www.youtube.com/watch?v=aircAruvnKk' },
          { title: "Let's build GPT", url: 'https://www.youtube.com/watch?v=kCc8FmEb1nY' },
        ],
      },
    })
    const single = fakeYtdlp([
      { code: 0, stdout: lines([entries[1]]), stderr: '' },
      { code: 0, stdout: lines([VIDEO_INFO]), stderr: '' },
    ])
    const followed = await single.source.lookup('https://www.youtube.com/playlist?list=PLone')
    assert.ok('video' in followed)
    assert.equal(followed.video?.id, 'aircAruvnKk')
    assert.equal(single.calls[1]?.args.at(-1), 'https://www.youtube.com/watch?v=aircAruvnKk')
  })

  it('treats a failing yt-dlp as an error carrying what it said', async () => {
    const ytdlp = fakeYtdlp([
      { code: 1, stdout: '', stderr: 'ERROR: [youtube] aaaaaaaaaaa: This video is unavailable\n' },
    ])
    await assert.rejects(
      ytdlp.source.lookup('https://www.youtube.com/watch?v=aaaaaaaaaaa'),
      /This video is unavailable/,
    )
    const empty = fakeYtdlp([{ code: 1, stdout: '', stderr: '' }])
    await assert.rejects(empty.source.lookup('https://vimeo.com/148751763'), /yt-dlp/)
  })

  it('reads a track from the data yt-dlp embedded in its answer, or from its URL', async () => {
    const embedded = fakeYtdlp([], async () => {
      throw new TypeError('fetch failed')
    })
    assert.deepEqual(
      await embedded.source.captions({
        code: 'de',
        kind: 'manual',
        name: 'de',
        url: '',
        ext: 'vtt',
        data: GERMAN,
      }),
      [{ startMs: 1000, endMs: 2000, text: 'Guten Tag' }],
    )
    const fetched = fakeYtdlp([], async () => ({ status: 200, text: async () => VTT }))
    assert.deepEqual(
      await fetched.source.captions({
        code: 'en',
        kind: 'manual',
        name: 'en',
        url: `${CAPTIONS_URL}&fmt=vtt`,
        ext: 'vtt',
      }),
      [
        { startMs: 1000, endMs: 3500, text: 'hello world' },
        { startMs: 4250, endMs: 6000, text: 'second & last line' },
      ],
    )
    const refused = fakeYtdlp([], async () => ({ status: 403, text: async () => 'no' }))
    await assert.rejects(
      refused.source.captions({
        code: 'en',
        kind: 'manual',
        name: 'en',
        url: CAPTIONS_URL,
        ext: 'vtt',
      }),
      /403/,
    )
  })

  it('parses the JSON lines yt-dlp prints, dropping the ones it cannot', () => {
    assert.deepEqual(infoLines('{"id":"a"}\nnot json\n\n{"id":"b"}\n'), [{ id: 'a' }, { id: 'b' }])
    assert.deepEqual(infoLines(''), [])
  })

  it('falls back to the upload date and the channel when that is all there is', () => {
    const video = videoFromInfo(
      {
        id: 'x',
        title: 'T',
        channel: 'Some channel',
        duration: '61',
        upload_date: '20260102',
        live_status: 'is_live',
      },
      'https://example.test/watch/x',
    )
    assert.equal(video.channel, 'Some channel')
    assert.equal(video.durationSeconds, 61)
    assert.equal(video.publishedAt, '2026-01-02')
    assert.equal(video.live, true)
    assert.equal(video.url, 'https://example.test/watch/x')
    assert.equal(video.views, null)
  })
})

describe('searching', () => {
  it('lists what ytsearch found, each with its link', async () => {
    const ytdlp = fakeYtdlp([
      {
        code: 0,
        stdout: [
          {
            _type: 'url',
            id: 'aircAruvnKk',
            url: 'https://www.youtube.com/watch?v=aircAruvnKk',
            title: 'But what is a neural network?',
            uploader: '3Blue1Brown',
            duration: 1120,
            view_count: 19_313_056,
          },
          {
            _type: 'url',
            id: 'dQw4w9WgXcQ',
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            title: 'Rick Astley - Never Gonna Give You Up',
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join('\n'),
        stderr: '',
      },
    ])
    const hits = await ytdlp.source.search('neural networks')
    assert.equal(ytdlp.calls[0]?.args.at(-1), 'ytsearch10:neural networks')
    assert.equal(ytdlp.calls[0]?.args.includes('--flat-playlist'), true)
    assert.deepEqual(hits, [
      {
        id: 'aircAruvnKk',
        url: 'https://www.youtube.com/watch?v=aircAruvnKk',
        title: 'But what is a neural network?',
        channel: '3Blue1Brown',
        durationSeconds: 1120,
        views: 19_313_056,
        published: null,
      },
      {
        id: 'dQw4w9WgXcQ',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: 'Rick Astley - Never Gonna Give You Up',
        channel: '',
        durationSeconds: null,
        views: null,
        published: null,
      },
    ])
  })

  it('says what yt-dlp said when it finds nothing', async () => {
    const ytdlp = fakeYtdlp([{ code: 1, stdout: '', stderr: 'ERROR: no results' }])
    await assert.rejects(ytdlp.source.search('nothing at all'), /no results/)
  })
})

describe('running a command', () => {
  it('runs it to the end and collects what it printed', async () => {
    const run = await runCommand(process.execPath, [
      '-e',
      'process.stdout.write("out"); process.stderr.write("err")',
    ])
    assert.deepEqual(run, { code: 0, stdout: 'out', stderr: 'err' })
  })

  it('kills it at the timeout and says so', async () => {
    const run = await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeoutMs: 300,
    })
    assert.notEqual(run.code, 0)
    assert.match(run.stderr, /did not finish in 300ms/)
  })

  it('reports a command that is not installed', async () => {
    const run = await runCommand('yt-dlp-not-installed', ['--version'])
    assert.equal(run.code, -1)
    assert.match(run.stderr, /not installed|ENOENT/)
  })
})
