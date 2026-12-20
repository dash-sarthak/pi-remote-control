/**
 * The public archives that keep copies of pages: archive.today, which its
 * readers save paywalled articles into within hours, and the Internet
 * Archive's Wayback Machine. When a site answers a fetch with its free part
 * only, an archive often holds the whole page as a subscriber's browser saw
 * it — this is where Bypass Paywalls Clean turns for the sites it marks
 * "fetch from archive.is".
 *
 * @typedef {Object} ArchiveCopy
 * @property {'archive.today' | 'wayback'} service
 * @property {string} url the address the copy was read from
 * @property {string} original the page's own address
 * @property {string} saved when the copy was made, as ISO 8601
 * @property {string} html the saved page
 */

import { BROWSER_HEADERS, DEFAULT_MAX_BYTES, get } from './http.mjs'

/** archive.today answers on several domains; one database behind them. */
const TODAY = ['archive.ph', 'archive.is', 'archive.li']

/** The Wayback Machine's availability API. */
const AVAILABLE = 'https://archive.org/wayback/available'

/** The redirect archive.today sends when it has a snapshot: a timestamp, then the page's address. */
const SNAPSHOT = /^https:\/\/archive\.[a-z]{2,}\/(\d{12,14})\/(.+)$/

/**
 * `20261214044533` as `2026-12-14T04:45:33Z`.
 *
 * @param {string} stamp
 * @returns {string}
 */
const iso = (stamp) =>
  `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`

/**
 * The archives, over a given fetch.
 *
 * @param {{ fetch: import('./http.mjs').Fetcher, timeoutMs?: number, maxBytes?: number }} deps
 */
export const createArchives = ({ fetch, timeoutMs = 15_000, maxBytes = DEFAULT_MAX_BYTES }) => {
  /**
   * A signal that gives up after `timeoutMs`, or when the caller does.
   *
   * @param {AbortSignal | undefined} signal
   * @returns {AbortSignal}
   */
  const limited = (signal) =>
    signal === undefined
      ? AbortSignal.timeout(timeoutMs)
      : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])

  /**
   * @param {string} url
   * @param {AbortSignal | undefined} signal
   * @param {number} cap
   * @param {RequestRedirect} [redirect]
   * @returns {Promise<import('./http.mjs').Download>}
   */
  const page = (url, signal, cap, redirect = 'follow') =>
    get(fetch, url, { headers: BROWSER_HEADERS, signal: limited(signal), maxBytes: cap, redirect })

  /**
   * archive.today's newest snapshot of a page, or null when it has none.
   * Only a snapshot counts: nothing here ever asks archive.today to save a
   * page, which would take its time and its crawler's.
   *
   * @param {string} url
   * @param {AbortSignal | undefined} [signal]
   * @returns {Promise<ArchiveCopy | null>}
   */
  const archiveToday = async (url, signal) => {
    const key = url.split(/[#?]/)[0] ?? url
    for (const domain of TODAY) {
      try {
        const asked = await page(`https://${domain}/newest/${key}`, signal, 200_000, 'manual')
        if (signal?.aborted === true) return null
        const location = asked.headers.get('location')
        if (asked.status >= 300 && asked.status < 400 && location !== null) {
          const match = SNAPSHOT.exec(location)
          if (match === null) return null
          const copy = await page(location, signal, maxBytes)
          return copy.status === 200
            ? {
                service: 'archive.today',
                url: location,
                original: match[2] ?? url,
                saved: iso(match[1] ?? ''),
                html: copy.text,
              }
            : null
        }
        if (asked.status === 200 || asked.status === 404) return null
      } catch {
        if (signal?.aborted === true) return null
      }
    }
    return null
  }

  /**
   * The Wayback Machine's closest snapshot of a page, as it was saved.
   *
   * @param {string} url
   * @param {AbortSignal | undefined} [signal]
   * @returns {Promise<ArchiveCopy | null>}
   */
  const wayback = async (url, signal) => {
    try {
      const answer = await page(`${AVAILABLE}?url=${encodeURIComponent(url)}`, signal, 100_000)
      if (answer.status !== 200) return null
      const closest = JSON.parse(answer.text)?.['archived_snapshots']?.['closest']
      const stamp = closest?.['timestamp']
      if (closest?.['available'] !== true || typeof stamp !== 'string') return null
      const copy = await page(`https://web.archive.org/web/${stamp}id_/${url}`, signal, maxBytes)
      return copy.status === 200
        ? { service: 'wayback', url: copy.url, original: url, saved: iso(stamp), html: copy.text }
        : null
    } catch {
      return null
    }
  }

  return {
    archiveToday,
    wayback,
    /**
     * The newest copy either archive holds, archive.today first.
     *
     * @param {string} url
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<ArchiveCopy | null>}
     */
    newest: async (url, signal) =>
      (await archiveToday(url, signal)) ?? (await wayback(url, signal)),
  }
}
