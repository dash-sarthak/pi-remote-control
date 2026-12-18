/**
 * The pre-turn pick: what a message about a video is shown of it, chosen
 * on the phone before the model reads the message. The phone holds the
 * transcript, so it picks **when** — the moments the message's words are
 * said at, clustered into a window; the model, which has the eyes, picks
 * **where** with `video_frame`. Every user message that refers to a
 * watched video gets its densest window as sharp frames (or the
 * storyboard sheets until the video is indexed), the other mentions as a
 * strip of tiles, and a line saying what was sent and why. A follow-up
 * with no words of its own ("zoom there") resolves against the window
 * sent last and the times the model cited in its reply.
 *
 * @typedef {{ startMs: number, endMs: number, text: string, terms: string[] }} Hit a transcript paragraph holding a term
 * @typedef {{ fromMs: number, toMs: number, hits: Hit[] }} Cluster
 * @typedef {{ category: string, startMs: number, endMs: number }} Segment
 * @typedef {{ key: string, window: { fromMs: number, toMs: number }, reply: string }} State what a chat was last shown
 * @typedef {{
 *   basis: 'terms' | 'cited times' | 'last window' | 'upload', text: string, terms: string[],
 *   window: Cluster, also: Cluster[], skipped: Array<{ cluster: Cluster, segment: Segment }>,
 *   inside: Segment[], cited: number[],
 * }} Pick
 * @typedef {{ data: string, mimeType: string }} WireImage
 * @typedef {{ role: string, text?: string, content?: Array<Record<string, unknown>> }} Spoken a chat message as the UI sees it
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { clock, pickTrack } from './captions.mjs'
import { videoReferences, videoReference } from './youtube.mjs'

/** The most a chat may be shown per message, photos included (`MAX_PHOTOS` in `public/photo-size.js`). */
export const MAX_IMAGES = 10

/** Hits less than this far apart are about the same stretch. */
export const GAP_MS = 90_000

/** A cited time widens the window this far either side. */
const CITED_BEFORE_MS = 3000
const CITED_AFTER_MS = 8000

/** Words that carry no meaning of their own in a question. */
const STOPWORDS = new Set(
  (
    'a about above after again all also am an and any are as at be been before being below between both but by ' +
    'can could did do does doing done down during each few for from further had has have having he her here hers ' +
    'him his how i if in into is it its just me more most my no nor not now of off on once only or other our out ' +
    'over own same she should so some such than that the their them then there these they this those through to ' +
    'too under until up very was we were what when where which while who whom why will with would you your yours ' +
    'say says said tell tells told give gives gave zoom closer bit little please thanks thank ok okay hey hi hello one ones ' +
    'explain explains explained describe describes summarize summary verify verifies verified check stuff thing things also see can me'
  ).split(' '),
)

/** Words about the video or the looking, which would match every message about it. */
const VIDEO_WORDS = new Set(
  (
    'video videos watch watched watching link minute minutes min second seconds sec timestamp frame frames crop ' +
    'crops screen picture image scene scenes clip clips part section segment segments moment moments time times ' +
    'show showing look looking see seeing youtube youtu be http https com www opening ending beginning start end middle intro outro'
  ).split(' '),
)

/**
 * The words a message is searched by: lowercase, possessives stripped
 * ("horse's" is "horse"), links and clock times dropped, the words that
 * carry nothing and the words about video left out.
 *
 * @param {string} text
 * @returns {string[]}
 */
export const termsOf = (text) => {
  const words = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:\byoutu\.be\/|v=)[A-Za-z0-9_-]+/g, ' ')
    .replace(/(?<!\w)(?:(\d{1,2}):)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?(?!\w)/g, ' ')
    .toLowerCase()
    .replace(/(\w+)'s\b/g, '$1')
  /** @type {string[]} */
  const terms = []
  for (const word of words.match(/[a-z0-9]+/g) ?? []) {
    if (/^\d+$/.test(word) && word.length < 2) continue
    if (word.length < 3 && !/\d/.test(word)) continue
    if (STOPWORDS.has(word) || VIDEO_WORDS.has(word)) continue
    if (!terms.includes(word)) terms.push(word)
  }
  return terms
}

