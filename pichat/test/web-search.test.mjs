import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createWebSearchTool } from '../src/web-search.mjs'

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
 * @typedef {{ status: number, text(): Promise<string> }} FakeResponse
 * @typedef {(url: string, init?: { method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal }) => Promise<FakeResponse>} FakeFetcher
 * @typedef {{ calls: Array<{ url: string, init?: { method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal } }>, fetch: FakeFetcher }} RecordingFetcher
 */

/**
 * A fetcher that routes each request through a handler and records the call.
 * @param {(url: string, init?: { method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal }) => FakeResponse | Promise<FakeResponse>} handler
 * @returns {RecordingFetcher}
 */
const recording = (handler) => {
  /** @type {RecordingFetcher['calls']} */
  const calls = []
  /** @type {FakeFetcher} */
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return await handler(url, init)
  }
  return { calls, fetch }
}

/**
 * @param {number} status
 * @param {unknown} body
 * @returns {FakeResponse}
 */
const jsonResponse = (status, body) => ({ status, text: async () => JSON.stringify(body) })

const ZAI_OK = {
  id: 't1',
  search_result: [
    {
      title: 'Zai Result',
      link: 'https://example.com/zai',
      content: 'zai extract text',
      publish_date: '',
    },
  ],
}

const EXA_OK = {
  results: [{ title: 'Exa Result', url: 'https://example.com/exa', text: 'exa page extract' }],
}

/** @param {RecordingFetcher} routes @param {number} [index] */
const sentBody = (routes, index = 0) => JSON.parse(routes.calls[index]?.init?.body ?? '{}')

/**
 * Call the tool's execute with the parameters and options of a test.
 * @param {ReturnType<typeof createWebSearchTool>} tool
 * @param {Record<string, unknown>} params
 * @param {{ signal?: AbortSignal }} [opts]
 */
const execute = async (tool, params, opts = {}) =>
  await tool.execute('call-1', params, opts.signal, undefined, {})

/** @param {{ content?: Array<{ type?: unknown, text?: unknown }> }} result */
const textOf = (result) =>
  result.content
    ?.filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('') ?? ''

