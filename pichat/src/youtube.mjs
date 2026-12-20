/**
 * YouTube without yt-dlp: one video's details and its caption tracks,
 * straight from the innertube API the players themselves use. Three small
 * requests where yt-dlp needs its Python runtime and a dozen: the embed
 * page, which hands out the session YouTube trusts; the player API, asked
 * of the clients that answer without a player script; then the caption
 * track itself. The session lasts many videos, so the second video costs
 * two requests.
 *
 * What YouTube gates, measured on this phone (2026-12): the player API
 * refuses most videos with "Sign in to confirm you're not a bot" unless
 * the request carries a visitor token minted by a real page; caption URLs
 * from the web watch page download empty without a proof-of-origin token;
 * the `tlang` translation of a track is throttled with 429. So the token
 * comes from the embed page, the tracks come from the visionOS/iOS/Android
 * clients, and a language is read only where a track exists for it.
 *
 * @typedef {{ status: number, text(): Promise<string>, arrayBuffer(): Promise<ArrayBuffer | SharedArrayBuffer> }} FetchResponse
 * @typedef {(url: string, init?: { method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal }) => Promise<FetchResponse>} Fetcher
 * @typedef {{ at: number, visitor: string }} Session
 * @typedef {{ number: number, userAgent: string, client: Record<string, unknown> }} Client
 * @typedef {{
 *   id: string, url: string, title: string, channel: string, durationSeconds: number | null,
 *   views: number | null, likes: number | null, publishedAt: string | null, description: string,
 *   live: boolean, tracks: import('./captions.mjs').Track[],
 *   storyboards: import('./storyboards.mjs').Storyboard[]
 * }} VideoInfo
 * @typedef {{ id: string, url: string, title: string, channel: string, durationSeconds: number | null, views: number | null, published: string | null }} SearchHit
 */

import { cuesOfJson3 } from './captions.mjs'
import { storyboardsOf } from './storyboards.mjs'

/** A YouTube video id: eleven characters of the URL alphabet. */
const ID = /^[A-Za-z0-9_-]{11}$/

/** The innertube key every web player sends; it is public, and in the page source. */
const API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8'
const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player'
const SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search'
const EMBED_URL = 'https://www.youtube.com/embed/'

/** The oldest video on YouTube, stable as the ground: the embed page a search mints its session from. */
const SEED_VIDEO = 'jNQXAC9IVRw'

/** A search lists this many videos at most, whichever client answered. */
const SEARCH_HITS = 10

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
const SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'

/**
 * The clients the player API is asked of, in order. Each serves what the
 * ones before it refuse: visionOS answers most videos in one request, iOS
 * and Android the videos marked made for kids, which visionOS will not
 * serve at all. The versions are the ones yt-dlp ships with; YouTube
 * moves them every few weeks, and an old one still answers for a long time.
 */
const CLIENTS = [
  {
    number: 101,
    userAgent: SAFARI,
    client: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
    },
  },
  {
    number: 5,
    userAgent: 'com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    client: {
      clientName: 'IOS',
      clientVersion: '21.26.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
    },
  },
  {
    number: 3,
    userAgent: 'com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip',
    client: {
      clientName: 'ANDROID',
      clientVersion: '21.26.364',
      androidSdkVersion: 30,
      osName: 'Android',
      osVersion: '11',
    },
  },
  {
    number: 28,
    userAgent:
      'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.65.10',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
    },
  },
]

/**
 * The web client: it is refused for playback without a player script, but
 * it is the only one that tells when a video was published and how many
 * liked it.
 */
const WEB = {
  number: 1,
  userAgent: CHROME,
  client: { clientName: 'WEB', clientVersion: '2.20261206.00.00' },
}

/** How long a session minted by the embed page is reused before minting another. */
const SESSION_TTL_MS = 15 * 60_000

/** Caption downloads start at least this far apart: in a burst YouTube throttles them (429). */
const CAPTION_SPACING_MS = 400

/** A throttled request waits this long before its one retry. */
const RETRY_DELAY_MS = 1500

/** One request of the fast path may take this long, twice at most. */
const REQUEST_TIMEOUT_MS = 8000

/**
 * Why a video could not be watched.
 *
 * `unavailable`: gone, private, or not served to anyone; `blocked`:
 * YouTube wants a sign-in; `network`: nothing answered.
 */
export class VideoError extends Error {
  /**
   * @param {'unavailable' | 'blocked' | 'network'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message)
    this.name = 'VideoError'
    this.code = code
  }
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>} the value itself when it is an object, else an empty one
 */
const record = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}

