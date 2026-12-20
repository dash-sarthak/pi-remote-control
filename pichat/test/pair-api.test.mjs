import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { pairStatus, requestPairCode, submitPairCode } from '../public/api.js'

describe('the pairing calls', () => {
  const realFetch = globalThis.fetch
  /** @type {string[]} */
  const reached = []
  /** @type {() => Response} */
  let answer = () => new Response('{}')
  globalThis.fetch = /** @type {typeof fetch} */ (
    async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
      reached.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim())
      return answer()
    }
  )
  after(() => {
    globalThis.fetch = realFetch
  })

  it('asks pi-serve whether this app is paired', async () => {
    answer = () => new Response(JSON.stringify({ paired: false }))
    assert.equal(await pairStatus(), false)
    assert.equal(reached.at(-1), 'GET /api/pair')
  })

  it('asks pi-serve to send a code, and reports why it would not', async () => {
    answer = () => new Response(JSON.stringify({ ok: true }))
    assert.deepEqual(await requestPairCode(), { ok: true })
    assert.equal(reached.at(-1), 'POST /api/pair/code')
    answer = () => new Response(JSON.stringify({ error: 'wait' }), { status: 429 })
    assert.deepEqual(await requestPairCode(), { ok: false, reason: 'wait' })
  })

  it('sends the typed code and reports a refusal by its reason', async () => {
    answer = () => new Response(JSON.stringify({ paired: true }))
    assert.deepEqual(await submitPairCode('482913'), { ok: true })
    assert.equal(reached.at(-1), 'POST /api/pair {"code":"482913"}')
    answer = () => new Response(JSON.stringify({ error: 'wrong' }), { status: 403 })
    assert.deepEqual(await submitPairCode('000000'), { ok: false, reason: 'wrong' })
  })

  it('reports pi-serve out of reach as offline', async () => {
    answer = () => {
      throw new TypeError('fetch failed')
    }
    assert.deepEqual(await requestPairCode(), { ok: false, reason: 'offline' })
    assert.deepEqual(await submitPairCode('482913'), { ok: false, reason: 'offline' })
  })
})
