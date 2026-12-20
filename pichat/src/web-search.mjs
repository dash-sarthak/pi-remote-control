/**
 * Web search for pi sessions: Z.ai's search-prime (the credential pi
 * already holds) with Exa as the fallback, exposed to the model as one
 * `web_search` tool. Both are agentic search APIs returning LLM-ready
 * page extracts. The chain degrades gracefully — timeouts, a rate-limit
 * retry, provider fallback, and an `isError` result the model can react to.
 *
 * @typedef {{ title: string, url: string, snippet: string }} SearchResult
 * @typedef {{ status: number, text(): Promise<string> }} FetchResponse
 * @typedef {(url: string, init?: { method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal }) => Promise<FetchResponse>} Fetcher
 * @typedef {{ content: Array<{ type: 'text', text: string }>, details: { provider: string, results: SearchResult[] }, isError?: boolean }} ToolResult
 */

const ZAI_URL = 'https://api.z.ai/api/paas/v4/web_search'
const EXA_URL = 'https://api.exa.ai/search'
/** Exa publication-date windows, keyed by the word the model passes. */
const EXA_WINDOWS = {
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
  year: 365 * 86_400_000,
}

class ProviderError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message)
    this.name = 'ProviderError'
  }
}

/**
 * @param {number} ms
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<void>}
 */
const delay = (ms, signal) =>
  new Promise((resolve, reject) => {
    const done = () => {
      signal?.removeEventListener('abort', onAbort)
      clearTimeout(timer)
      resolve()
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('The operation was aborted', 'AbortError'))
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/**
 * A signal that trips on the run's abort, the timeout, or both.
 *
 * @param {number} timeoutMs
 * @param {AbortSignal | undefined} signal
 * @returns {AbortSignal}
 */
const combinedSignal = (timeoutMs, signal) =>
  signal === undefined
    ? AbortSignal.timeout(timeoutMs)
    : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])

/**
 * Normalize one Z.ai search_result row, dropping malformed entries.
 *
 * @param {unknown} row
 * @returns {SearchResult[]}
 */
const toZaiResult = (row) => {
  if (row === null || typeof row !== 'object') return []
  const record = /** @type {{ title?: unknown, link?: unknown, content?: unknown }} */ (row)
  const title = typeof record.title === 'string' ? record.title : ''
  const url = typeof record.link === 'string' ? record.link : ''
  const snippet = typeof record.content === 'string' ? record.content : ''
  return url === '' ? [] : [{ title, url, snippet }]
}

/**
 * Search through Z.ai's search-prime engine: an LLM-optimized index that
 * returns page extracts rather than raw snippets. The `search_recency_filter`
 * parameter is not sent — the API honors it only on the search_pro_jina
 * engine. Failures arrive either as non-200 statuses or as a 200 envelope
 * with `success: false`; both must surface as provider errors.
 *
 * @param {{ key: string, query: string, count: number, fetcher: Fetcher, signal: AbortSignal }} deps
 * @returns {Promise<SearchResult[]>}
 */
const zaiSearch = async ({ key, query, count, fetcher, signal }) => {
  const response = await fetcher(ZAI_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'accept-language': 'en-US,en',
    },
    body: JSON.stringify({ search_engine: 'search-prime', search_query: query, count }),
    signal,
  })
  if (response.status !== 200) {
    throw new ProviderError(`${response.status} from api.z.ai`)
  }
  /** @type {unknown} */
  let body
  try {
    body = JSON.parse(await response.text())
  } catch {
    throw new ProviderError('malformed JSON from api.z.ai')
  }
  if (body === null || typeof body !== 'object') {
    throw new ProviderError('malformed response from api.z.ai')
  }
  const envelope = /** @type {{ success?: unknown, msg?: unknown, search_result?: unknown }} */ (
    body
  )
  if (envelope.success === false) {
    const reason = typeof envelope.msg === 'string' ? envelope.msg : 'unknown error'
    throw new ProviderError(`rejected by api.z.ai: ${reason}`)
  }
  return Array.isArray(envelope.search_result) ? envelope.search_result.flatMap(toZaiResult) : []
}