/**
 * The times a model's reply cites, as `[m:ss]`, `m:ss.d` or a `[from-to]`
 * range (both ends), in order.
 *
 * @param {string} reply
 * @returns {number[]} milliseconds
 */
export const citedOf = (reply) =>
  [
    ...reply.matchAll(/(?<![\w:])(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?(?![\w:])/g),
  ].flatMap((found) => {
    if (Number(found[3]) >= 60) return []
    const seconds = Number(found[1] || 0) * 3600 + Number(found[2]) * 60 + Number(found[3])
    return [seconds * 1000 + Number((found[4] ?? '').padEnd(3, '0'))]
  })

/**
 * The hits grouped into the stretches they fall in: hits less than
 * `gapMs` apart are one cluster, which ends where the next transcript
 * paragraph after its last hit starts — not where the hit starts, so
 * what is said after the last match stays in.
 *
 * @param {Hit[]} hits
 * @param {{ starts: number[], durationMs: number, gapMs?: number }} where `starts` is every paragraph's time, in order
 * @returns {Cluster[]}
 */
export const clustersOf = (hits, { starts, durationMs, gapMs = GAP_MS }) => {
  /** @type {Cluster[]} */
  const clusters = []
  for (const hit of [...hits].sort((a, b) => a.startMs - b.startMs)) {
    const last = clusters.at(-1)
    const lastHit = last?.hits.at(-1)
    if (last !== undefined && lastHit !== undefined && hit.startMs - lastHit.startMs <= gapMs) {
      last.hits.push(hit)
      last.toMs = starts.find((start) => start > hit.startMs) ?? durationMs
      continue
    }
    clusters.push({
      fromMs: hit.startMs,
      toMs: starts.find((start) => start > hit.startMs) ?? durationMs,
      hits: [hit],
    })
  }
  return clusters
}

/**
 * The densest cluster: the one with the most hits, the earliest when
 * they tie.
 *
 * @param {Cluster[]} clusters
 * @returns {Cluster}
 */
const densest = (clusters) =>
  [...clusters].sort((a, b) => b.hits.length - a.hits.length || a.fromMs - b.fromMs)[0] ?? {
    fromMs: 0,
    toMs: 0,
    hits: [],
  }

/**
 * What a message is shown of a video: the window and the other mentions
 * when its words are said somewhere; for a follow-up with no words of its
 * own, the times the model cited in its last reply, else the window sent
 * last. A cluster lying inside a sponsor segment is skipped — labelled,
 * not lost — as long as another stands. Nothing is picked for a message
 * about something else, or one that only posts a link.
 *
 * @param {{
 *   text: string, terms: string[], hits: Hit[], starts: number[], durationMs: number, segments: Segment[],
 *   state: State | null, gapMs?: number, upload?: { title: string },
 * }} ask `upload` names a video uploaded with the message itself
 * @returns {Pick | null}
 */
export const pickOf = ({
  text,
  terms,
  hits,
  starts,
  durationMs,
  segments,
  state,
  gapMs,
  upload,
}) => {
  const quoted = text.trim().replace(/\s+/g, ' ').slice(0, 60)
  if (terms.length > 0 && hits.length > 0) {
    const clusters = clustersOf(hits, { starts, durationMs, gapMs })
    const segmentOf = (/** @type {Cluster} */ cluster) =>
      segments.find((segment) =>
        cluster.hits.every((hit) => hit.startMs >= segment.startMs && hit.startMs < segment.endMs),
      )
    const inside = clusters.flatMap((cluster) => {
      const segment = segmentOf(cluster)
      return segment === undefined ? [] : [{ cluster, segment }]
    })
    const standing = clusters.filter((cluster) => segmentOf(cluster) === undefined)
    const kept = standing.length > 0 ? standing : clusters
    const window = densest(kept)
    return {
      basis: 'terms',
      text: quoted,
      terms,
      window,
      also: kept.filter((cluster) => cluster !== window),
      skipped: standing.length > 0 ? inside : [],
      inside: standing.length > 0 ? [] : inside.map((each) => each.segment),
      cited: [],
    }
  }
  if (upload !== undefined && terms.length === 0) {
    return {
      basis: 'upload',
      text: upload.title,
      terms: [],
      window: { fromMs: 0, toMs: durationMs, hits: [] },
      also: [],
      skipped: [],
      inside: [],
      cited: [],
    }
  }
  if (state === null || linkOnly(text)) return null
  const cited = citedOf(state.reply)
  if (cited.length > 0) {
    const from = Math.max(0, Math.min(...cited) - CITED_BEFORE_MS)
    const to = Math.min(durationMs, Math.max(...cited) + CITED_AFTER_MS)
    return {
      basis: 'cited times',
      text: quoted,
      terms: [],
      window: { fromMs: from, toMs: to, hits: [] },
      also: [],
      skipped: [],
      inside: [],
      cited,
    }
  }
  if (state.window.toMs <= state.window.fromMs) return null
  return {
    basis: 'last window',
    text: quoted,
    terms: [],
    window: { ...state.window, hits: [] },
    also: [],
    skipped: [],
    inside: [],
    cited: [],
  }
}

/**
 * Whether a message is nothing but a link (and maybe a clock time): the
 * first watch's job, not the pick's.
 *
 * @param {string} text
 * @returns {boolean}
 */
const linkOnly = (text) =>
  text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?<!\w)(?:\byoutu\.be\/)?[A-Za-z0-9_-]{11}(?!\w)/g, ' ')
    .replace(/(?<!\w)(?:(\d{1,2}):)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?(?!\w)/g, ' ')
    .match(/[A-Za-z]{2,}/g) === null

