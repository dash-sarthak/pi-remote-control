/**
 * One HTTP GET, read to a limit: what every fetch of a page comes down to.
 * The body is read in the charset the page declares and cut at `maxBytes`,
 * so a page that is mostly inline graphics costs a bounded amount.
 *
 * @typedef {(url: string, init: RequestInit) => Promise<Response>} Fetcher
 *
 * @typedef {Object} Download
 * @property {number} status
 * @property {string} url the final address, when redirects were followed
 * @property {Headers} headers
 * @property {string} contentType the media type, lower-case, without parameters
 * @property {string} text the body, decoded in the charset it declares; empty for a binary type
 * @property {Uint8Array} data the body's bytes
 * @property {number} bytes how many were read
 * @property {boolean} truncated whether the body was cut at `maxBytes`
 * @property {string[]} setCookies one entry per `Set-Cookie` header
 */

/** The most a page's body may weigh; archive.today snapshots inline every graphic. */
export const DEFAULT_MAX_BYTES = 15_000_000

/** The identity of a current Android browser, for sites that judge by it. */
export const BROWSER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36'

/** What the fetch calls itself when a site wants to know who is asking: encyclopedias and archives rate-limit browsers, not named agents. */
export const OWN_AGENT = "pichat-fetch/1.0 (a personal assistant running on the user's own phone)"

/** What every request carries unless a site's rule changes it. */
export const BROWSER_HEADERS = {
  'user-agent': BROWSER_AGENT,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
}

/**
 * @param {string} contentType a `Content-Type` header's value
 * @returns {string} the media type
 */
const mediaType = (contentType) => contentType.split(';')[0]?.trim().toLowerCase() ?? ''

/**
 * @param {string} contentType
 * @returns {string} a `TextDecoder` label; utf-8 when the page names none or an unknown one
 */
const charset = (contentType) => {
  const named = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1]?.trim().toLowerCase()
  if (named === undefined) return 'utf-8'
  try {
    new TextDecoder(named)
    return named
  } catch {
    return 'utf-8'
  }
}

/**
 * Read a body up to `limit` bytes, cancelling the rest.
 *
 * @param {Response} response
 * @param {number} limit
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<{ data: Uint8Array, truncated: boolean }>}
 */
const readBytes = async (response, limit, signal) => {
  if (response.body === null) return { data: new Uint8Array(), truncated: false }
  const reader = response.body.getReader()
  /** @type {Uint8Array[]} */
  const chunks = []
  let total = 0
  let truncated = false
  /** Settles the moment the caller aborts, whether or not the stream does. */
  const stopped = new Promise((_, reject) => {
    signal?.addEventListener(
      'abort',
      () => reject(new DOMException('The operation was aborted.', 'AbortError')),
      { once: true },
    )
  })
  for (;;) {
    if (signal?.aborted === true) {
      await reader.cancel().catch(() => {})
      throw new DOMException('The operation was aborted.', 'AbortError')
    }
    const { done, value } = await (signal === undefined
      ? reader.read()
      : Promise.race([reader.read(), stopped]))
    if (done) break
    if (total + value.byteLength > limit) {
      chunks.push(value.subarray(0, Math.max(0, limit - total)))
      total = limit
      truncated = true
      await reader.cancel().catch(() => {})
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const data = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    data.set(chunk, at)
    at += chunk.byteLength
  }
  return { data, truncated }
}

/**
 * GET a page.
 *
 * @param {Fetcher} fetch
 * @param {string} url
 * @param {{ headers: Record<string, string>, signal?: AbortSignal, maxBytes?: number, redirect?: RequestRedirect, redirected?: string }} options
 *   `redirected` is the final address when the caller followed redirects itself
 * @returns {Promise<Download>}
 * @throws {DOMException} AbortError when `signal` aborts
 */
export const get = async (
  fetch,
  url,
  { headers, signal, maxBytes = DEFAULT_MAX_BYTES, redirect = 'follow', redirected },
) => {
  const response = await fetch(url, { headers, redirect, signal })
  const contentTypeHeader = response.headers.get('content-type') ?? ''
  const body = await readBytes(response, maxBytes, signal)
  const type = mediaType(contentTypeHeader)
  let text = ''
  if (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type.includes('xml') ||
    type === 'application/javascript' ||
    type === ''
  ) {
    text = new TextDecoder(charset(contentTypeHeader)).decode(body.data, { stream: body.truncated })
  }
  return {
    status: response.status,
    url: redirected ?? (response.url === '' ? url : response.url),
    headers: response.headers,
    contentType: type,
    text,
    data: body.data,
    bytes: body.data.byteLength,
    truncated: body.truncated,
    setCookies: (response.headers.getSetCookie?.() ?? []).flatMap((value) =>
      value.split(/,(?=\s*[^;,\s=]+=)/).map((each) => each.trim()),
    ),
  }
}