/**
 * @param {unknown} value
 * @returns {unknown[]} the value itself when it is an array, else an empty one
 */
const array = (value) => (Array.isArray(value) ? value : [])

/**
 * @param {unknown} value
 * @returns {string} the value itself when it is a string, else nothing
 */
const text = (value) => (typeof value === 'string' ? value : '')

/**
 * A number out of a count YouTube sends as a string, or null.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
const count = (value) => {
  const n = Number(value)
  return typeof value !== 'undefined' &&
    value !== null &&
    value !== '' &&
    Number.isFinite(n) &&
    n >= 0
    ? n
    : null
}

/**
 * The video id in a YouTube link, whichever form it takes.
 *
 * @param {string} host
 * @param {string} pathname
 * @param {URLSearchParams} params
 * @returns {string | null}
 */
const idIn = (host, pathname, params) => {
  if (host === 'youtu.be') return pathname.split('/')[1] ?? null
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (pathname === '/watch') return params.get('v')
    return (
      /^\/(?:shorts|live|embed|v|e)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/.exec(pathname)?.[1] ?? null
    )
  }
  return null
}

/**
 * Where a link's `t=` (or `start=`) opens the video.
 *
 * @param {string} raw
 * @returns {number | null}
 */
const startOf = (raw) => {
  const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(raw)
  if (
    parts === null ||
    (parts[1] === undefined && parts[2] === undefined && parts[3] === undefined)
  )
    return null
  const minutes = Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0)
  return (minutes * 60 + Number(parts[3] ?? 0)) * 1000
}

/**
 * The video a string points at: a YouTube link in any of its forms, or a
 * bare video id; `startMs` is where the link's `t=` opens it, if it has one.
 *
 * @param {string} input
 * @returns {{ id: string, startMs: number | null } | null} null for a playlist, another site, or anything that is not one video
 */
export const videoReference = (input) => {
  const trimmed = input.trim()
  if (ID.test(trimmed)) return { id: trimmed, startMs: null }
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
  const id = idIn(host, url.pathname, url.searchParams)
  if (id === null || !ID.test(id)) return null
  const inHash = /^#t=([\dhms]+)$/.exec(url.hash)
  const at =
    startOf(url.searchParams.get('t') ?? '') ??
    startOf(url.searchParams.get('start') ?? '') ??
    (inHash === null ? null : startOf(inHash[1] ?? ''))
  return { id, startMs: at }
}

/** YouTube links as they stand in a message: anything up to the next space, minus the punctuation that trails them. */
const LINK =
  /(?:https?:\/\/)?(?:www\.|m\.|music\.)?youtu(?:\.be|be\.com|be-nocookie\.com)\/[^\s<>"'`]+/gi

/**
 * The videos a message links to, each once, in the order they appear.
 *
 * @param {string} text
 * @returns {Array<{ id: string, startMs: number | null }>}
 */
export const videoReferences = (text) => {
  /** @type {Map<string, { id: string, startMs: number | null }>} */
  const found = new Map()
  for (const [raw] of text.matchAll(LINK)) {
    const reference = videoReference(raw.replace(/[.,;:!?)\]}>'"]+$/, ''))
    if (reference !== null && !found.has(reference.id)) found.set(reference.id, reference)
  }
  return [...found.values()]
}

/**
 * A caption URL asked for in a given format, whatever format it names.
 *
 * @param {string} url
 * @param {string} format
 * @returns {string}
 */
export const withFormat = (url, format) =>
  /[?&]fmt=/.test(url)
    ? url.replace(/([?&])fmt=[^&]*/, `$1fmt=${format}`)
    : `${url}${url.includes('?') ? '&' : '?'}fmt=${format}`

/**
 * The text of a renderer's first run, else its simple text.
 *
 * @param {Record<string, unknown>} node
 * @returns {string}
 */
const runText = (node) => {
  const self = record(node)
  return text(record(array(self.runs)[0]).text) || text(self.simpleText)
}

/**
 * Seconds in a clock YouTube prints as `3:53` or `1:02:03`.
 *
 * @param {string} clockText
 * @returns {number | null}
 */
const secondsOf = (clockText) => {
  const parts = clockText.split(':').map(Number)
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !Number.isFinite(part)))
    return null
  const [hours = 0, minutes, seconds] = parts.length === 3 ? parts : [0, ...parts]
  if (minutes === undefined || seconds === undefined) return null
  return (hours * 60 + minutes) * 60 + seconds
}