/**
 * The moments the window is shown at: the times cited, else the hits in
 * the window, spread evenly when there are more than the budget shows.
 *
 * @param {Pick} pick
 * @param {number} count
 * @returns {number[]}
 */
export const momentsOf = (pick, count) => {
  const moments = pick.cited.length > 0 ? pick.cited : pick.window.hits.map((hit) => hit.startMs)
  if (moments.length <= count || count <= 1) return moments.slice(0, Math.max(0, count))
  const step = (moments.length - 1) / (count - 1)
  return Array.from({ length: count }, (_, i) => moments[Math.round(i * step)] ?? 0)
}

/**
 * The line that says what was sent and why.
 *
 * @param {Pick} pick
 * @param {{ frames: number[], size: 'frame' | 'tile', tiles: number[], note?: string }} shown `frames` are the moments shown as pictures, `tiles` the other mentions on the strip
 * @returns {string}
 */
export const provenanceOf = (pick, { frames, size, tiles, note }) => {
  if (pick.basis === 'upload') {
    const how =
      frames.length > 0
        ? `sheets at ${frames.map(clock).join(', ')}${note ? `; ${note}` : ''}`
        : (note ?? 'nothing shown')
    return `[retina] the uploaded video "${pick.text}" → sent ${clock(pick.window.fromMs)}–${clock(pick.window.toMs)} (${how})`
  }
  const lead =
    pick.basis === 'terms'
      ? `terms: ${pick.terms.join(', ')}`
      : pick.basis === 'cited times'
        ? `no terms of its own; the times you cited: ${pick.cited.map(clock).join(', ')}`
        : 'no terms of its own; the last window sent'
  const how =
    frames.length > 0
      ? `${size === 'frame' ? 'frames' : 'tiles'} at ${frames.map(clock).join(', ')}${note ? `; ${note}` : ''}`
      : (note ?? 'nothing shown')
  const parts = [`${lead} · sent ${clock(pick.window.fromMs)}–${clock(pick.window.toMs)} (${how})`]
  if (pick.also.length > 0) {
    parts.push(
      `also mentioned: ${pick.also.map((cluster) => clock(cluster.fromMs)).join(', ')} (${tiles.length > 0 ? 'tiles' : 'not shown'})`,
    )
  }
  if (pick.skipped.length > 0) {
    parts.push(
      `skipped: ${pick.skipped.map(({ segment }) => `${segmentLabel(segment.category)} ${clock(segment.startMs)}–${clock(segment.endMs)}`).join(', ')}`,
    )
  }
  return `[retina] "${pick.text}" → ${parts.join(' · ')}`
}

/** @param {string} category */
const segmentLabel = (category) =>
  ({ sponsor: 'sponsor', intro: 'intro', outro: 'outro', selfpromo: 'self-promotion' })[category] ??
  category

