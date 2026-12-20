/**
 * An uploaded video as a watched video: indexed where it lies, heard by
 * the phone's speech model, and kept under `root/<key>.json` the way the
 * watch tool keeps a linked one — so every video tool (watch_video,
 * video_frame, the pre-turn pick) reads it like any other. Its key is the
 * first sixteen characters of the upload's sha256; its url is
 * `upload:<sha256>`; a video whose hearing failed is heard again when
 * asked next, since the model may not have been set up then.
 *
 * @typedef {{
 *   key: string, id: string, url: string, title: string, channel: string,
 *   durationSeconds: number, views: null, likes: null, publishedAt: null, description: string,
 *   live: false, fetchedAt: number, source: 'yt-dlp',
 *   tracks: Array<{ code: string, kind: 'auto', name: string }>,
 *   transcripts: Record<string, { kind: 'auto', name: string, cues: import('./captions.mjs').Cue[] }>,
 *   storyboards: [], segments: [],
 *   upload: { id: string, path: string, heard: string, shots: number, sheets: number },
 * }} LocalWatched
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What the heard transcript is called, since no one wrote it. */
const HEARD = 'English (heard)'

/**
 * The upload adapter.
 *
 * @param {{
 *   root: string,
 *   index: { ensure(watched: { key: string, url: string, title: string }, options?: { source?: string, onProgress?: (step: string, done: number, total: number) => void, signal?: AbortSignal }): Promise<{ source: { durationMs: number }, shots?: unknown[], sheets?: unknown[] }> },
 *   asr: { cues(file: string): Promise<import('./captions.mjs').Cue[]> },
 *   now?: () => number,
 * }} deps
 */
export const createLocalVideo = ({ root, index, asr, now = Date.now }) => {
  /**
   * @param {{ id: string }} file an upload as the file store keeps it
   * @returns {string} the first sixteen characters of its sha256
   */
  const keyOf = (file) => file.id.slice(0, 16)

  /**
   * A kept upload by its key, null when there is none.
   *
   * @param {string} key
   * @returns {Promise<LocalWatched | null>}
   */
  const read = async (key) => {
    try {
      const parsed = JSON.parse(await readFile(join(root, `${key}.json`), 'utf8'))
      return parsed !== null && typeof parsed === 'object' && parsed.upload !== undefined
        ? /** @type {LocalWatched} */ (parsed)
        : null
    } catch {
      return null
    }
  }

  return {
    keyOf,

    /**
     * Index and hear an uploaded video once; a second ask finds it kept —
     * unless its hearing failed, which is tried again.
     *
     * @param {{ id: string, name: string, path: string }} file
     * @param {{ onProgress?: (step: string, done: number, total: number) => void, signal?: AbortSignal }} [options]
     * @returns {Promise<LocalWatched>}
     * @throws {Error} when the video cannot be indexed, saying why
     */
    async watch(file, { onProgress = () => undefined, signal } = {}) {
      const key = keyOf(file)
      const kept = await read(key)
      if (kept !== null && kept.upload.heard === 'ok') return kept
      const url = `upload:${file.id}`
      const made = await index.ensure(
        { key, url, title: file.name },
        { source: file.path, onProgress, signal },
      )
      onProgress('hear', 0, 1)
      /** @type {import('./captions.mjs').Cue[]} */
      let cues = []
      let heard = 'ok'
      try {
        cues = await asr.cues(file.path)
      } catch (error) {
        heard = error instanceof Error ? error.message : String(error)
      }
      /** @type {LocalWatched} */
      const watched = {
        key,
        id: url,
        url,
        title: file.name,
        channel: '',
        durationSeconds: made.source.durationMs / 1000,
        views: null,
        likes: null,
        publishedAt: null,
        description: '',
        live: false,
        fetchedAt: now(),
        source: 'yt-dlp',
        tracks: [{ code: 'en', kind: 'auto', name: HEARD }],
        transcripts: { en: { kind: 'auto', name: HEARD, cues } },
        storyboards: [],
        segments: [],
        upload: {
          id: file.id,
          path: file.path,
          heard,
          shots: Array.isArray(made.shots) ? made.shots.length : 0,
          sheets: Array.isArray(made.sheets) ? made.sheets.length : 0,
        },
      }
      await mkdir(root, { recursive: true })
      const part = join(root, `${key}.json.${process.pid}.part`)
      await writeFile(part, JSON.stringify(watched))
      await rename(part, join(root, `${key}.json`))
      onProgress('hear', 1, 1)
      return watched
    },
  }
}