/**
 * Normalize one Exa result row, dropping malformed entries.
 *
 * @param {unknown} row
 * @returns {SearchResult[]}
 */
const toExaResult = (row) => {
  if (row === null || typeof row !== 'object') return []
  const record = /** @type {{ title?: unknown, url?: unknown, text?: unknown }} */ (row)
  const title = typeof record.title === 'string' ? record.title : ''
  const url = typeof record.url === 'string' ? record.url : ''
  const snippet = typeof record.text === 'string' ? record.text : ''
  return url === '' ? [] : [{ title, url, snippet }]
}

/**
 * Map a freshness word to an ISO publication-date lower bound for Exa.
 *
 * @param {"day" | "week" | "month" | "year" | undefined} freshness
 * @returns {string | undefined}
 */
const freshnessStart = (freshness) => {
  const ms = freshness === undefined ? undefined : EXA_WINDOWS[freshness]
  return ms === undefined ? undefined : new Date(Date.now() - ms).toISOString()
}

/**
 * Search through Exa: an agentic index that returns page text with the
 * results. One retry on 429, since free-tier rate limits are the common
 * transient failure.
 *
 * @param {{ key: string, query: string, count: number, freshness: "day" | "week" | "month" | "year" | undefined, fetcher: Fetcher, signal: AbortSignal, retryDelayMs: number }} deps
 * @returns {Promise<SearchResult[]>}
 */
const exaSearch = async ({ key, query, count, freshness, fetcher, signal, retryDelayMs }) => {
  /** @type {{ query: string, numResults: number, contents: { text: boolean }, startPublishedDate?: string }} */
  const payload = { query, numResults: count, contents: { text: true } }
  const start = freshnessStart(freshness)
  if (start !== undefined) payload.startPublishedDate = start
  const init = {
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  }

  let response = await fetcher(EXA_URL, init)
  if (response.status === 429) {
    await delay(retryDelayMs, signal)
    response = await fetcher(EXA_URL, init)
  }
  if (response.status !== 200) {
    throw new ProviderError(`${response.status} from api.exa.ai`)
  }
  /** @type {unknown} */
  let body
  try {
    body = JSON.parse(await response.text())
  } catch {
    throw new ProviderError('malformed JSON from api.exa.ai')
  }
  if (body === null || typeof body !== 'object') {
    throw new ProviderError('malformed response from api.exa.ai')
  }
  const results = /** @type {{ results?: unknown }} */ (body).results
  return Array.isArray(results) ? results.flatMap(toExaResult) : []
}

/**
 * Describe one provider failure for the combined error message.
 *
 * @param {string} name
 * @param {unknown} error
 * @returns {string}
 */
const describeFailure = (name, error) =>
  `${name}: ${error instanceof Error ? error.message : String(error)}`

/**
 * Try each provider in order until one answers; the combined signal bounds
 * the whole chain. Throws with every provider's failure when all fail.
 *
 * @param {{ config: { zaiApiKey?: string, exaApiKey?: string }, query: string, count: number, freshness: "day" | "week" | "month" | "year" | undefined, fetcher: Fetcher, signal: AbortSignal | undefined, timeoutMs: number, retryDelayMs: number }} deps
 * @returns {Promise<{ provider: string, results: SearchResult[] }>}
 */
const runSearch = async ({
  config,
  query,
  count,
  freshness,
  fetcher,
  signal,
  timeoutMs,
  retryDelayMs,
}) => {
  const timed = combinedSignal(timeoutMs, signal)
  /** @type {string[]} */
  const failures = []
  if (typeof config.zaiApiKey === 'string' && config.zaiApiKey !== '') {
    try {
      const results = await zaiSearch({
        key: config.zaiApiKey,
        query,
        count,
        fetcher,
        signal: timed,
      })
      return { provider: 'zai', results }
    } catch (error) {
      failures.push(describeFailure('zai', error))
    }
  }
  if (typeof config.exaApiKey === 'string' && config.exaApiKey !== '') {
    try {
      const results = await exaSearch({
        key: config.exaApiKey,
        query,
        count,
        freshness,
        fetcher,
        signal: timed,
        retryDelayMs,
      })
      return { provider: 'exa', results }
    } catch (error) {
      failures.push(describeFailure('exa', error))
    }
  }
  throw new Error(`Web search unavailable. ${failures.join('; ')}`)
}