/**
 * How generous the pick is, by the chat's context: a small chat is shown
 * little and left to zoom; a large one gets most of the window.
 *
 * @param {number | null} tokens the chat's context, when pi knows it
 * @returns {{ frames: number, size: 'frame' | 'tile', tiles: number }}
 */
export const budgetOf = (tokens) =>
  tokens !== null && tokens <= 30_000
    ? { frames: 2, size: 'frame', tiles: 4 }
    : tokens !== null && tokens > 100_000
      ? { frames: 8, size: 'frame', tiles: 8 }
      : { frames: 4, size: 'frame', tiles: 6 }

/**
 * The FTS5 index of a video's transcript: one row per paragraph with its
 * time, stemmed. Written when there is none.
 *
 * @param {string} root
 * @param {string} key
 * @param {import('./captions.mjs').Paragraph[]} cues
 * @returns {Promise<string>} the index file
 */
const cueIndex = async (root, key, cues) => {
  const file = join(root, key, 'cues.sqlite')
  await mkdir(join(root, key), { recursive: true })
  const probe = new DatabaseSync(file)
  let present = true
  try {
    probe.prepare('SELECT count(*) AS n FROM cues').get()
  } catch {
    present = false
  } finally {
    probe.close()
  }
  if (present) return file
  const db = new DatabaseSync(file)
  try {
    db.exec('DROP TABLE IF EXISTS cues')
    db.exec(
      "CREATE VIRTUAL TABLE cues USING fts5(text, startMs UNINDEXED, tokenize = 'porter unicode61 remove_diacritics 2')",
    )
    const insert = db.prepare('INSERT INTO cues (text, startMs) VALUES (?, ?)')
    db.exec('BEGIN')
    for (const cue of cues) insert.run(cue.text, cue.startMs)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  return file
}

/**
 * The paragraphs holding any of the terms, with the terms each holds.
 *
 * @param {string} file a cue index
 * @param {string[]} terms
 * @returns {Hit[]}
 */
const hitsOf = (file, terms) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    /** @type {Map<number, Hit>} */
    const found = new Map()
    for (const term of terms) {
      const rows = /** @type {Array<{ rowid: number, text: string, startMs: number }>} */ (
        db
          .prepare('SELECT rowid, text, startMs FROM cues WHERE cues MATCH ? ORDER BY startMs')
          .all(`"${term.replaceAll('"', '')}"`)
      )
      for (const row of rows) {
        const hit = found.get(row.rowid) ?? {
          startMs: row.startMs,
          endMs: row.startMs,
          text: row.text,
          terms: [],
        }
        hit.terms.push(term)
        found.set(row.rowid, hit)
      }
    }
    return [...found.values()].sort((a, b) => a.startMs - b.startMs)
  } finally {
    db.close()
  }
}

/**
 * The video a message is about: the one it links to, else the one the
 * chat last watched or looked at.
 *
 * @param {string} text
 * @param {Spoken[]} transcript
 * @param {string[]} [uploads] videos uploaded with the message, by key
 * @returns {string | null} the video's key, as the watch tool keeps it
 */
export const videoKeyOf = (text, transcript, uploads = []) => {
  if (uploads.length > 0) return uploads[0] ?? null
  const linked = videoReferences(text)[0]
  if (linked !== undefined) return linked.id
  for (const message of [...transcript].reverse()) {
    if (message.role === 'user' && typeof message.text === 'string') {
      const uploaded = uploadedKey(message.text)
      if (uploaded !== null) return uploaded
    }
    if (message.role !== 'assistant') continue
    for (const block of [...(message.content ?? [])].reverse()) {
      if (block.type !== 'toolCall') continue
      const name = block.name
      const args = /** @type {Record<string, unknown>} */ (block.args ?? {})
      const argument =
        name === 'watch_video' ? args.url : name === 'video_frame' ? args.video : undefined
      if (typeof argument !== 'string') continue
      const reference = videoReference(argument)
      return reference !== null
        ? reference.id
        : createHash('sha256').update(argument).digest('hex').slice(0, 16)
    }
  }
  return null
}

