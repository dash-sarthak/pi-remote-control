/**
 * SponsorBlock: the crowd's map of the parts of a video that are not its
 * content — sponsors, intros, self-promotion. One anonymous request, no
 * key; what it returns lets the pre-pick down-weight or skip those spans
 * and lets the transcript name them. The service is optional: when it is
 * down, the caller shrugs and watches without it.
 *
 * @typedef {{ category: string, startMs: number, endMs: number }} Segment
 * @typedef {(url: string, init?: { headers?: Record<string, string>, signal?: AbortSignal }) => Promise<{ status: number, text(): Promise<string> }>} Fetcher
 */

import { VideoError } from './youtube.mjs'

/** The categories that interrupt a video, as SponsorBlock names them. */
export const CATEGORIES = /** @type {const} */ ([
  'sponsor',
  'intro',
  'outro',
  'selfpromo',
  'preview',
  'interaction',
  'music_offtopic',
  'filler',
])

/** One request gets this long; nobody waits on SponsorBlock. */
export const REQUEST_TIMEOUT_MS = 4000

const API = 'https://sponsor.ajay.app/api/skipSegments'

const LABELS = /** @type {Record<string, string>} */ ({
  sponsor: 'Sponsor',
  intro: 'Intro',
  outro: 'Outro',
  selfpromo: 'Self-promotion',
  preview: 'Preview',
  interaction: 'Interaction reminder',
  music_offtopic: 'Non-music',
  filler: 'Filler',
})

/**
 * A category as a person reads it; one not known here keeps its name.
 *
 * @param {string} category
 * @returns {string}
 */
export const segmentLabel = (category) => LABELS[category] ?? category

/**
 * @param {unknown} value
 * @returns {Segment | null} a segment out of SponsorBlock's answer, or null for anything else
 */
const segmentOf = (value) => {
  if (value === null || typeof value !== 'object') return null
  const entry = /** @type {{ segment?: unknown, category?: unknown, actionType?: unknown }} */ (
    value
  )
  const [start, end] = Array.isArray(entry.segment) ? entry.segment : []
  if (typeof start !== 'number' || typeof end !== 'number' || typeof entry.category !== 'string') {
    return null
  }
  if (entry.actionType !== 'skip' && entry.actionType !== 'full') return null
  if (end <= start || start < 0) return null
  return { category: entry.category, startMs: start * 1000, endMs: end * 1000 }
}

/**
 * SponsorBlock's segments for videos.
 *
 * @param {{ fetch: Fetcher, sleep?: (ms: number) => Promise<void>, timeoutMs?: number }} deps
 *   `sleep` is injectable so specs never wait
 */
export const createSponsorBlock = ({
  fetch,
  sleep: pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = REQUEST_TIMEOUT_MS,
}) => {
  /**
   * The skip segments of a video, in time order.
   *
   * @param {string} id a YouTube video id
   * @param {AbortSignal | undefined} [signal]
   * @returns {Promise<Segment[]>}
   * @throws {VideoError} `network` when the service does not answer, or answers something else
   */
  const segments = async (id, signal = undefined) => {
    const url = `${API}?videoID=${encodeURIComponent(id)}&categories=${encodeURIComponent(JSON.stringify(CATEGORIES))}`
    for (let attempt = 1; ; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs)
      const timed = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      try {
        const response = await fetch(url, {
          headers: { accept: 'application/json', 'user-agent': 'pichat/0.1' },
          signal: timed,
        })
        if (response.status >= 500 && attempt < 2) {
          await pause(500)
          continue
        }
        if (response.status !== 200)
          throw new VideoError('network', `SponsorBlock answered ${response.status}`)
        let parsed
        try {
          parsed = JSON.parse(await response.text())
        } catch {
          throw new VideoError('network', 'SponsorBlock sent something that is not JSON')
        }
        if (!Array.isArray(parsed))
          throw new VideoError('network', 'SponsorBlock sent something that is not a list')
        return parsed
          .map(segmentOf)
          .flatMap((segment) => (segment === null ? [] : [segment]))
          .sort((a, b) => a.startMs - b.startMs)
      } catch (error) {
        if (signal?.aborted === true)
          throw new VideoError('network', 'SponsorBlock was not asked: aborted')
        if (error instanceof VideoError) throw error
        if (attempt >= 2)
          throw new VideoError(
            'network',
            `SponsorBlock did not answer: ${error instanceof Error ? error.message : String(error)}`,
          )
        await pause(300)
      }
    }
  }

  return { segments }
}