/**
 * Every video in an answer, wherever the sections hide it: the desktop
 * client answers with `videoRenderer`, the mobile ones with
 * `compactVideoRenderer`.
 *
 * @param {unknown} node
 * @param {Record<string, unknown>[]} [into]
 * @returns {Record<string, unknown>[]}
 */
const videoRenderers = (node, into = []) => {
  const self = record(node)
  const renderer = record(self.videoRenderer ?? self.compactVideoRenderer)
  if (text(renderer.videoId) !== '') into.push(renderer)
  for (const value of Object.values(self)) {
    if (Array.isArray(value)) for (const entry of value) videoRenderers(entry, into)
    else if (value !== null && typeof value === 'object') videoRenderers(value, into)
  }
  return into
}

/**
 * A search hit out of a videoRenderer.
 *
 * @param {Record<string, unknown>} renderer
 * @returns {SearchHit | null}
 */
const hitFrom = (renderer) => {
  const id = text(renderer.videoId)
  if (id === '') return null
  return {
    id,
    url: `https://www.youtube.com/watch?v=${id}`,
    title: runText(record(renderer.title)),
    channel: runText(record(renderer.ownerText)) || runText(record(renderer.longBylineText)),
    durationSeconds: secondsOf(runText(record(renderer.lengthText))),
    views: count(runText(record(renderer.viewCountText)).replace(/\D/g, '')),
    published: runText(record(renderer.publishedTimeText)) || null,
  }
}

/**
 * @returns {DOMException}
 */
const aborted = () => new DOMException('The operation was aborted', 'AbortError')

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * YouTube's video details and caption tracks, fast.
 *
 * @param {{
 *   fetch: Fetcher,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   timeoutMs?: number,
 *   sessionTtlMs?: number,
 *   spacingMs?: number,
 *   retryDelayMs?: number,
 * }} deps `now` and `sleep` are injectable so specs never wait
 */
