import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { get } from '../src/http.mjs'

/**
 * A fetch that answers from a script, with real `Response` objects.
 *
 * @param {Record<string, () => Response>} routes by exact address
 */
const serving = (routes) => {
  /** @type {string[]} */
  const asked = []
  const fetch = async (/** @type {string} */ url) => {
    asked.push(url)
    const route = routes[url]
    if (route === undefined) return new Response('not found', { status: 404 })
    return route()
  }
  return { fetch, asked }
}

/**
 * @param {string} body
 * @param {{ status?: number, headers?: Record<string, string> }} [options]
 */
const html = (body, options = {}) =>
  new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    ...options,
  })

describe('a download', () => {
  it('reads the status, the final address and the body', async () => {
    const { fetch } = serving({ 'https://example.com/a': () => html('<p>hi</p>') })
    const got = await get(fetch, 'https://example.com/a', { headers: {} })
    assert.equal(got.status, 200)
    assert.equal(got.url, 'https://example.com/a')
    assert.equal(got.text, '<p>hi</p>')
    assert.equal(got.truncated, false)
    assert.equal(got.contentType, 'text/html')
  })

  it('sends the headers it is given', async () => {
    /** @type {Headers | undefined} */
    let seen
    const fetch = async (/** @type {string} */ _url, /** @type {RequestInit} */ init) => {
      seen = new Headers(init.headers)
      return html('')
    }
    await get(fetch, 'https://example.com/a', {
      headers: { 'user-agent': 'x/1', referer: 'https://g.co/' },
    })
    assert.equal(seen?.get('user-agent'), 'x/1')
    assert.equal(seen?.get('referer'), 'https://g.co/')
  })

  it('reads the body in the charset the page declares', async () => {
    const { fetch } = serving({
      'https://example.com/latin': () =>
        new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
          headers: { 'content-type': 'text/html; charset=windows-1252' },
        }),
    })
    assert.equal((await get(fetch, 'https://example.com/latin', { headers: {} })).text, 'café')
  })

  it('stops at the size limit and says so', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a'.repeat(600)))
        controller.enqueue(new TextEncoder().encode('b'.repeat(600)))
        controller.enqueue(new TextEncoder().encode('c'.repeat(600)))
        controller.close()
      },
    })
    const { fetch } = serving({ 'https://example.com/big': () => new Response(stream) })
    const got = await get(fetch, 'https://example.com/big', { headers: {}, maxBytes: 1000 })
    assert.equal(got.truncated, true)
    assert.ok(got.text.length <= 1000 && got.text.length >= 600, `read ${got.text.length}`)
  })

  it('collects the cookies the response sets', async () => {
    const { fetch } = serving({
      'https://example.com/cookies': () =>
        new Response('', {
          headers: [
            ['content-type', 'text/html'],
            ['set-cookie', 'a=1; Path=/, b=2; Path=/; Secure'],
            ['set-cookie', 'c=3; Expires=Wed, 21 Oct 2026 07:28:00 GMT'],
          ],
        }),
    })
    const got = await get(fetch, 'https://example.com/cookies', { headers: {} })
    assert.deepEqual(got.setCookies, [
      'a=1; Path=/',
      'b=2; Path=/; Secure',
      'c=3; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
    ])
  })

  it('follows redirects by default and reports where they led', async () => {
    const fetch = async () => new Response('<p>there</p>', { status: 200 })
    const got = await get(fetch, 'https://example.com/here', {
      headers: {},
      redirected: 'https://example.com/there',
    })
    assert.equal(got.url, 'https://example.com/there')
  })

  it('passes an abort on', async () => {
    const controller = new AbortController()
    const fetch = async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(new TextEncoder().encode('first'))
            setTimeout(() => controller.abort(), 5)
          },
        }),
      )
    await assert.rejects(
      get(fetch, 'https://example.com/slow', { headers: {}, signal: controller.signal }),
      (/** @type {unknown} */ error) => error instanceof Error && error.name === 'AbortError',
    )
  })
})
