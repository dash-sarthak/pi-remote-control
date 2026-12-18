import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createArchives } from '../src/archives.mjs'
import { BOTS, GOOGLE } from '../src/bpc.mjs'
import { BROWSER_AGENT } from '../src/http.mjs'
import { createPageReader } from '../src/page-reader.mjs'

const URL_ = 'https://metered.example/news/the-story'

/**
 * Paragraphs long enough for the scorer, `count` of them.
 *
 * @param {number} count
 * @param {string} [seed]
 */
const prose = (count, seed = 'Paragraph') =>
  Array.from(
    { length: count },
    (_, i) =>
      `<p>${seed} ${i + 1}: rents have risen for nine straight years, according to the survey, which covered forty cities, and analysts expect the trend to continue as supply lags demand.</p>`,
  ).join('')

/**
 * A page with the whole article.
 *
 * @param {number} count
 * @param {string} [seed]
 */
const whole = (count, seed) =>
  `<html><head><title>The story</title></head><body><nav><a href="/">Home</a></nav><article><h1>The story</h1>${prose(count, seed)}</article><footer><p>© Metered</p></footer></body></html>`

/** A page with its free part only, behind a paywall vendor's script. */
const FREE_PART = `<html><head><title>The story</title><script src="https://cdn.tinypass.com/x/tinypass.min.js"></script></head><body><article><h1>The story</h1><p>Paragraph free: the government said on Tuesday that rents have risen for nine straight years, according to a survey of forty cities.</p><p>Subscribe to continue reading.</p></article></body></html>`

/**
 * archive.today's page around a saved copy.
 *
 * @param {string} saved
 */
const archived = (saved) =>
  `<html><head><title>The story</title></head><body><div>archived 14 Dec 2026 04:45:33 UTC archive.today webpage capture Saved from history</div><div id="CONTENT" style="width:1024px"><article>${saved}<p><a href="/next">What comes next</a></p></article></div></body></html>`

const SNAPSHOT = `https://archive.ph/20261214044533/${URL_}`
const AVAILABLE = `https://archive.org/wayback/available?url=${encodeURIComponent(URL_)}`
const WAYBACK = `https://web.archive.org/web/20261212203224id_/${URL_}`

/**
 * A fetch that answers from a script and follows redirects the way the real
 * one does, reporting the address it landed on.
 *
 * @param {(url: string, headers: Headers, init: RequestInit) => Response | Promise<Response | undefined> | undefined} handler
 */
const serving = (handler) => {
  /** @type {{ url: string, headers: Record<string, string> }[]} */
  const asked = []
  const fetch = async (/** @type {string} */ url, /** @type {RequestInit} */ init = {}) => {
    const headers = new Headers(init.headers)
    asked.push({ url, headers: Object.fromEntries(headers) })
    /** @param {string} target */
    const answer = async (target) => {
      const got = await handler(target, new Headers(init.headers), init)
      if (got === undefined) return new Response('no route', { status: 404 })
      if (got.headers.has('content-type')) return got
      const headers = Object.fromEntries(got.headers)
      return new Response(got.body, {
        status: got.status,
        headers: { ...headers, 'content-type': 'text/html' },
      })
    }
    let response = await answer(url)
    let final = url
    for (let hops = 0; response.status >= 300 && response.status < 400 && hops < 5; hops++) {
      if ((init.redirect ?? 'follow') === 'manual') break
      const location = response.headers.get('location')
      if (location === null) break
      final = location
      response = await answer(location)
    }
    Object.defineProperty(response, 'url', { value: final, configurable: true })
    return response
  }
  return { fetch, asked }
}

/**
 * @typedef {import('../src/bpc.mjs').BpcIndex} BpcIndex
 */

/**
 * Rules naming `entries`, nothing else.
 *
 * @param {[string, { site: string, rule: Record<string, any> }][]} entries
 * @returns {BpcIndex}
 */
const rules = (entries) => ({ rules: new Map(entries), noFix: new Set(), source: null })

const LISTED = rules([['metered.example', { site: 'Metered', rule: { allow_cookies: 1 } }]])
const DROPPING = rules([
  ['metered.example', { site: 'Metered', rule: { remove_cookies_select_drop: ['pw_session'] } }],
])
const INSIDER = rules([
  ['insider.example', { site: 'Insider', rule: { allow_cookies: 1, useragent: 'googlebot' } }],
])
const NONE = rules([])

