import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { VideoError } from '../src/youtube.mjs'
import { createSponsorBlock, segmentLabel } from '../src/sponsorblock.mjs'

/**
 * SponsorBlock as the tests need it: answers each request from `replies`
 * in order — a reply to return, or an error to throw — remembering what
 * was asked.
 *
 * @param {Array<Error | (() => { status: number, text: () => Promise<string> })>} replies
 */
const fakeService = (replies) => {
  /** @type {string[]} */
  const urls = []
  /** @type {import('../src/sponsorblock.mjs').Fetcher} */
  const fetch = async (url) => {
    urls.push(url)
    const next = replies.shift()
    if (next === undefined) throw new TypeError('fetch failed')
    if (next instanceof Error) throw next
    return next()
  }
  const clock = { now: () => 0, sleep: async () => {} }
  return { urls, fetch, clock }
}

/** The answer SponsorBlock gave for the test video, with a mute thrown in. */
const ANSWER = JSON.stringify([
  {
    segment: [277.6, 335.2],
    category: 'sponsor',
    actionType: 'skip',
    UUID: 'c1',
    videoDuration: 340.17,
  },
  {
    segment: [62.2, 65.8],
    category: 'intro',
    actionType: 'skip',
    UUID: 'c2',
    videoDuration: 340.17,
  },
  { segment: [10, 12], category: 'sponsor', actionType: 'mute', UUID: 'c3' },
])

describe('sponsorblock', () => {
  it('asks for the skip segments of a video, in the categories that interrupt it', async () => {
    const service = fakeService([() => ({ status: 200, text: async () => ANSWER })])
    const segments = await createSponsorBlock({ ...service, sleep: service.clock.sleep }).segments(
      'kQf7sUyjQ_o',
    )
    const [url] = service.urls
    assert.ok(url !== undefined)
    const asked = new URL(url)
    assert.equal(asked.origin + asked.pathname, 'https://sponsor.ajay.app/api/skipSegments')
    assert.equal(asked.searchParams.get('videoID'), 'kQf7sUyjQ_o')
    assert.deepEqual(JSON.parse(asked.searchParams.get('categories') ?? '[]'), [
      'sponsor',
      'intro',
      'outro',
      'selfpromo',
      'preview',
      'interaction',
      'music_offtopic',
      'filler',
    ])
    assert.deepEqual(segments, [
      { category: 'intro', startMs: 62_200, endMs: 65_800 },
      { category: 'sponsor', startMs: 277_600, endMs: 335_200 },
    ])
  })

  it('names each category as a person reads it', () => {
    assert.equal(segmentLabel('sponsor'), 'Sponsor')
    assert.equal(segmentLabel('selfpromo'), 'Self-promotion')
    assert.equal(segmentLabel('music_offtopic'), 'Non-music')
    assert.equal(segmentLabel('something-new'), 'something-new')
  })

  it('says the service failed, for the caller to shrug off', async () => {
    const down = fakeService([new TypeError('fetch failed'), new TypeError('fetch failed')])
    await assert.rejects(
      createSponsorBlock({ ...down, sleep: down.clock.sleep }).segments('kQf7sUyjQ_o'),
      (/** @type {unknown} */ error) =>
        error instanceof VideoError &&
        error.code === 'network' &&
        /did not answer/.test(error.message),
    )
    const broken = fakeService([() => ({ status: 200, text: async () => '<html>nope</html>' })])
    await assert.rejects(
      createSponsorBlock({ ...broken, sleep: broken.clock.sleep }).segments('kQf7sUyjQ_o'),
      (/** @type {unknown} */ error) =>
        error instanceof VideoError && /not JSON/.test(error.message),
    )
    const empty = fakeService([() => ({ status: 200, text: async () => '[]' })])
    assert.deepEqual(
      await createSponsorBlock({ ...empty, sleep: empty.clock.sleep }).segments('kQf7sUyjQ_o'),
      [],
    )
  })
})
