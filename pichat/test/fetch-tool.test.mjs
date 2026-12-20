import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createFetchTool } from '../src/fetch-tool.mjs'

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
   * @param {Record<string, unknown>} [opts]
   */
  Integer: (opts) => ({ type: 'integer', ...opts }),
  /**
   * @param {{ optional?: boolean }} schema
   */
  Optional: (schema) => ({ ...schema, optional: true }),
}

/**
 * @typedef {import('../src/page-reader.mjs').Reading} Reading
 */

const ARTICLE = {
  title: 'The story',
  site: 'Metered',
  byline: 'Ada Lovelace',
  published: '2026-12-14T05:00:00.000Z',
  description: null,
  lang: 'en',
  free: null,
  body: 'First paragraph.\n\nSecond paragraph.',
  chars: 31,
  truncated: false,
}

/**
 * A reading as the page reader returns one.
 *
 * @param {Partial<Reading>} [changes]
 * @returns {Reading}
 */
const reading = (changes = {}) => ({
  url: 'https://metered.example/news/the-story',
  finalUrl: 'https://metered.example/news/the-story',
  status: 200,
  route: 'direct',
  verdict: 'ok',
  kind: 'html',
  notes: [],
  why: [],
  article: ARTICLE,
  text: '',
  saved: null,
  failure: null,
  plan: {
    userAgent: null,
    referer: null,
    headers: {},
    cookies: 'none',
    dropCookies: [],
    holdCookies: null,
    listed: true,
    noFix: false,
    site: 'Metered',
  },
  ...changes,
})

/**
 * The tool over a reader that answers `result`, recording what it was asked.
 *
 * @param {Reading} result
 */
const tool = (result) => {
  /** @type {{ url: string, options: { maxChars?: number } | undefined }[]} */
  const asked = []
  const fetch = createFetchTool({
    type,
    reader: {
      read: async (url, options) => {
        asked.push({ url, options })
        return result
      },
    },
  })
  return { fetch, asked }
}

/** @typedef {Awaited<ReturnType<ReturnType<typeof tool>['fetch']['execute']>>} Result */