/**
 * The reader over a fetch, with the archives over the same fetch.
 *
 * @param {ReturnType<typeof serving>} served
 * @param {BpcIndex} [index]
 * @param {Partial<Parameters<typeof createPageReader>[0]>} [extra]
 */
const reader = (served, index = NONE, extra = {}) =>
  createPageReader({
    fetch: served.fetch,
    rules: index,
    archives: createArchives({ fetch: served.fetch }),
    pdf: async () => ({ status: 'missing' }),
    tmp: join(tmpdir(), 'pichat-reader-test'),
    ...extra,
  })

describe('page reader', () => {
  it('reads a public page directly, as a browser would ask', async () => {
    const served = serving((url) => (url === URL_ ? new Response(whole(6)) : undefined))
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'direct')
    assert.equal(read.kind, 'html')
    assert.equal(read.status, 200)
    assert.equal(read.finalUrl, URL_)
    assert.equal(read.article?.title, 'The story')
    assert.equal(read.article?.body.split('\n\n').length, 6)
    assert.equal(served.asked[0]?.headers['user-agent'], BROWSER_AGENT)
    assert.equal(served.asked.length, 1)
  })

  it('reports where the site’s redirects led', async () => {
    const moved = 'https://metered.example/news/the-story-2'
    const served = serving((url) => {
      if (url === URL_) return new Response(null, { status: 301, headers: { location: moved } })
      if (url === moved) return new Response(whole(4))
      return undefined
    })
    assert.equal((await reader(served).read(URL_)).finalUrl, moved)
  })

  it('shapes the request as the site’s rule says', async () => {
    const url = 'https://www.insider.example/feature'
    const served = serving((_url, headers) =>
      headers.get('user-agent') === BOTS.googlebot
        ? new Response(whole(5))
        : new Response(FREE_PART),
    )
    const read = await reader(served, INSIDER).read(url)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'direct')
    assert.equal(served.asked[0]?.headers['user-agent'], BOTS.googlebot)
    assert.equal(served.asked[0]?.headers['referer'], GOOGLE)
  })

  it('tries Googlebot when the site refuses a plain request', async () => {
    const served = serving((_url, headers) =>
      headers.get('user-agent') === BOTS.googlebot
        ? new Response(whole(5))
        : new Response('no', { status: 403 }),
    )
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'googlebot')
    assert.equal(served.asked.length, 2)
    assert.ok(read.notes.some((note) => /HTTP 403/.test(note)))
    assert.ok(read.notes.some((note) => /googlebot/i.test(note)))
  })

  it('introduces itself by name when the site refuses browsers and crawlers alike', async () => {
    const served = serving((_url, headers) => {
      const agent = headers.get('user-agent') ?? ''
      if (agent.startsWith('pichat-fetch/')) return new Response(whole(5, 'Honest'))
      if (agent === BOTS.googlebot) return new Response('no', { status: 403 })
      return new Response('slow down', { status: 429 })
    })
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'agent')
    assert.ok(read.article?.body.includes('Honest'))
    assert.equal(served.asked.length, 3)
    assert.ok(
      read.notes.some((note) => /429/.test(note)) &&
        read.notes.some((note) => /its own name/.test(note)),
    )
  })

  it('retries with the cookies the site set when its rule keeps cookies', async () => {
    const served = serving((_url, headers) => {
      if ((headers.get('cookie') ?? '').includes('meter=ok')) {
        return new Response(whole(6, 'Unlocked'))
      }
      return new Response(FREE_PART, {
        headers: [
          ['set-cookie', 'meter=ok; Path=/'],
          ['set-cookie', 'junk=1; Path=/; Max-Age=0'],
          ['set-cookie', 'other=1; Domain=elsewhere.example; Path=/'],
        ],
      })
    })
    const read = await reader(served, LISTED).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'cookies')
    assert.ok(read.article?.body.includes('Unlocked'))
    const withCookies = served.asked.filter((each) => each.headers['cookie'] !== undefined)
    assert.deepEqual(
      withCookies.map((each) => each.headers['cookie']),
      ['meter=ok'],
    )
  })

  it('drops the cookies the rule names', async () => {
    const served = serving((_url, headers) => {
      const cookie = headers.get('cookie') ?? ''
      if (cookie.includes('meter=ok') && !cookie.includes('pw_session'))
        return new Response(whole(6))
      return new Response(FREE_PART, {
        headers: [
          ['set-cookie', 'pw_session=x; Path=/'],
          ['set-cookie', 'meter=ok; Path=/'],
        ],
      })
    })
    const read = await reader(served, DROPPING).read(URL_)
    assert.equal(read.route, 'cookies')
    assert.deepEqual(
      served.asked
        .filter((each) => each.headers['cookie'] !== undefined)
        .map((each) => each.headers['cookie']),
      ['meter=ok'],
    )
  })

  it('reads an archive.today copy when the live page shows only its free part', async () => {
    const served = serving((url) => {
      if (url === URL_) return new Response(FREE_PART)
      if (url === `https://archive.ph/newest/${URL_}`) {
        return new Response(null, { status: 302, headers: { location: SNAPSHOT } })
      }
      if (url === SNAPSHOT) return new Response(archived(prose(7, 'Archived')))
      return undefined
    })
    const read = await reader(served, LISTED).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'archive.today')
    assert.equal(read.saved, '2026-12-14T04:45:33Z')
    assert.ok(read.article?.body.includes('Archived 7'))
    assert.ok(!read.article?.body.includes('webpage capture'))
    assert.ok(read.article?.body.includes('[What comes next](https://metered.example/next)'))
    assert.ok(read.notes.some((note) => /archive\.today/.test(note)))
  })

  it('falls back to the Wayback Machine when archive.today has no copy', async () => {
    const served = serving((url) => {
      if (url === URL_) return new Response(FREE_PART)
      if (url === `https://archive.ph/newest/${URL_}`) return new Response('<form>save</form>')
      if (url === AVAILABLE) {
        return Response.json({
          archived_snapshots: {
            closest: { status: '200', available: true, url: 'x', timestamp: '20261212203224' },
          },
        })
      }
      if (url === WAYBACK) return new Response(whole(5, 'Wayback'))
      return undefined
    })
    const read = await reader(served, LISTED).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'wayback')
    assert.equal(read.saved, '2026-12-12T20:32:24Z')
    assert.ok(read.article?.body.includes('Wayback'))
  })

  it('keeps the live text when the archive copy is no longer', async () => {
    const served = serving((url) => {
      if (url === URL_) return new Response(FREE_PART)
      if (url === `https://archive.ph/newest/${URL_}`) {
        return new Response(null, { status: 302, headers: { location: SNAPSHOT } })
      }
      if (url === SNAPSHOT) return new Response(archived('<p>Short.</p>'))
      return undefined
    })
    const read = await reader(served, LISTED).read(URL_)
    assert.equal(read.route, 'direct')
    assert.equal(read.verdict, 'paywalled')
  })

  it('does not take an archived challenge page for a copy', async () => {
    const saved = `<html><head><title>Paywall | Wikipedia</title></head><body>archived 19 Feb 2026 archive.today webpage capture<div id="CONTENT"><div><h1>Attention Required!</h1><p>What can I do to prevent this in the future? If you are on a personal connection, like at home, you can run an anti-virus scan on your device.</p></div></div></body></html>`
    const served = serving((url) => {
      if (url === URL_) return new Response('slow down', { status: 429 })
      if (url === `https://archive.ph/newest/${URL_}`) {
        return new Response(null, { status: 302, headers: { location: SNAPSHOT } })
      }
      if (url === SNAPSHOT) return new Response(saved)
      return undefined
    })
    const read = await reader(served, LISTED).read(URL_)
    assert.equal(read.verdict, 'blocked')
    assert.equal(read.article, null)
    assert.ok(read.failure !== null && /429/.test(read.failure))
  })

  it('says the page is paywalled when nothing gets past it, and still gives the free part', async () => {
    const served = serving((url) => {
      if (url === URL_) return new Response(FREE_PART)
      if (url === `https://archive.ph/newest/${URL_}`) return new Response('<form>save</form>')
      if (url === AVAILABLE) return Response.json({ archived_snapshots: {} })
      return undefined
    })
    const read = await reader(served, LISTED).read(URL_)
    assert.equal(read.verdict, 'paywalled')
    assert.equal(read.route, 'direct')
    assert.ok(read.article?.body.includes('Paragraph free'))
    assert.ok(read.why.some((reason) => /subscription prompt/.test(reason)))
    assert.ok(read.notes.includes('no archive holds a copy'))
    assert.ok(
      read.notes.every((note) => !/free part/.test(note)),
      'the reasons are said once, in why',
    )
  })

  it('calls a page paywalled when the page itself declares the article paid', async () => {
    const declared = `<html><head><title>The story</title><script type="application/ld+json">{"@type":"NewsArticle","headline":"The story","isAccessibleForFree":false}</script></head><body class="art articlepaywall pw-long"><article><h1>The story</h1>${prose(8)}</article></body></html>`
    const served = serving((url) => {
      if (url === URL_) return new Response(declared)
      if (url === `https://archive.ph/newest/${URL_}`) return new Response('<form>save</form>')
      if (url === AVAILABLE) return Response.json({ archived_snapshots: {} })
      return undefined
    })
    const read = await reader(served, NONE).read(URL_)
    assert.equal(read.verdict, 'paywalled')
    assert.deepEqual(read.why, ['the page declares the article paid', 'the page runs a paywall'])
  })

  it('reads the page’s AMP version when the site truncates the article', async () => {
    const amp = 'https://metered.example/news/the-story/amp/'
    const truncated = `<html><head><title>The story</title><link rel="amphtml" href="${amp}"><script type="application/ld+json">{"@type":"NewsArticle","headline":"The story","isAccessibleForFree":false}</script></head><body><article><h1>The story</h1>${prose(8, 'Free part')}</article></body></html>`
    const served = serving((url) => {
      if (url === URL_) return new Response(truncated)
      if (url === amp) return new Response(whole(12, 'AMP'))
      return undefined
    })
    const read = await reader(served, NONE).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.route, 'amp')
    assert.ok(read.article?.body.includes('AMP 12'))
    assert.deepEqual(
      served.asked.map((each) => each.url),
      [URL_, amp],
    )
    assert.ok(read.notes.some((note) => /AMP/.test(note)))
  })

  it('leaves the AMP version alone when the page is whole', async () => {
    const amp = 'https://metered.example/news/the-story/amp/'
    const wholePage = `<html><head><title>The story</title><link rel="amphtml" href="${amp}"></head><body><article><h1>The story</h1>${prose(10)}</article></body></html>`
    const served = serving((url) => (url === URL_ ? new Response(wholePage) : undefined))
    const read = await reader(served, NONE).read(URL_)
    assert.equal(read.route, 'direct')
    assert.equal(served.asked.length, 1)
  })

  it('does not call a short page paywalled unless the site is known for it', async () => {
    const brief =
      '<html><head><title>Brief</title></head><body><article><p>A brief note about rents rising again this year, according to the city survey of forty cities.</p></article></body></html>'
    const served = serving((url) => (url === URL_ ? new Response(brief) : undefined))
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.equal(read.notes.length, 0)
  })

  it('does not call a whole article paywalled for ending with a subscription appeal', async () => {
    const appeal =
      '<p><em>So now we have a request. For as little as $6 a month you can help support our quality journalism while enjoying an ad-free experience. Already a member? Sign in to stop seeing this</em></p>'
    const served = serving((url) =>
      url === URL_
        ? new Response(whole(24).replace('</article>', `${appeal}</article>`))
        : undefined,
    )
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.ok(read.article?.body.includes('Paragraph 24'))
    assert.equal(served.asked.length, 1, 'a whole article sends the reader to no archive')
  })

  it('does not take Cloudflare’s script detection on a real page for a challenge', async () => {
    const brief =
      '<html><head><title>Brief</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js" defer></script></head><body><article><p>A brief note about rents rising again this year, according to the city survey of forty cities.</p></article></body></html>'
    const served = serving((url) => (url === URL_ ? new Response(brief) : undefined))
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'ok')
    assert.ok(read.article?.body.includes('A brief note'))
  })

  it('asks as Googlebot from a Google address, as BPC does', async () => {
    const refused = (/** @type {string} */ _url, /** @type {Headers} */ headers) =>
      headers.get('user-agent') === BOTS.googlebot
        ? new Response(whole(5))
        : new Response('no', { status: 403 })
    const byRule = serving(refused)
    assert.equal(
      (await reader(byRule, INSIDER).read('https://www.insider.example/feature')).verdict,
      'ok',
    )
    assert.equal(byRule.asked[0]?.headers['x-forwarded-for'], '66.249.66.1')
    const byFallback = serving(refused)
    assert.equal((await reader(byFallback, NONE).read(URL_)).verdict, 'ok')
    assert.equal(byFallback.asked[0]?.headers['x-forwarded-for'], undefined)
    assert.equal(byFallback.asked[1]?.headers['x-forwarded-for'], '66.249.66.1')
  })

  it('reports a site that refuses every request as blocked', async () => {
    const served = serving((url) => {
      if (url === URL_) return new Response('Just a moment...', { status: 403 })
      if (url === `https://archive.ph/newest/${URL_}`) return new Response('<form>save</form>')
      if (url === AVAILABLE) return Response.json({ archived_snapshots: {} })
      return undefined
    })
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'blocked')
    assert.equal(read.article, null)
    assert.ok(read.failure !== null && /403/.test(read.failure))
  })

  it('reads a page that is not HTML as its text', async () => {
    const json = serving(
      () => new Response('{"b":2,"a":1}', { headers: { 'content-type': 'application/json' } }),
    )
    const data = await reader(json).read('https://api.example.com/stats')
    assert.equal(data.kind, 'json')
    assert.equal(data.verdict, 'ok')
    assert.equal(data.text, '{\n  "b": 2,\n  "a": 1\n}')
    const plain = serving(
      () => new Response('just words', { headers: { 'content-type': 'text/plain' } }),
    )
    assert.equal((await reader(plain).read('https://example.com/a.txt')).text, 'just words')
  })

  it('reads a PDF through pdftotext', async () => {
    const served = serving(
      () => new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } }),
    )
    /** @type {string[]} */
    const written = []
    const dir = join(tmpdir(), 'pichat-reader-test')
    const read = await reader(served, NONE, {
      tmp: dir,
      pdf: async (path) => {
        written.push(path)
        return {
          status: 'ok',
          text: 'page one has enough words on it\fpage two has some as well\f',
        }
      },
    }).read('https://example.com/paper.pdf')
    assert.equal(read.kind, 'pdf')
    assert.equal(read.verdict, 'ok')
    assert.match(read.text, /--- page 1 of 2 ---\npage one has enough/)
    assert.equal(written.length, 1)
    assert.ok((written[0] ?? '').startsWith(dir) && written[0]?.endsWith('.pdf'))
  })

  it('says when pdftotext is missing', async () => {
    const served = serving(
      () => new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } }),
    )
    const read = await reader(served).read('https://example.com/paper.pdf')
    assert.equal(read.verdict, 'failed')
    assert.ok(read.failure !== null && /install/i.test(read.failure))
  })

  it('refuses anything but http and https', async () => {
    const served = serving(() => new Response('no'))
    for (const url of ['ftp://example.com/a', 'file:///etc/passwd', 'example.com/a']) {
      const read = await reader(served).read(url)
      assert.equal(read.verdict, 'failed')
      assert.match(read.failure ?? '', /http/i)
    }
    assert.equal(served.asked.length, 0)
  })

  it('reports a page that does not exist', async () => {
    const served = serving((url) => {
      if (url === `https://archive.ph/newest/${URL_}`) return new Response('none', { status: 404 })
      if (url === AVAILABLE) return Response.json({ archived_snapshots: {} })
      return new Response('gone', { status: 404 })
    })
    const read = await reader(served).read(URL_)
    assert.equal(read.verdict, 'failed')
    assert.equal(read.status, 404)
    assert.ok(read.failure !== null && /404/.test(read.failure))
  })

  it('stops at its budget', async () => {
    const served = serving(
      () =>
        new Response(
          new ReadableStream({
            start() {},
          }),
        ),
    )
    const read = await reader(served, NONE, { budgetMs: 100 }).read(URL_)
    assert.equal(read.verdict, 'failed')
    assert.ok(read.failure !== null && /timed out/i.test(read.failure))
  })

  it('stops when the caller aborts', async () => {
    const controller = new AbortController()
    const served = serving(() => {
      setTimeout(() => controller.abort(), 5)
      return new Response(new ReadableStream({ start() {} }))
    })
    const read = await reader(served).read(URL_, { signal: controller.signal })
    assert.equal(read.verdict, 'failed')
    assert.ok(read.failure !== null && /abort/i.test(read.failure))
  })
})