export const createYouTube = ({
  fetch,
  now = Date.now,
  sleep: pause = sleep,
  timeoutMs = REQUEST_TIMEOUT_MS,
  sessionTtlMs = SESSION_TTL_MS,
  spacingMs = CAPTION_SPACING_MS,
  retryDelayMs = RETRY_DELAY_MS,
}) => {
  /** @type {Session | null} */
  let session = null
  /** The caption downloads still waiting their turn. */
  let captionQueue = /** @type {Promise<unknown>} */ (Promise.resolve())
  let lastCaptionAt = Number.NEGATIVE_INFINITY

  /**
   * One request, tried once more when the network drops, the server
   * faults, or YouTube throttles; a throttle waits the longer retry.
   * Aborting ends it at once.
   *
   * @param {string} url
   * @param {{ method?: string, headers?: Record<string, string>, body?: string }} init
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<FetchResponse>}
   */
  const request = async (url, init, signal) => {
    for (let attempt = 1; ; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs)
      const timed = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      try {
        const response = await fetch(url, { ...init, signal: timed })
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          await pause(response.status === 429 ? retryDelayMs : retryDelayMs / 5)
          continue
        }
        return response
      } catch (error) {
        if (signal?.aborted === true) throw aborted()
        if (attempt >= 2)
          throw new VideoError(
            'network',
            `YouTube did not answer: ${error instanceof Error ? error.message : String(error)}`,
          )
        await pause(retryDelayMs / 5)
      }
    }
  }

  /**
   * Mint a session: the embed page of any video hands out the visitor
   * token the player API then trusts.
   *
   * @param {string} id
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<string>} the visitor token
   */
  const mintSession = async (id, signal) => {
    const response = await request(
      `${EMBED_URL}${encodeURIComponent(id)}?hl=en`,
      {
        headers: {
          'user-agent': CHROME,
          accept: 'text/html,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.9',
        },
      },
      signal,
    )
    const visitor = /"VISITOR_DATA":"([^"]+)"/.exec(await response.text())?.[1]
    if (response.status !== 200 || visitor === undefined) {
      throw new VideoError(
        'network',
        `YouTube's embed page answered ${response.status === 200 ? 'without a session' : response.status}`,
      )
    }
    session = { visitor, at: now() }
    return visitor
  }

  /**
   * @param {string} id
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<string>}
   */
  const sessionFor = (id, signal) =>
    session !== null && now() - session.at < sessionTtlMs
      ? Promise.resolve(session.visitor)
      : mintSession(id, signal)

  /**
   * Ask the player API as one client would.
   *
   * @param {Client} client
   * @param {string} id
   * @param {string} visitor
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Record<string, unknown>>}
   */
  const player = async (client, id, visitor, signal) => {
    const response = await request(
      `${PLAYER_URL}?key=${API_KEY}&prettyPrint=false`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-youtube-client-name': String(client.number),
          'x-youtube-client-version': String(client.client.clientVersion),
          origin: 'https://www.youtube.com',
          'user-agent': client.userAgent,
          'x-goog-visitor-id': visitor,
          'accept-language': 'en-US,en;q=0.9',
        },
        body: JSON.stringify({
          context: {
            client: {
              ...client.client,
              hl: 'en',
              timeZone: 'UTC',
              utcOffsetMinutes: 0,
              visitorData: visitor,
            },
          },
          videoId: id,
          contentCheckOk: true,
          racyCheckOk: true,
          html5Preference: 'HTML5_PREF_WANTS',
        }),
      },
      signal,
    )
    if (response.status !== 200)
      throw new VideoError('network', `YouTube's player API answered ${response.status}`)
    try {
      return record(JSON.parse(await response.text()))
    } catch {
      throw new VideoError('network', "YouTube's player API sent something that is not JSON")
    }
  }

  /**
   * @param {Record<string, unknown>} answer
   * @returns {string} OK, UNPLAYABLE, ERROR, LOGIN_REQUIRED…
   */
  const statusOf = (answer) => text(record(answer.playabilityStatus).status)

  /**
   * @param {Record<string, unknown>} answer
   * @returns {string} YouTube's reason for a refusal, as a person reads it
   */
  const reasonOf = (answer) => text(record(answer.playabilityStatus).reason)

  /**
   * The video's details out of the first answer that served it, with the
   * publish date and the likes when the web client told them.
   *
   * @param {string} id
   * @param {Record<string, unknown>} served
   * @param {Record<string, unknown> | null} web
   * @returns {VideoInfo}
   */
  const infoFrom = (id, served, web) => {
    const details = record(served.videoDetails)
    const published = record(record(record(web).microformat).playerMicroformatRenderer)
    const list = record(record(served.captions).playerCaptionsTracklistRenderer)
    const audio = record(array(list.audioTracks)[0])
    const own = count(audio.defaultCaptionTrackIndex)
    /** @type {import('./captions.mjs').Track[]} */
    const tracks = array(list.captionTracks).flatMap((entry, index) => {
      const track = record(entry)
      const url = text(track.baseUrl)
      const code = text(track.languageCode)
      if (url === '' || code === '') return []
      const name = text(record(track.name).simpleText)
      return [
        {
          code,
          kind:
            track.kind === 'asr' ? /** @type {const} */ ('auto') : /** @type {const} */ ('manual'),
          name: name === '' ? code : name,
          url,
          ext: 'json3',
          ...(index === own ? { default: true } : {}),
        },
      ]
    })
    const publishDate = text(published.publishDate)
    const durationSeconds = count(details.lengthSeconds)
    return {
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title: text(details.title),
      channel: text(details.author),
      durationSeconds,
      views: count(details.viewCount),
      likes: count(published.likeCount),
      publishedAt: /^\d{4}-\d{2}-\d{2}/.test(publishDate) ? publishDate.slice(0, 10) : null,
      description: text(details.shortDescription),
      live: details.isLiveContent === true,
      tracks,
      storyboards: storyboardsOf(
        text(record(record(served.storyboards).playerStoryboardSpecRenderer).spec),
        durationSeconds,
      ),
    }
  }

  /**
   * Caption downloads one at a time, `spacingMs` apart at least: asked in
   * a burst, YouTube throttles them.
   *
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  const spaced = (task) => {
    const run = captionQueue.then(async () => {
      const wait = lastCaptionAt + spacingMs - now()
      if (wait > 0) await pause(wait)
      lastCaptionAt = now()
      return task()
    })
    captionQueue = run.catch(() => undefined)
    return run
  }

  return {
    /**
     * A video's details and caption tracks, with the URLs to download each.
     * The first client to serve the video wins; when YouTube asks for a
     * sign-in the session is minted once more and the client asked again.
     * The web client is asked once in parallel for the publish date.
     *
     * @param {string} id
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<VideoInfo>}
     * @throws {VideoError} `unavailable` when no client serves the video,
     *   `blocked` when they all want a sign-in, `network` when nothing answers
     */
    async lookup(id, signal = undefined) {
      let visitor = await sessionFor(id, signal)
      let renewed = false
      /** @type {Array<{ answer: Record<string, unknown>, status: string }>} */
      const answers = []
      /** @type {Promise<Record<string, unknown> | null> | null} */
      let web = null
      for (const client of CLIENTS) {
        const asked = player(client, id, visitor, signal)
        web ??= player(WEB, id, visitor, signal).catch(() => null)
        let answer = await asked
        if (statusOf(answer) === 'LOGIN_REQUIRED' && !renewed) {
          renewed = true
          visitor = await mintSession(id, signal)
          answer = await player(client, id, visitor, signal)
        }
        answers.push({ answer, status: statusOf(answer) })
        if (statusOf(answer) === 'OK') return infoFrom(id, answer, await (web ?? null))
      }
      const reasons = answers.map((each) => reasonOf(each.answer)).filter((reason) => reason !== '')
      const reason = reasons[0] ?? 'YouTube would not serve this video'
      throw new VideoError(
        answers.some((each) => each.status === 'LOGIN_REQUIRED') ? 'blocked' : 'unavailable',
        reason,
      )
    },

    /**
     * Videos YouTube's own search serves for a query, the clients asked in
     * the same order as a watch's and the same session trusted. The first
     * client whose answer holds videos wins.
     *
     * @param {string} query
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<SearchHit[]>}
     * @throws {VideoError} `network` when no client sends a video
     */
    async search(query, signal = undefined) {
      const visitor = await sessionFor(SEED_VIDEO, signal)
      /** @type {string[]} */
      const reasons = []
      for (const client of CLIENTS) {
        const response = await request(
          `${SEARCH_URL}?key=${API_KEY}&prettyPrint=false`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-youtube-client-name': String(client.number),
              'x-youtube-client-version': String(client.client.clientVersion),
              origin: 'https://www.youtube.com',
              'user-agent': client.userAgent,
              'x-goog-visitor-id': visitor,
              'accept-language': 'en-US,en;q=0.9',
            },
            body: JSON.stringify({
              context: {
                client: {
                  ...client.client,
                  hl: 'en',
                  timeZone: 'UTC',
                  utcOffsetMinutes: 0,
                  visitorData: visitor,
                },
              },
              query,
            }),
          },
          signal,
        )
        if (response.status !== 200) {
          reasons.push(`client ${client.number} answered ${response.status}`)
          continue
        }
        let answer
        try {
          answer = JSON.parse(await response.text())
        } catch {
          reasons.push(`client ${client.number} sent something that is not JSON`)
          continue
        }
        const hits = videoRenderers(answer).flatMap((renderer) => {
          const one = hitFrom(renderer)
          return one === null ? [] : [one]
        })
        if (hits.length > 0) return hits.slice(0, SEARCH_HITS)
        reasons.push(`client ${client.number} sent no videos`)
      }
      throw new VideoError('network', `YouTube's search sent nothing: ${reasons.join('; ')}`)
    },

    /**
     * One caption track as timed lines.
     *
     * @param {import('./captions.mjs').Track} track
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<import('./captions.mjs').Cue[]>}
     * @throws {VideoError} `network` when the track does not download
     */
    async captions(track, signal = undefined) {
      return spaced(async () => {
        const response = await request(
          withFormat(track.url, 'json3'),
          { headers: { 'user-agent': SAFARI } },
          signal,
        )
        const text = await response.text()
        if (response.status !== 200)
          throw new VideoError('network', `YouTube answered ${response.status} for the captions`)
        if (text.trim() === '')
          throw new VideoError('network', 'YouTube answered nothing for the captions')
        let cues
        try {
          cues = cuesOfJson3(JSON.parse(text))
        } catch {
          throw new VideoError('network', 'YouTube sent captions that are not JSON')
        }
        if (cues.length === 0)
          throw new VideoError('network', 'YouTube sent captions with no words in them')
        return cues
      })
    },

    /**
     * The sheets of one storyboard level, as the JPEGs YouTube serves
     * them, fetched together.
     *
     * @param {import('./storyboards.mjs').Storyboard} level
     * @param {AbortSignal | undefined} [signal]
     * @returns {Promise<Buffer[]>}
     * @throws {VideoError} `network` when a sheet does not download
     */
    async sheets(level, signal = undefined) {
      const sheet = async (/** @type {string} */ url) => {
        const response = await request(url, { headers: { 'user-agent': SAFARI } }, signal)
        if (response.status !== 200)
          throw new VideoError(
            'network',
            `YouTube answered ${response.status} for a storyboard sheet`,
          )
        const bytes = Buffer.from(await response.arrayBuffer())
        if (bytes.length === 0)
          throw new VideoError('network', 'YouTube answered an empty storyboard sheet')
        return bytes
      }
      return Promise.all(level.sheets.map(sheet))
    },
  }
}
