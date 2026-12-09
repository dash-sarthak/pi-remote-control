import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import * as api from '../public/api.js'

describe('the read-only test screen', () => {
  const realFetch = globalThis.fetch
  /** @type {string[]} */
  const reached = []
  globalThis.fetch = /** @type {typeof fetch} */ (
    async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
      reached.push(`${init?.method ?? 'GET'} ${url}`)
      return new Response(JSON.stringify({ sessionId: 's1', sessions: [] }), { status: 200 })
    }
  )
  after(() => {
    globalThis.fetch = realFetch
  })
  api.enterBench()

  it('refuses every change before it reaches the server', async () => {
    const changes = [
      () => api.openSession('/w', null),
      () => api.createSession('/w', null),
      () => api.createWorkspace('/w'),
      () => api.sendPrompt('s1', 'hi'),
      () => api.uploadDocument(new Blob(['x']), 'x.txt', () => {}, new AbortController().signal),
      () =>
        api.setSessionChoice('s1', {
          provider: 'zai-coding-cn',
          model: 'glm-5.3',
          thinking: 'high',
        }),
      () => api.abortSession('s1'),
      () => api.deleteSession('s1'),
      () => api.restoreSession('s1'),
      () => api.answerInstall('call-1', true),
    ]
    for (const change of changes) await assert.rejects(change(), /read-only/)
    assert.deepEqual(reached, [])
  })

  it('still opens a chat that exists and reads from the server', async () => {
    await api.openSession('/w', 's1')
    await api.fetchRecent(5).catch(() => undefined)
    assert.deepEqual(reached, ['POST /api/sessions', 'GET /api/sessions/recent?limit=5'])
  })
})
