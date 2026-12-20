import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createArchives } from '../src/archives.mjs'

const ARTICLE = 'https://www.ft.com/content/2c8f0854-29f2-4970-a6c3-2870a58c8722'

/**
 * A fetch that answers from a script and follows redirects the way the real
 * one does unless told not to.
 *
 * @param {(url: string, headers: Headers, init: RequestInit) => Response | Promise<Response | undefined> | undefined} handler
 */
const serving = (handler) => {
  /** @type {{ url: string, headers: Record<string, string>, redirect: string }[]} */
  const asked = []
  const fetch = async (/** @type {string} */ url, /** @type {RequestInit} */ init = {}) => {
    const headers = new Headers(init.headers)
    asked.push({ url, headers: Object.fromEntries(headers), redirect: init.redirect ?? 'follow' })
    /** @param {string} target */
    const answer = async (target) =>
      (await handler(target, new Headers(init.headers), init)) ??
      new Response('no route', { status: 404 })
    let response = await answer(url)
    for (let hops = 0; response.status >= 300 && response.status < 400 && hops < 5; hops++) {
      if ((init.redirect ?? 'follow') === 'manual') break
      const location = response.headers.get('location')
      if (location === null) break
      response = await answer(location)
    }
    return response
  }
  return { fetch, asked }
}

/**
 * @param {string} body
 */
const page = (body) => new Response(body, { headers: { 'content-type': 'text/html' } })
/**
 * @param {string} location
 */
const redirect = (location) => new Response(null, { status: 302, headers: { location } })

/** The Wayback Machine's availability question for the article. */
const available = `https://archive.org/wayback/available?url=${encodeURIComponent(ARTICLE)}`

describe('archive.today', () => {
  it('follows the newest-snapshot redirect and returns the saved page', async () => {
    const snapshot = `https://archive.ph/20261214044533/${ARTICLE}`
    const html = '<html><body><div id="CONTENT"><p>Saved text</p></div></body></html>'
    const { fetch, asked } = serving((url) => {
      if (url === `https://archive.ph/newest/${ARTICLE}`) return redirect(snapshot)
      if (url === snapshot) return page(html)
      return undefined
    })
    const copy = await createArchives({ fetch }).archiveToday(ARTICLE)
    assert.deepEqual(copy, {
      service: 'archive.today',
      url: snapshot,
      original: ARTICLE,
      saved: '2026-12-14T04:45:33Z',
      html,
    })
    assert.deepEqual(asked, [
      {
        url: `https://archive.ph/newest/${ARTICLE}`,
        headers: asked[0]?.headers,
        redirect: 'manual',
      },
      { url: snapshot, headers: asked[1]?.headers, redirect: 'follow' },
    ])
  })

  it('has no copy when the site was never saved, and asks only once: its domains share one index', async () => {
    const { fetch, asked } = serving((url) =>
      url === `https://archive.ph/newest/${ARTICLE}`
        ? page('<form>Save the page</form>')
        : undefined,
    )
    assert.equal(await createArchives({ fetch }).archiveToday(ARTICLE), null)
    assert.equal(asked.length, 1)
  })

  it('tries the next domain when one refuses', async () => {
    const snapshot = `https://archive.is/20261201000000/${ARTICLE}`
    const { fetch, asked } = serving((url) => {
      if (url === `https://archive.ph/newest/${ARTICLE}`) {
        return new Response('slow down', { status: 429 })
      }
      if (url === `https://archive.is/newest/${ARTICLE}`) return redirect(snapshot)
      if (url === snapshot) return page('<p>from archive.is</p>')
      return undefined
    })
    const copy = await createArchives({ fetch }).archiveToday(ARTICLE)
    assert.equal(copy?.service, 'archive.today')
    assert.equal(copy?.saved, '2026-12-01T00:00:00Z')
    assert.equal(asked.length, 3)
  })

  it('stops asking once aborted', async () => {
    const controller = new AbortController()
    const { fetch, asked } = serving((url) => {
      if (url === `https://archive.ph/newest/${ARTICLE}`) {
        controller.abort()
        return redirect(`https://archive.ph/20261214044533/${ARTICLE}`)
      }
      return undefined
    })
    assert.equal(await createArchives({ fetch }).archiveToday(ARTICLE, controller.signal), null)
    assert.equal(asked.length, 1)
  })
})

describe('the wayback machine', () => {
  it('asks the availability API and reads the snapshot as it was saved', async () => {
    const { fetch, asked } = serving((url) => {
      if (url === available) {
        return Response.json({
          archived_snapshots: {
            closest: {
              status: '200',
              available: true,
              url: `http://web.archive.org/web/20261212203224/${ARTICLE}`,
              timestamp: '20261212203224',
            },
          },
        })
      }
      if (url === `https://web.archive.org/web/20261212203224id_/${ARTICLE}`) {
        return page('<p>from the wayback machine</p>')
      }
      return undefined
    })
    assert.deepEqual(await createArchives({ fetch }).wayback(ARTICLE), {
      service: 'wayback',
      url: `https://web.archive.org/web/20261212203224id_/${ARTICLE}`,
      original: ARTICLE,
      saved: '2026-12-12T20:32:24Z',
      html: '<p>from the wayback machine</p>',
    })
    assert.equal(asked.length, 2)
  })

  it('has no copy when the archive holds none', async () => {
    const { fetch, asked } = serving((url) =>
      url === available ? Response.json({ archived_snapshots: {} }) : undefined,
    )
    assert.equal(await createArchives({ fetch }).wayback(ARTICLE), null)
    assert.equal(asked.length, 1)
  })

  it('gives up when the archive is rate limiting', async () => {
    const { fetch } = serving((url) => {
      if (url === available) {
        return Response.json({
          archived_snapshots: {
            closest: { status: '200', available: true, url: 'x', timestamp: '20261212203224' },
          },
        })
      }
      if (url === `https://web.archive.org/web/20261212203224id_/${ARTICLE}`) {
        return new Response('Too Many Requests', { status: 429 })
      }
      return undefined
    })
    assert.equal(await createArchives({ fetch }).wayback(ARTICLE), null)
  })
})

describe('the newest copy of a page', () => {
  it('prefers archive.today and falls back to the wayback machine', async () => {
    const { fetch, asked } = serving((url) => {
      if (url === `https://archive.ph/newest/${ARTICLE}`) return page('<form>Save the page</form>')
      if (url === available) {
        return Response.json({
          archived_snapshots: {
            closest: { status: '200', available: true, url: 'x', timestamp: '20251225120000' },
          },
        })
      }
      if (url === `https://web.archive.org/web/20251225120000id_/${ARTICLE}`) {
        return page('<p>wayback only</p>')
      }
      return undefined
    })
    const copy = await createArchives({ fetch }).newest(ARTICLE)
    assert.equal(copy?.service, 'wayback')
    assert.equal(copy?.saved, '2025-12-25T12:00:00Z')
    assert.equal(asked.length, 3)
  })

  it('answers null when neither archive has the page', async () => {
    const { fetch } = serving((url) => {
      if (url === `https://archive.ph/newest/${ARTICLE}`) return new Response('no', { status: 404 })
      if (url === available) return Response.json({ archived_snapshots: {} })
      return undefined
    })
    assert.equal(await createArchives({ fetch }).newest(ARTICLE), null)
  })
})