/**
 * Render results as a numbered, citable list for the model.
 *
 * @param {string} query
 * @param {string} provider
 * @param {SearchResult[]} results
 * @returns {string}
 */
const formatResults = (query, provider, results) => {
  const lines = [`Web results for "${query}" (via ${provider}):`]
  results.forEach((result, index) => {
    lines.push(`${index + 1}. ${result.title}`)
    lines.push(`   ${result.url}`)
    if (result.snippet !== '') lines.push(`   ${result.snippet}`)
  })
  return lines.join('\n')
}

/**
 * @param {unknown} value
 * @returns {number}
 */
const clampCount = (value) => {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 5
  return Math.min(10, Math.max(1, n))
}

/**
 * @param {unknown} value
 * @returns {"day" | "week" | "month" | "year" | undefined}
 */
const normalizeFreshness = (value) =>
  typeof value === 'string' && value in EXA_WINDOWS
    ? /** @type {"day" | "week" | "month" | "year"} */ (value)
    : undefined

/**
 * @param {string} text
 * @param {{ provider: string, results: SearchResult[] }} details
 * @returns {ToolResult}
 */
const ok = (text, details) => ({ content: [{ type: 'text', text }], details })

/**
 * @param {string} text
 * @returns {ToolResult}
 */
const failed = (text) => ({
  content: [{ type: 'text', text }],
  details: { provider: 'none', results: [] },
  isError: true,
})

/**
 * Build the `web_search` ToolDefinition handed to every pi session.
 *
 * @param {{ type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Integer: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown }, config: { zaiApiKey?: string, exaApiKey?: string }, fetch: Fetcher, timeoutMs?: number, retryDelayMs?: number }} deps
 * @returns {{ name: string, label: string, description: string, promptSnippet: string, promptGuidelines: string[], parameters: unknown, execute: (id: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: unknown, ctx: unknown) => Promise<ToolResult> }}
 */
export const createWebSearchTool = ({
  type,
  config,
  fetch,
  timeoutMs = 10_000,
  retryDelayMs = 1_000,
}) => ({
  name: 'web_search',
  label: 'Web Search',
  description:
    'Search the live web. Returns a ranked list of page titles, URLs and snippets for a query.',
  promptSnippet: 'web_search — search the live web for current information',
  promptGuidelines: [
    'Use web_search whenever an answer may depend on current facts, lies outside your knowledge, or the user asks to search; cite the URLs you relied on.',
  ],
  parameters: type.Object({
    query: type.String({
      description: 'The search query. Keywords work better than full sentences.',
    }),
    count: type.Optional(
      type.Integer({
        description: 'How many results to return, from 1 to 10.',
        minimum: 1,
        maximum: 10,
      }),
    ),
    freshness: type.Optional(
      type.String({
        description: 'Only results from a recent window: "day", "week", "month", or "year".',
      }),
    ),
  }),
  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   */
  execute: async (_toolCallId, params, signal, _onUpdate, _ctx) => {
    const query = typeof params.query === 'string' ? params.query : ''
    if (signal?.aborted === true) return failed('Web search aborted.')
    if (query.trim() === '') return failed('web_search requires a non-empty query.')
    try {
      const { provider, results } = await runSearch({
        config,
        query,
        count: clampCount(params.count),
        freshness: normalizeFreshness(params.freshness),
        fetcher: fetch,
        signal,
        timeoutMs,
        retryDelayMs,
      })
      if (results.length === 0) {
        return ok(`No web results for "${query}".`, { provider, results })
      }
      return ok(formatResults(query, provider, results), { provider, results })
    } catch (error) {
      return failed(error instanceof Error ? error.message : `web search failed: ${String(error)}`)
    }
  },
})