describe('the fetch tool', () => {
  it('is named fetch and tells the model what it does', () => {
    const { fetch } = tool(reading())
    assert.equal(fetch.name, 'fetch')
    assert.match(fetch.description, /[Pp]aywall/)
    assert.ok(
      fetch.promptGuidelines.some((line) => /\bfetch\b/.test(line) && /curl|wget|bash/.test(line)),
    )
    assert.deepEqual(/** @type {{ required: string[] }} */ (fetch.parameters).required, ['url'])
  })

  it('returns the article as markdown under a header with its source and route', async () => {
    const { fetch, asked } = tool(reading())
    const result = await fetch.execute(
      '1',
      { url: 'https://metered.example/news/the-story' },
      undefined,
      undefined,
      {},
    )
    assert.match(result.content[0]?.text ?? '', /^# The story\n/)
    assert.match(
      result.content[0]?.text ?? '',
      /Site: Metered · By Ada Lovelace · Published 2026-12-14\n/,
    )
    assert.match(
      result.content[0]?.text ?? '',
      /URL: https:\/\/metered\.example\/news\/the-story\n/,
    )
    assert.match(result.content[0]?.text ?? '', /Read: directly from the site\n/)
    assert.ok(result.content[0]?.text.endsWith('First paragraph.\n\nSecond paragraph.'))
    assert.equal(result.isError, undefined)
    assert.deepEqual(result.details, {
      url: 'https://metered.example/news/the-story',
      finalUrl: 'https://metered.example/news/the-story',
      status: 200,
      route: 'direct',
      verdict: 'ok',
      kind: 'html',
      title: 'The story',
      chars: 31,
      saved: null,
    })
    assert.deepEqual(asked, [
      { url: 'https://metered.example/news/the-story', options: { maxChars: 20_000 } },
    ])
  })

  it('says when the text came from an archive, and when it was saved', async () => {
    const { fetch } = tool(
      reading({
        route: 'archive.today',
        saved: '2026-12-14T04:45:33Z',
        notes: ['the live page shows its free part: only 150 characters are shown'],
      }),
    )
    const text = (
      await fetch.execute(
        '1',
        { url: 'https://metered.example/news/the-story' },
        undefined,
        undefined,
        {},
      )
    ).content[0]?.text
    assert.match(text ?? '', /Read: from archive\.today, saved 2026-12-14 04:45 UTC\n/)
    assert.match(
      text ?? '',
      /Note: the live page shows its free part: only 150 characters are shown\n/,
    )
    const wayback = tool(reading({ route: 'wayback', saved: '2025-12-25T12:00:00Z' })).fetch
    assert.match(
      (
        await wayback.execute(
          '1',
          { url: 'https://metered.example/news/the-story' },
          undefined,
          undefined,
          {},
        )
      ).content[0]?.text ?? '',
      /Read: from the Wayback Machine, saved 2025-12-25 12:00 UTC\n/,
    )
    const agent = tool(reading({ route: 'agent' })).fetch
    assert.match(
      (
        await agent.execute(
          '1',
          { url: 'https://metered.example/news/the-story' },
          undefined,
          undefined,
          {},
        )
      ).content[0]?.text ?? '',
      /Read: with its own name\n/,
    )
    const amp = tool(reading({ route: 'amp' })).fetch
    assert.match(
      (
        await amp.execute(
          '1',
          { url: 'https://metered.example/news/the-story' },
          undefined,
          undefined,
          {},
        )
      ).content[0]?.text ?? '',
      /Read: from the page’s AMP version\n/,
    )
  })

  it('tells the model plainly when the page is still paywalled, and still gives the free part', async () => {
    const { fetch } = tool(
      reading({
        verdict: 'paywalled',
        why: ['the text ends with a subscription prompt'],
        notes: ['no archive holds a copy'],
      }),
    )
    const result = await fetch.execute(
      '1',
      { url: 'https://metered.example/news/the-story' },
      undefined,
      undefined,
      {},
    )
    const text = result.content[0]?.text ?? ''
    assert.equal(result.isError, undefined)
    assert.match(text, /Read: directly from the site\nNote: no archive holds a copy\n/)
    assert.match(
      text,
      /Paywalled: the text ends with a subscription prompt — what follows may be only the free part of the article; tell the user, no full copy could be read\.\n/,
    )
    assert.ok(text.endsWith('First paragraph.\n\nSecond paragraph.'))
    assert.equal(result.details.verdict, 'paywalled')
  })

  it('notes where a redirect led and a cut-off body', async () => {
    const { fetch } = tool(
      reading({
        finalUrl: 'https://metered.example/news/the-story-2',
        article: { ...ARTICLE, truncated: true, chars: 90_000 },
      }),
    )
    const text =
      (
        await fetch.execute(
          '1',
          { url: 'https://metered.example/news/the-story' },
          undefined,
          undefined,
          {},
        )
      ).content[0]?.text ?? ''
    assert.match(
      text,
      /URL: https:\/\/metered\.example\/news\/the-story-2 \(redirected from https:\/\/metered\.example\/news\/the-story\)\n/,
    )
    assert.match(
      text,
      /Note: cut at 20,000 characters of a 90,000-character article; call fetch with a larger maxChars for the rest\.\n/,
    )
  })

  it('reports a blocked or failed page as an error with the reason', async () => {
    const verdicts = /** @type {const} */ (['blocked', 'failed'])
    for (const verdict of verdicts) {
      const { fetch } = tool(
        reading({
          verdict,
          article: null,
          route: null,
          kind: null,
          failure: 'The site refused the request (HTTP 403) and no archive holds a copy.',
          notes: ['the site answered HTTP 403'],
        }),
      )
      const result = await fetch.execute(
        '1',
        { url: 'https://metered.example/news/the-story' },
        undefined,
        undefined,
        {},
      )
      assert.equal(result.isError, true)
      assert.equal(
        result.content[0]?.text,
        'Could not read https://metered.example/news/the-story: The site refused the request (HTTP 403) and no archive holds a copy.\nOn the way: the site answered HTTP 403',
      )
    }
  })

  it('says why nothing was read, and what was tried, when the site could not be reached', async () => {
    const { fetch } = tool(
      reading({
        verdict: 'failed',
        article: null,
        route: null,
        kind: null,
        status: null,
        failure: 'Nothing was read.',
        notes: ['the site could not be reached (redirect count exceeded)'],
      }),
    )
    const result = await fetch.execute(
      '1',
      { url: 'https://metered.example/news/the-story' },
      undefined,
      undefined,
      {},
    )
    assert.equal(result.isError, true)
    assert.equal(
      result.content[0]?.text,
      'Could not read https://metered.example/news/the-story: Nothing was read.\nOn the way: the site could not be reached (redirect count exceeded)',
    )
  })

  it('renders text, JSON and PDF as they are, without a header', async () => {
    const url = 'https://metered.example/x'
    const json = tool(reading({ kind: 'json', article: null, text: '{\n  "a": 1\n}' })).fetch
    assert.equal(
      (await json.execute('1', { url }, undefined, undefined, {})).content[0]?.text,
      '{\n  "a": 1\n}',
    )
    const text = tool(reading({ kind: 'text', article: null, text: 'just words' })).fetch
    assert.equal(
      (await text.execute('1', { url }, undefined, undefined, {})).content[0]?.text,
      'just words',
    )
    const pdf = tool(
      reading({ kind: 'pdf', article: null, text: '--- page 1 of 1 ---\npage one' }),
    ).fetch
    assert.equal(
      (await pdf.execute('1', { url }, undefined, undefined, {})).content[0]?.text,
      '--- page 1 of 1 ---\npage one',
    )
  })

  it('passes the character limit through, within bounds', async () => {
    const { fetch, asked } = tool(reading())
    await fetch.execute(
      '1',
      { url: 'https://a.example/', maxChars: 60_000 },
      undefined,
      undefined,
      {},
    )
    assert.equal(asked[0]?.options?.maxChars, 60_000)
    await fetch.execute('1', { url: 'https://a.example/', maxChars: 5 }, undefined, undefined, {})
    await fetch.execute(
      '1',
      { url: 'https://a.example/', maxChars: 'lots' },
      undefined,
      undefined,
      {},
    )
    await fetch.execute(
      '1',
      { url: 'https://a.example/', maxChars: 10_000_000 },
      undefined,
      undefined,
      {},
    )
    assert.deepEqual(
      asked.slice(1).map((each) => each.options?.maxChars),
      [1_000, 20_000, 100_000],
    )
  })

  it('refuses an empty or missing address without reading', async () => {
    const { fetch, asked } = tool(reading())
    for (const params of [{}, { url: '   ' }, { url: 42 }]) {
      const result = await fetch.execute('1', params, undefined, undefined, {})
      assert.equal(result.isError, true)
      assert.match(result.content[0]?.text ?? '', /fetch needs the page's address in `url`/)
    }
    assert.equal(asked.length, 0)
  })

  it('stops when the run is aborted', async () => {
    const { fetch, asked } = tool(reading())
    const controller = new AbortController()
    controller.abort()
    const result = await fetch.execute(
      '1',
      { url: 'https://a.example/' },
      controller.signal,
      undefined,
      {},
    )
    assert.equal(result.isError, true)
    assert.match(result.content[0]?.text ?? '', /aborted/)
    assert.equal(asked.length, 0)
  })
})