/**
 * The key of the video a message uploaded, from the last `<document …
 * kind="video" …>` block it carries; null when it carries none.
 *
 * @param {string} text
 * @returns {string | null}
 */
const uploadedKey = (text) => {
  /** @type {string | null} */
  let key = null
  for (const [tag] of text.matchAll(/<document ((?:[a-z]+="[^"]*" ?)+)>/g)) {
    const attributes = Object.fromEntries(
      [...tag.matchAll(/([a-z]+)="([^"]*)"/g)].map(([, name, value]) => [name ?? '', value ?? '']),
    )
    if (attributes.kind === 'video' && /^[0-9a-f]{16}$/.test(attributes.key ?? '')) {
      key = /** @type {string} */ (attributes.key)
    }
  }
  return key
}

/**
 * @param {Spoken[]} transcript
 * @returns {string} the model's last reply
 */
const lastReplyOf = (transcript) => {
  for (const message of [...transcript].reverse()) {
    if (message.role !== 'assistant') continue
    const text = (message.content ?? [])
      .filter((/** @type {any} */ block) => block.type === 'text')
      .map((/** @type {any} */ block) => String(block.text ?? ''))
      .join('\n')
    if (text.trim() !== '') return text
  }
  return ''
}

/**
 * The retina port: what a message is shown of its video, picked before
 * the turn.
 *
 * @param {{
 *   root: string,
 *   watched: (key: string) => Promise<any | null>,
 *   index: { ensure(watched: { key: string, url: string, title: string }, options?: { source?: string }): Promise<any>, status(key: string): Promise<import('./video-index.mjs').Status>, get(key: string): Promise<any | null> },
 *   sheets: (key: string, fromMs: number, toMs: number) => Promise<Buffer[]>,
 *   frames: (made: any, url: string, looks: import('./frame-tool.mjs').Look[]) => Promise<Array<{ jpeg: Buffer, line: string }>>,
 *   strip: (made: any, moments: number[]) => Promise<Buffer>,
 *   gapMs?: number,
 * }} deps `watched` is the watch tool's kept video; `sheets` its stamped
 *   storyboard sheets covering a stretch; `frames` and `strip` read the
 *   indexed copy; `gapMs` is how far apart two hits may be and still be
 *   about one stretch
 */
export const createRetina = ({ root, watched, index, sheets, frames, strip, gapMs = GAP_MS }) => {
  /** @type {Map<string, { key: string, window: { fromMs: number, toMs: number } }>} */
  const memory = new Map()

  /**
   * What a message is shown of its video, and the line that says so;
   * null when the message is about no watched video.
   *
   * @param {{ session: string, text: string, photos: number, transcript: Spoken[], context: { tokens: number | null, [more: string]: unknown } | null, sees: boolean, uploads?: string[] }} ask `photos` are the user's own, which come first; `uploads` are videos uploaded with the message, by key
   * @returns {Promise<{ text: string, images: WireImage[] } | null>}
   */
  const pick = async ({ session, text, photos, transcript, context, sees, uploads = [] }) => {
    const key = videoKeyOf(text, transcript, uploads) ?? memory.get(session)?.key ?? null
    if (key === null) return null
    const kept = await watched(key)
    if (kept === null) return null
    const code =
      pickTrack(kept.tracks ?? [], undefined).track?.code ??
      Object.keys(kept.transcripts ?? {})[0] ??
      ''
    const cues = /** @type {import('./captions.mjs').Cue[]} */ (
      kept.transcripts?.[code]?.cues ?? []
    )
    const file = await cueIndex(root, key, cues)
    const terms = termsOf(text)
    const hits = terms.length > 0 ? hitsOf(file, terms) : []
    const durationMs =
      cues.length > 0 ? Math.max((kept.durationSeconds ?? 0) * 1000, cues.at(-1)?.endMs ?? 0) : 0
    const last = memory.get(session)
    const state = last?.key === key ? { ...last, reply: lastReplyOf(transcript) } : null
    const pick_ = pickOf({
      text,
      terms,
      hits,
      starts: cues.map((cue) => cue.startMs),
      durationMs,
      gapMs,
      segments: kept.segments ?? [],
      state,
      upload: uploads.includes(key) ? { title: String(kept.title ?? '') } : undefined,
    })
    if (pick_ === null) return null
    memory.set(session, { key, window: pick_.window })
    const room = Math.max(0, MAX_IMAGES - photos)
    const image = (/** @type {Buffer} */ jpeg) => ({
      data: jpeg.toString('base64'),
      mimeType: 'image/jpeg',
    })

    if (!sees) {
      const lines = [
        ...pick_.window.hits,
        ...pick_.also.flatMap((cluster) => cluster.hits),
        ...pick_.skipped.flatMap(({ cluster }) => cluster.hits),
      ]
        .sort((a, b) => a.startMs - b.startMs)
        .map((hit) => `[${clock(hit.startMs)}] ${hit.text}`)
      return {
        text: `${provenanceOf(pick_, { frames: [], size: 'frame', tiles: [], note: 'nothing shown: this model cannot see images' })}\n${lines.join('\n')}`,
        images: [],
      }
    }

    if (pick_.basis === 'upload') {
      const status = await index.status(key)
      if (status.state !== 'ready') {
        if (status.state === 'none') {
          index
            .ensure({ key, url: kept.url, title: kept.title }, { source: kept.upload?.path })
            .catch(() => undefined)
        }
        const note =
          status.state === 'failed'
            ? `no sheets yet — it could not be indexed: ${status.error}`
            : 'no sheets yet — it is still being indexed; they follow with the next message'
        return {
          text: provenanceOf(pick_, { frames: [], size: 'frame', tiles: [], note }),
          images: [],
        }
      }
      const made = await index.get(key)
      const sheets = /** @type {Array<{ file: string }>} */ (made?.sheets ?? []).slice(0, room)
      const images = await Promise.all(sheets.map((sheet) => readFile(sheet.file)))
      const numbering = `shot sheets ${sheets.length} of ${made?.sheets.length ?? 0}`
      return {
        text: provenanceOf(pick_, { frames: [], size: 'frame', tiles: [], note: numbering }),
        images: images.map(image),
      }
    }

    const status = await index.status(key)
    if (status.state !== 'ready') {
      if (status.state === 'none') {
        index
          .ensure({ key, url: kept.url, title: kept.title }, { source: kept.upload?.path })
          .catch(() => undefined)
      }
      const state =
        status.state === 'failed'
          ? `the video could not be indexed locally: ${status.error}`
          : 'the video is being indexed locally for sharp frames'
      const shown =
        room > 0 ? await sheets(key, pick_.window.fromMs, pick_.window.toMs).catch(() => []) : []
      const how =
        shown.slice(0, room).length > 0
          ? `storyboard sheets cover it; ${state}`
          : `no picture shown: its sheets did not load, and ${state}`
      return {
        text: provenanceOf(pick_, { frames: [], size: 'frame', tiles: [], note: how }),
        images: shown.slice(0, room).map(image),
      }
    }
    const made = await index.get(key)
    if (made === null) return null
    const budget = budgetOf(context?.tokens ?? null)
    const count = Math.min(budget.frames, room)
    const moments = count > 0 ? momentsOf(pick_, count) : []
    const shownFrames =
      moments.length > 0
        ? await frames(
            made,
            kept.url,
            moments.map((tMs) => ({ tMs, size: budget.size })),
          ).catch(() => [])
        : []
    const tileMoments = pick_.also.map((cluster) => cluster.hits[0]?.startMs ?? cluster.fromMs)
    const stripImage =
      tileMoments.length > 0 && room - shownFrames.length > 0
        ? await strip(made, tileMoments.slice(0, budget.tiles)).catch(() => null)
        : null
    const images = [
      ...shownFrames.map((each) => each.jpeg),
      ...(stripImage === null ? [] : [stripImage]),
    ].slice(0, room)
    const shownTimes =
      images.length === shownFrames.length + 1 ? moments : moments.slice(0, images.length)
    return {
      text: provenanceOf(pick_, {
        frames: shownTimes,
        size: budget.size,
        tiles: stripImage === null ? [] : tileMoments,
        note: shownFrames.length === 0 ? 'the frames could not be read' : undefined,
      }),
      images: images.map(image),
    }
  }

  return { pick }
}