describe('the web_search tool', () => {
  it('exposes a web_search tool the model can call', () => {
    const tool = createWebSearchTool({ type, config: {}, fetch: async () => jsonResponse(200, {}) })
    assert.equal(tool.name, 'web_search')
    assert.equal(tool.label, 'Web Search')
    assert.ok(tool.description.length > 20)
    assert.ok(typeof tool.promptSnippet === 'string' && tool.promptSnippet.length > 0)
    assert.deepEqual(tool.parameters, {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'The search query. Keywords work better than full sentences.',
        },
        count: {
          type: 'integer',
          description: 'How many results to return, from 1 to 10.',
          minimum: 1,
          maximum: 10,
          optional: true,
        },
        freshness: {
          type: 'string',
          description: 'Only results from a recent window: "day", "week", "month", or "year".',
          optional: true,
        },
      },
    })
  })

  it('searches zai search-prime and returns llm-ready extracts', async () => {
    const zai = recording(() => jsonResponse(200, ZAI_OK))
    const tool = createWebSearchTool({ type, config: { zaiApiKey: 'zai-key-1' }, fetch: zai.fetch })
    const result = await execute(tool, { query: 'nodejs lts', count: 3 })
    const call = zai.calls[0]
    assert.equal(call?.url, 'https://api.z.ai/api/paas/v4/web_search')
    assert.equal(call?.init?.headers?.['authorization'], 'Bearer zai-key-1')
    assert.deepEqual(sentBody(zai), {
      search_engine: 'search-prime',
      search_query: 'nodejs lts',
      count: 3,
    })
    assert.deepEqual(result.details, {
      provider: 'zai',
      results: [
        {
          title: 'Zai Result',
          url: 'https://example.com/zai',
          snippet: 'zai extract text',
        },
      ],
    })
    assert.notEqual(result.isError, true)
  })

  it('searches exa and returns page extracts', async () => {
    const exa = recording(() => jsonResponse(200, EXA_OK))
    const tool = createWebSearchTool({ type, config: { exaApiKey: 'exa-key-1' }, fetch: exa.fetch })
    const result = await execute(tool, { query: 'example query', count: 5 })
    const call = exa.calls[0]
    assert.equal(call?.url, 'https://api.exa.ai/search')
    assert.equal(call?.init?.headers?.['authorization'], 'Bearer exa-key-1')
    assert.deepEqual(sentBody(exa), {
      query: 'example query',
      numResults: 5,
      contents: { text: true },
    })
    assert.deepEqual(result.details, {
      provider: 'exa',
      results: [
        { title: 'Exa Result', url: 'https://example.com/exa', snippet: 'exa page extract' },
      ],
    })
    assert.notEqual(result.isError, true)
  })

  it('prefers the zai provider when its key is present, before exa', async () => {
    const zai = recording(() => jsonResponse(200, ZAI_OK))
    const tool = createWebSearchTool({
      type,
      config: { zaiApiKey: 'z', exaApiKey: 'e' },
      fetch: zai.fetch,
    })
    const result = await execute(tool, { query: 'q' })
    assert.equal(result.details?.provider, 'zai')
    assert.ok(zai.calls.every((call) => !call.url.includes('exa')))
  })

  it('falls back to exa when zai fails', async () => {
    const routes = recording((url) =>
      url.includes('api.z.ai') ? jsonResponse(502, 'bad gateway') : jsonResponse(200, EXA_OK),
    )
    const tool = createWebSearchTool({
      type,
      config: { zaiApiKey: 'z', exaApiKey: 'e' },
      fetch: routes.fetch,
    })
    const result = await execute(tool, { query: 'q' })
    assert.equal(result.details?.provider, 'exa')
    assert.equal(textOf(result).includes('Exa Result'), true)
  })

  it('treats a zai 200 envelope with success false as a failure and falls back', async () => {
    const routes = recording((url) =>
      url.includes('api.z.ai')
        ? jsonResponse(200, { code: 500, msg: '404 NOT_FOUND', success: false })
        : jsonResponse(200, EXA_OK),
    )
    const tool = createWebSearchTool({
      type,
      config: { zaiApiKey: 'z', exaApiKey: 'e' },
      fetch: routes.fetch,
    })
    const result = await execute(tool, { query: 'q' })
    assert.equal(result.details?.provider, 'exa')
    assert.equal(textOf(result).includes('Exa Result'), true)
  })

  it('retries exa once when rate-limited', async () => {
    let attempts = 0
    const exa = recording(() => {
      attempts += 1
      return attempts === 1 ? jsonResponse(429, 'slow down') : jsonResponse(200, EXA_OK)
    })
    const tool = createWebSearchTool({
      type,
      config: { exaApiKey: 'e' },
      fetch: exa.fetch,
      retryDelayMs: 1,
    })
    const result = await execute(tool, { query: 'q' })
    assert.equal(exa.calls.length, 2)
    assert.equal(result.details?.provider, 'exa')
  })

  it('reports empty results without inventing content', async () => {
    const exa = recording(() => jsonResponse(200, { results: [] }))
    const tool = createWebSearchTool({ type, config: { exaApiKey: 'e' }, fetch: exa.fetch })
    const result = await execute(tool, { query: 'nothing to find' })
    assert.equal(textOf(result), 'No web results for "nothing to find".')
    assert.notEqual(result.isError, true)
  })

  it('reports one clear error when every provider fails', async () => {
    const routes = recording((url) =>
      url.includes('api.z.ai') ? jsonResponse(500, 'x') : jsonResponse(503, 'y'),
    )
    const tool = createWebSearchTool({
      type,
      config: { zaiApiKey: 'z', exaApiKey: 'e' },
      fetch: routes.fetch,
    })
    const result = await execute(tool, { query: 'q' })
    const text = textOf(result)
    assert.equal(result.isError, true, text)
    assert.ok(text.includes('zai: 500'), text)
    assert.ok(text.includes('exa: 503'), text)
  })

  it('gives up on providers that hang until the timeout', async () => {
    /** @type {FakeFetcher} */
    const hangs = (_url, init) =>
      new Promise((_, reject) => {
        const signal = init?.signal
        if (signal?.aborted === true) {
          reject(new Error('aborted'))
          return
        }
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    const tool = createWebSearchTool({
      type,
      config: { zaiApiKey: 'z', exaApiKey: 'e' },
      fetch: hangs,
      timeoutMs: 20,
      retryDelayMs: 1,
    })
    const result = await execute(tool, { query: 'q' })
    assert.equal(result.isError, true, textOf(result))
    assert.ok(textOf(result).includes('aborted'), textOf(result))
  })

  it('clamps count into 1 to 10 with a default of 5', async () => {
    const exa = recording(() => jsonResponse(200, EXA_OK))
    const tool = createWebSearchTool({ type, config: { exaApiKey: 'e' }, fetch: exa.fetch })
    await execute(tool, { query: 'q', count: 50 })
    assert.equal(sentBody(exa, 0).numResults, 10)
    await execute(tool, { query: 'q', count: 0 })
    assert.equal(sentBody(exa, 1).numResults, 1)
    await execute(tool, { query: 'q' })
    assert.equal(sentBody(exa, 2).numResults, 5)
    await execute(tool, { query: 'q', count: 'lots' })
    assert.equal(sentBody(exa, 3).numResults, 5)
  })

  it('maps freshness windows onto exa publication-date filters', async () => {
    const exa = recording(() => jsonResponse(200, EXA_OK))
    const tool = createWebSearchTool({ type, config: { exaApiKey: 'e' }, fetch: exa.fetch })
    await execute(tool, { query: 'q', freshness: 'day' })
    const day = sentBody(exa, 0).startPublishedDate
    const age = Date.now() - new Date(/** @type {string} */ (day)).getTime()
    assert.ok(age > 22 * 3600e3 && age < 26 * 3600e3, `day filter age: ${age}`)
    await execute(tool, { query: 'q', freshness: 'fortnight' })
    assert.equal(sentBody(exa, 1).startPublishedDate, undefined)
    await execute(tool, { query: 'q' })
    assert.equal(sentBody(exa, 2).startPublishedDate, undefined)
  })

  it('aborts before calling any provider when the run is already aborted', async () => {
    const exa = recording(() => jsonResponse(200, EXA_OK))
    const tool = createWebSearchTool({ type, config: { exaApiKey: 'e' }, fetch: exa.fetch })
    const controller = new AbortController()
    controller.abort()
    const result = await execute(tool, { query: 'q' }, { signal: controller.signal })
    assert.equal(exa.calls.length, 0)
    assert.equal(result.isError, true, textOf(result))
    assert.ok(textOf(result).includes('aborted'), textOf(result))
  })

  it('refuses an empty query', async () => {
    const exa = recording(() => jsonResponse(200, EXA_OK))
    const tool = createWebSearchTool({ type, config: { exaApiKey: 'e' }, fetch: exa.fetch })
    const result = await execute(tool, { query: '   ' })
    assert.equal(exa.calls.length, 0)
    assert.equal(result.isError, true, textOf(result))
  })
})
