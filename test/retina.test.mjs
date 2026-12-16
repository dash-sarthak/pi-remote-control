import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  budgetOf,
  clustersOf,
  createRetina,
  pickOf,
  provenanceOf,
  citedOf,
  termsOf,
  videoKeyOf,
} from '../src/retina.mjs'

/** The test video's transcript, cut to what the specs need: one cue every 5 s, four of them about the horse. */
const TEXTS = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}.`)
TEXTS[2] = "Dario's real horse Calypso walks in the paddock."
TEXTS[5] = 'Sam Altman showed the Horse Tinder promo: the hooves planted.'
TEXTS[6] = 'The animated horse was rigged to 28 bones with IK.'
TEXTS[11] = 'And that is how the horse keeps its hocks planted. Sponsored by nobody.'
const CUES = TEXTS.map((text, i) => ({ startMs: i * 5000, endMs: i * 5000 + 4500, text }))
const line = (/** @type {number} */ i) => TEXTS[i] ?? ''
/** The hits a search for "horse" comes back as: the four cues about it. */
const hit = (/** @type {number} */ i) => ({
  startMs: i * 5000,
  endMs: i * 5000 + 4500,
  text: line(i),
  terms: ['horse'],
})
const HITS = [hit(2), hit(5), hit(6), hit(11)]
const h = (/** @type {number} */ i) => /** @type {import('../src/retina.mjs').Hit} */ (HITS[i])

describe('the terms a message is searched by', () => {
  it('keeps the words that carry meaning, stripped of possessives, without the ones about video or asking', () => {
    assert.deepEqual(termsOf("Now zoom on the horse's hocks"), ['horse', 'hocks'])
    assert.deepEqual(termsOf('show me the 3D horse at about 0:53 in the video'), ['3d', 'horse'])
    assert.deepEqual(termsOf('https://youtu.be/kQf7sUyjQ_o what does it say about Altman?'), [
      'altman',
    ])
    assert.deepEqual(termsOf('zoom there'), [])
    assert.deepEqual(termsOf('the other one, closer'), [])
    assert.deepEqual(
      termsOf(
        'watch this video and explain me the opening segment. also explain me the stuff about Dario and his horse. See if you can verify it.',
      ),
      ['dario', 'horse'],
    )
  })
})

describe('the clusters a search comes back as', () => {
  const hits = HITS
  const starts = CUES.map((cue) => cue.startMs)

  it('groups hits less than ninety seconds apart, each ending where the next cue starts', () => {
    assert.deepEqual(clustersOf(hits, { starts, durationMs: 60_000, gapMs: 10_000 }), [
      { fromMs: 10_000, toMs: 15_000, hits: [h(0)] },
      { fromMs: 25_000, toMs: 35_000, hits: [h(1), h(2)] },
      { fromMs: 55_000, toMs: 60_000, hits: [h(3)] },
    ])
    assert.deepEqual(clustersOf(hits, { starts, durationMs: 60_000, gapMs: 100_000 }), [
      { fromMs: 10_000, toMs: 60_000, hits },
    ])
    assert.deepEqual(clustersOf([], { starts, durationMs: 60_000 }), [])
  })
})

describe('the pick before a turn', () => {
  const starts = CUES.map((cue) => cue.startMs)
  const hits = HITS
  const SPONSOR = [{ category: 'sponsor', startMs: 50_000, endMs: 58_000 }]
  const BASE = { terms: ['horse'], hits, starts, durationMs: 60_000, gapMs: 10_000, state: null }
  /** A pick, or the test fails: `pickOf` answers null only where a spec says so. */
  const chosen = (/** @type {ReturnType<typeof pickOf>} */ pick) =>
    /** @type {Exclude<ReturnType<typeof pickOf>, null>} */ (pick)

  it('sends the densest window and keeps the minority referents as tiles', () => {
    const pick = chosen(pickOf({ ...BASE, text: "now the horse's hocks", segments: [] }))
    assert.equal(pick.basis, 'terms')
    assert.deepEqual(pick.window, { fromMs: 25_000, toMs: 35_000, hits: [h(1), h(2)] })
    assert.deepEqual(
      pick.also.map((cluster) => [cluster.fromMs, cluster.toMs]),
      [
        [10_000, 15_000],
        [55_000, 60_000],
      ],
    )
    assert.deepEqual(pick.skipped, [])
  })

  it('skips a cluster that lies inside a sponsor segment, as long as another stands', () => {
    const pick = chosen(pickOf({ ...BASE, text: 'the horse', segments: SPONSOR }))
    assert.deepEqual(
      pick.also.map((cluster) => cluster.fromMs),
      [10_000],
    )
    assert.deepEqual(pick.skipped, [
      { cluster: { fromMs: 55_000, toMs: 60_000, hits: [h(3)] }, segment: SPONSOR[0] },
    ])
    const only = chosen(
      pickOf({ ...BASE, text: 'the horse at the end', hits: [h(3)], segments: SPONSOR }),
    )
    assert.deepEqual(only.window, { fromMs: 55_000, toMs: 60_000, hits: [h(3)] })
    assert.deepEqual(only.skipped, [])
    assert.deepEqual(only.inside, SPONSOR)
  })

  it('resolves a follow-up with no terms of its own against the last window and the times the model cited', () => {
    const cited = citedOf(
      'The horse is rigged to 28 bones [0:31]; the promo at 0:53 shows IK. Also [1:02-1:05] and 3:12.5.',
    )
    assert.deepEqual(cited, [31_000, 53_000, 62_000, 65_000, 192_500])
    const pick = chosen(
      pickOf({
        text: 'zoom there, on the hooves',
        terms: [],
        hits: [],
        starts,
        durationMs: 340_000,
        segments: [],
        state: {
          key: 'kQf7sUyjQ_o',
          window: { fromMs: 29_000, toMs: 60_000 },
          reply: 'The horse [0:31] and the promo [0:55].',
        },
      }),
    )
    assert.equal(pick.basis, 'cited times')
    assert.deepEqual(pick.window, { fromMs: 28_000, toMs: 63_000, hits: [] })
    assert.deepEqual(pick.cited, [31_000, 55_000])
    const bare = chosen(
      pickOf({
        text: 'the other one',
        terms: [],
        hits: [],
        starts,
        durationMs: 340_000,
        segments: [],
        state: { key: 'kQf7sUyjQ_o', window: { fromMs: 29_000, toMs: 60_000 }, reply: 'Sure.' },
      }),
    )
    assert.equal(bare.basis, 'last window')
    assert.deepEqual(bare.window, { fromMs: 29_000, toMs: 60_000, hits: [] })
  })

  it('picks nothing for a message about something else, or a first message that only posts a link', () => {
    assert.equal(
      pickOf({
        text: 'zoom there',
        terms: [],
        hits: [],
        starts,
        durationMs: 60_000,
        segments: [],
        state: null,
      }),
      null,
    )
    assert.equal(
      pickOf({
        text: 'https://youtu.be/x',
        terms: [],
        hits: [],
        starts,
        durationMs: 60_000,
        segments: [],
        state: { key: 'x', window: { fromMs: 0, toMs: 5 }, reply: '' },
      }),
      null,
    )
  })

  it('shows a freshly uploaded video whole, when its message has no words of its own', () => {
    const pick = pickOf({
      ...BASE,
      segments: [],
      text: '',
      terms: [],
      hits: [],
      upload: { title: 'clip.mp4' },
    })
    assert.equal(pick?.basis, 'upload')
    assert.deepEqual(pick?.window, { fromMs: 0, toMs: 60_000, hits: [] })
    assert.equal(
      pickOf({
        ...BASE,
        segments: [],
        text: 'the horse',
        terms: ['horse'],
        hits,
        upload: { title: 'clip.mp4' },
      })?.basis,
      'terms',
    )
    assert.equal(
      pickOf({ ...BASE, segments: [], text: 'the horse', terms: ['horse'], hits })?.basis,
      'terms',
    )
  })

  it('finds the video a chat uploaded from the block its message carries, before any watch', () => {
    assert.deepEqual(
      videoKeyOf('have a look', [
        {
          role: 'user',
          text: '<document name="a.txt" kind="text" size="1 KB" lines="2" path="/p"></document>\n\nsome notes',
        },
        { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
        {
          role: 'user',
          text: '<document name="clip.mp4" kind="video" size="1.8 MB" lines="1" path="/p" key="cdea8964d9b4b942" duration="0:20"></document>\n\nhave a look',
        },
      ]),
      'cdea8964d9b4b942',
    )
    assert.equal(videoKeyOf('hello', [{ role: 'user', text: 'nothing here' }]), null)
    assert.equal(videoKeyOf('have a look', [], ['abcdef0123456789']), 'abcdef0123456789')
  })

  it('spells out what was sent and why, in a line', () => {
    const pick = /** @type {Exclude<ReturnType<typeof pickOf>, null>} */ (
      pickOf({ ...BASE, text: "now the horse's hocks", segments: [] })
    )
    assert.equal(
      provenanceOf(pick, { frames: [25_000, 33_000], tiles: [10_000, 55_000], size: 'frame' }),
      '[retina] "now the horse\'s hocks" → terms: horse · sent 0:25–0:35 (frames at 0:25, 0:33) · also mentioned: 0:10, 0:55 (tiles)',
    )
    const skipped = /** @type {Exclude<ReturnType<typeof pickOf>, null>} */ (
      pickOf({ ...BASE, text: 'the horse', segments: SPONSOR })
    )
    assert.equal(
      provenanceOf(skipped, { frames: [25_000], tiles: [10_000], size: 'frame' }),
      '[retina] "the horse" → terms: horse · sent 0:25–0:35 (frames at 0:25) · also mentioned: 0:10 (tiles) · skipped: sponsor 0:50–0:58',
    )
    const cited = /** @type {Exclude<ReturnType<typeof pickOf>, null>} */ (
      pickOf({
        text: 'zoom there',
        terms: [],
        hits: [],
        starts,
        durationMs: 340_000,
        segments: [],
        state: {
          key: 'k',
          window: { fromMs: 29_000, toMs: 60_000 },
          reply: 'The horse [0:31] and the promo [0:55].',
        },
      })
    )
    assert.equal(
      provenanceOf(cited, { frames: [31_000, 55_000], tiles: [], size: 'tile' }),
      '[retina] "zoom there" → no terms of its own; the times you cited: 0:31, 0:55 · sent 0:28–1:03 (tiles at 0:31, 0:55)',
    )
  })

  it('sizes the pick by the chat’s context', () => {
    assert.deepEqual(budgetOf(12_000), { frames: 2, size: 'frame', tiles: 4 })
    assert.deepEqual(budgetOf(60_000), { frames: 4, size: 'frame', tiles: 6 })
    assert.deepEqual(budgetOf(250_000), { frames: 8, size: 'frame', tiles: 8 })
    assert.deepEqual(budgetOf(null), { frames: 4, size: 'frame', tiles: 6 })
  })
})

describe('the retina port', () => {
  /** @type {string[]} */
  const dirs = []
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  /** The watched video as the watch tool keeps it: the transcript above, a sponsor segment. */
  const WATCHED = {
    key: 'kQf7sUyjQ_o',
    id: 'kQf7sUyjQ_o',
    url: 'https://www.youtube.com/watch?v=kQf7sUyjQ_o',
    title: 'Horses',
    channel: 'Fireship',
    durationSeconds: 60,
    views: null,
    likes: null,
    publishedAt: null,
    description: '',
    live: false,
    fetchedAt: 1,
    source: 'youtube',
    tracks: [{ code: 'en', kind: 'manual', name: 'English' }],
    transcripts: { en: { kind: 'manual', name: 'English', cues: CUES } },
    storyboards: [],
    segments: [{ category: 'sponsor', startMs: 50_000, endMs: 58_000 }],
  }
  /** The video's local index, as far as the port reads it. */
  const MADE = /** @type {any} */ ({
    key: 'kQf7sUyjQ_o',
    url: WATCHED.url,
    title: 'Horses',
    source: {
      file: '/idx/kQf7sUyjQ_o/source.mp4',
      width: 854,
      height: 480,
      fps: 24,
      durationMs: 60_000,
    },
    shots: [],
    tiles: [],
    sheets: [],
    prosody: { pauses: [], loud: [], integrated: null },
    builtAt: 1,
    elapsedMs: 1,
  })
  /** A JPEG as far as the tests care, ending in a byte that says which moment it is. */
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const at = (/** @type {number} */ tMs) => Buffer.concat([JPEG, Buffer.from([tMs / 1000])])

  /**
   * Wire the port over fakes that remember what they were asked.
   *
   * @param {{ state?: import('../src/video-index.mjs').Status['state'], photos?: number }} [script]
   */
  const wired = async (script = {}) => {
    const root = await mkdtemp(join(tmpdir(), 'retina-'))
    dirs.push(root)
    const state = script.state ?? 'none'
    /** @type {string[]} */
    const asked = []
    const port = createRetina({
      root,
      gapMs: 10_000,
      watched: async (/** @type {string} */ key) => {
        asked.push(`watched:${key}`)
        if (key === 'abcdef0123456789')
          return {
            ...WATCHED,
            key,
            url: `upload:${key}${key}${key}${key}`,
            upload: { id: key, path: '/x', heard: 'ok', shots: 2, sheets: 1 },
          }
        return key === 'kQf7sUyjQ_o' ? WATCHED : null
      },
      index: {
        ensure: async (/** @type {{ key: string }} */ watched) => {
          asked.push(`ensure:${watched.key}`)
          return /** @type {any} */ (MADE)
        },
        status: async () => /** @type {import('../src/video-index.mjs').Status} */ ({ state }),
        get: async () => (state === 'ready' ? /** @type {any} */ (MADE) : null),
      },
      sheets: async (
        /** @type {string} */ key,
        /** @type {number} */ fromMs,
        /** @type {number} */ toMs,
      ) => {
        asked.push(`sheets:${key}:${fromMs}-${toMs}`)
        return [Buffer.concat([JPEG, Buffer.from('sheet')])]
      },
      frames: async (
        /** @type {any} */ made,
        /** @type {string} */ url,
        /** @type {import('../src/frame-tool.mjs').Look[]} */ looks,
      ) => {
        void url
        asked.push(`frames:${looks.map((look) => `${look.tMs}/${look.size}`).join('+')}`)
        return looks.map((look) => ({ jpeg: at(look.tMs), line: '', look, source: made.source }))
      },
      strip: async (/** @type {any} */ made, /** @type {number[]} */ moments) => {
        void made
        asked.push(`strip:${moments.join('+')}`)
        return Buffer.concat([JPEG, Buffer.from('strip')])
      },
    })
    return { root, port, asked }
  }

  /** The chat so far: the link was posted, watched, and the model replied citing 0:25. */
  const TRANSCRIPT = [
    { role: 'user', text: 'https://youtu.be/kQf7sUyjQ_o' },
    {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'c1',
          name: 'watch_video',
          args: { url: 'https://youtu.be/kQf7sUyjQ_o' },
        },
      ],
    },
    { role: 'assistant', content: [{ type: 'text', text: 'A video about horses [0:25].' }] },
  ]

  it('finds the video a chat last watched, and gives a model without eyes the lines that match', async () => {
    const { port, root, asked } = await wired()
    const seen = await port.pick({
      session: 's1',
      text: 'the horse',
      photos: 0,
      transcript: TRANSCRIPT,
      context: { tokens: 20_000, window: 200_000 },
      sees: false,
    })
    assert.deepEqual(asked, ['watched:kQf7sUyjQ_o'])
    assert.equal(seen?.images.length, 0)
    assert.equal(
      seen?.text,
      '[retina] "the horse" → terms: horse · sent 0:25–0:35 (nothing shown: this model cannot see images) · also mentioned: 0:10 (not shown) · skipped: sponsor 0:50–0:58\n' +
        "[0:10] Dario's real horse Calypso walks in the paddock.\n" +
        '[0:25] Sam Altman showed the Horse Tinder promo: the hooves planted.\n' +
        '[0:30] The animated horse was rigged to 28 bones with IK.\n' +
        '[0:55] And that is how the horse keeps its hocks planted. Sponsored by nobody.',
    )
    assert.deepEqual(await readdir(join(root, 'kQf7sUyjQ_o')), ['cues.sqlite'])
  })

  it('attaches sharp frames of the window and a strip of the other mentions once the video is indexed', async () => {
    const { port, asked } = await wired({ state: 'ready' })
    const seen = await port.pick({
      session: 's1',
      text: "now the horse's bones",
      photos: 0,
      transcript: TRANSCRIPT,
      context: { tokens: 60_000, window: 200_000 },
      sees: true,
    })
    assert.deepEqual(asked, [
      'watched:kQf7sUyjQ_o',
      'frames:25000/frame+30000/frame',
      'strip:10000',
    ])
    assert.deepEqual(
      seen?.images.map((image) => image.data),
      [
        at(25_000).toString('base64'),
        at(30_000).toString('base64'),
        Buffer.concat([JPEG, Buffer.from('strip')]).toString('base64'),
      ],
    )
    assert.equal(
      seen?.text,
      '[retina] "now the horse\'s bones" → terms: horse, bones · sent 0:25–0:35 (frames at 0:25, 0:30) · also mentioned: 0:10 (tiles) · skipped: sponsor 0:50–0:58',
    )
  })

  it('shows the storyboard sheets of the window meanwhile, and starts the indexing', async () => {
    const { port, asked } = await wired({ state: 'none' })
    const seen = await port.pick({
      session: 's1',
      text: 'the horse',
      photos: 0,
      transcript: TRANSCRIPT,
      context: { tokens: 60_000, window: 200_000 },
      sees: true,
    })
    assert.deepEqual(asked, [
      'watched:kQf7sUyjQ_o',
      'ensure:kQf7sUyjQ_o',
      'sheets:kQf7sUyjQ_o:25000-35000',
    ])
    assert.equal(seen?.images.length, 1)
    assert.equal(
      seen?.text,
      '[retina] "the horse" → terms: horse · sent 0:25–0:35 (storyboard sheets cover it; the video is being indexed locally for sharp frames) · also mentioned: 0:10 (not shown) · skipped: sponsor 0:50–0:58',
    )
  })

  it('does not promise sheets it could not get', async () => {
    const { port } = await wired({ state: 'none' })
    const root = await mkdtemp(join(tmpdir(), 'retina-'))
    dirs.push(root)
    const quiet = createRetina({
      root,
      watched: async () => WATCHED,
      index: {
        ensure: async () => /** @type {any} */ (MADE),
        status: async () =>
          /** @type {import('../src/video-index.mjs').Status} */ ({ state: 'none' }),
        get: async () => null,
      },
      sheets: async () => [],
      frames: async () => [],
      strip: async () => Buffer.alloc(0),
      gapMs: 10_000,
    })
    void port
    const seen = await quiet.pick({
      session: 's4',
      text: 'the horse',
      photos: 0,
      transcript: TRANSCRIPT,
      context: null,
      sees: true,
    })
    assert.equal(seen?.images.length, 0)
    assert.equal(
      seen?.text,
      '[retina] "the horse" → terms: horse · sent 0:25–0:35 (no picture shown: its sheets did not load, and the video is being indexed locally for sharp frames) · also mentioned: 0:10 (not shown) · skipped: sponsor 0:50–0:58',
    )
  })

  it('never crowds out the user’s photos', async () => {
    const { port, asked } = await wired({ state: 'ready' })
    const seen = await port.pick({
      session: 's1',
      text: 'the horse',
      photos: 9,
      transcript: TRANSCRIPT,
      context: { tokens: 250_000, window: 1_000_000 },
      sees: true,
    })
    assert.deepEqual(asked.slice(1), ['frames:25000/frame'])
    assert.deepEqual(
      seen?.images.map((image) => image.data),
      [at(25_000).toString('base64')],
    )
  })

  it('remembers the window per chat, so a follow-up without terms resolves to what was cited', async () => {
    const { port, asked } = await wired({ state: 'ready' })
    await port.pick({
      session: 's1',
      text: 'the horse',
      photos: 0,
      transcript: TRANSCRIPT,
      context: null,
      sees: true,
    })
    const later = await port.pick({
      session: 's1',
      text: 'zoom there',
      photos: 0,
      transcript: TRANSCRIPT,
      context: null,
      sees: true,
    })
    assert.match(later?.text ?? '', /the times you cited: 0:25/)
    assert.equal(asked.at(-1), 'frames:25000/frame')
    const elsewhere = await port.pick({
      session: 's2',
      text: 'zoom there',
      photos: 0,
      transcript: TRANSCRIPT,
      context: null,
      sees: true,
    })
    assert.equal(elsewhere, null)
  })

  it('shows a video uploaded with the message whole, as its shot sheets, without a watch in the chat', async () => {
    const { port, root, asked } = await wired({ state: 'ready' })
    const sheet = join(root, 'kQf7sUyjQ_o', 'sheets', '01.jpg')
    await mkdir(join(root, 'kQf7sUyjQ_o', 'sheets'), { recursive: true })
    await writeFile(sheet, at(42_000))
    MADE.sheets = [{ index: 0, tiles: [], file: sheet, fromMs: 0, toMs: 60_000 }]
    const seen = await port.pick({
      session: 's3',
      text: 'have a look',
      photos: 0,
      transcript: [],
      context: null,
      sees: true,
      uploads: ['abcdef0123456789'],
    })
    assert.deepEqual(asked, ['watched:abcdef0123456789'])
    assert.equal(seen?.images.length, 1)
    assert.equal(seen?.images[0]?.data, at(42_000).toString('base64'))
    assert.equal(
      seen?.text,
      '[retina] the uploaded video "Horses" → sent 0:00–1:00 (shot sheets 1 of 1)',
    )
  })
})
