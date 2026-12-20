/**
 * The `fetch` tool: one web page as the model reads it. An HTML page comes
 * back as markdown under a header naming its source, how it was read, and
 * what happened on the way — which is where a paywall shows: Bypass
 * Paywalls Clean's rules shape the request, the public archives supply what
 * a site withholds, and when neither gets past, the model is told the text
 * is the free part. Anything else a URL serves — JSON, text, a PDF — comes
 * back as its text.
 *
 * @typedef {{ content: Array<{ type: 'text', text: string }>, details: Record<string, unknown>, isError?: boolean }} ToolResult
 */

import { MAX_CHARS } from './article.mjs'

/** How a reading was had, as the header says it. */
const ROUTES = {
  direct: 'directly from the site',
  amp: 'from the page’s AMP version',
  googlebot: 'as Googlebot',
  agent: 'with its own name',
  cookies: "with the site's cookies",
  'archive.today': 'from archive.today',
  wayback: 'from the Wayback Machine',
}

/** The narrowest and widest body a call may ask for. */
const LEAST_CHARS = 1_000
const MOST_CHARS = 100_000

/**
 * @param {unknown} value
 * @returns {number} a body limit within bounds; the default when `value` is not a number
 */
const clampChars = (value) => {
  const asked = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : MAX_CHARS
  return Math.min(MOST_CHARS, Math.max(LEAST_CHARS, asked))
}

/**
 * `2026-12-14T04:45:33Z` as `2026-12-14 04:45 UTC`.
 *
 * @param {string} iso
 * @returns {string}
 */
const moment = (iso) => iso.replace('T', ' ').replace(/:\d\dZ$/, ' UTC')

/**
 * @param {string} url
 * @returns {string} the host, when the address has one
 */
const host = (url) => {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/**
 * The reading as the model reads it.
 *
 * @param {import('./page-reader.mjs').Reading} reading
 * @param {number} maxChars
 * @returns {string}
 */
const render = (reading, maxChars) => {
  if (reading.kind !== 'html') return reading.text
  const page = reading.article
  const lines = []
  if (page !== null) {
    lines.push(`# ${page.title ?? host(reading.finalUrl ?? reading.url)}`)
    const facts = [
      page.site,
      page.byline === null ? null : `By ${page.byline}`,
      page.published === null ? null : `Published ${page.published.slice(0, 10)}`,
    ].filter((each) => typeof each === 'string' && each !== '')
    if (facts.length > 0) lines.push(`Site: ${facts.join(' · ')}`)
  }
  const final = reading.finalUrl ?? reading.url
  lines.push(
    final === reading.url
      ? `URL: ${reading.url}`
      : `URL: ${final} (redirected from ${reading.url})`,
  )
  if (reading.route !== null) {
    lines.push(
      `Read: ${ROUTES[reading.route]}${reading.saved === null ? '' : `, saved ${moment(reading.saved)}`}`,
    )
  }
  for (const note of reading.notes) lines.push(`Note: ${note}`)
  if (page?.truncated === true) {
    lines.push(
      `Note: cut at ${maxChars.toLocaleString('en-US')} characters of a ${page.chars.toLocaleString('en-US')}-character article; call fetch with a larger maxChars for the rest.`,
    )
  }
  if (reading.verdict === 'paywalled') {
    const why =
      reading.why.length > 0 ? reading.why.join('; ') : 'the page shows only part of the article'
    lines.push(
      `Paywalled: ${why} — what follows may be only the free part of the article; tell the user, no full copy could be read.`,
    )
  }
  return `${lines.join('\n')}\n\n${page?.body ?? ''}`
}

/**
 * @param {string} text
 * @returns {ToolResult}
 */
const failed = (text) => ({ content: [{ type: 'text', text }], details: {}, isError: true })

/**
 * A page that could not be read: the reason, then what was tried on the
 * way, so the model knows a retry would meet the same.
 *
 * @param {string} url
 * @param {import('./page-reader.mjs').Reading} reading
 * @returns {ToolResult}
 */
const unreadable = (url, reading) => {
  const lines = [`Could not read ${url}: ${reading.failure ?? 'nothing was read'}`]
  if (reading.notes.length > 0) lines.push(`On the way: ${reading.notes.join('; ')}`)
  return failed(lines.join('\n'))
}

/**
 * Build the `fetch` ToolDefinition handed to every pi session.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown, Integer: (opts?: Record<string, any>) => unknown },
 *   reader: { read(url: string, options?: { signal?: AbortSignal, maxChars?: number }): Promise<import('./page-reader.mjs').Reading> },
 * }} deps
 */
export const createFetchTool = ({ type, reader }) => ({
  name: 'fetch',
  label: 'Fetch',
  description:
    "Fetch a web page and return its readable text as markdown. Paywalled articles are read through Bypass Paywalls Clean's rules, falling back to archive.today and the Wayback Machine; the result says how it was read and whether the text is whole. JSON, plain text and PDF addresses come back as their text.",
  promptSnippet:
    'fetch — read a web page: articles with paywalls bypassed, plus JSON, text and PDFs',
  promptGuidelines: [
    'Use fetch to read any web page the user shares or that web_search turns up; never shell out to curl or wget for a page. Read the header: it says whether the text is the whole article or only the free part, and say so when it is not.',
  ],
  parameters: type.Object({
    url: type.String({ description: "The page's address." }),
    maxChars: type.Optional(
      type.Integer({
        description: `The most article text to return, in characters. Default ${MAX_CHARS}; the header says when more was cut.`,
        minimum: LEAST_CHARS,
        maximum: MOST_CHARS,
      }),
    ),
  }),
  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   * @param {unknown} _onUpdate
   * @param {unknown} _ctx
   * @returns {Promise<ToolResult>}
   */
  execute: async (_toolCallId, params, signal, _onUpdate, _ctx) => {
    if (signal?.aborted === true) return failed('fetch was aborted.')
    const url = typeof params.url === 'string' ? params.url.trim() : ''
    if (url === '') return failed("fetch needs the page's address in `url`.")
    const maxChars = clampChars(params.maxChars)
    const reading = await reader.read(
      url,
      signal === undefined ? { maxChars } : { signal, maxChars },
    )
    if (reading.verdict === 'blocked' || reading.verdict === 'failed') {
      return unreadable(url, reading)
    }
    return {
      content: [{ type: 'text', text: render(reading, maxChars) }],
      details: {
        url: reading.url,
        finalUrl: reading.finalUrl,
        status: reading.status,
        route: reading.route,
        verdict: reading.verdict,
        kind: reading.kind,
        title: reading.article?.title ?? null,
        chars: reading.article?.chars ?? reading.text.length,
        saved: reading.saved,
      },
    }
  },
})
