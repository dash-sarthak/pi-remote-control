/**
 * Generated artifacts: interactive components the model writes (React or
 * plain HTML), stored under the session they were made in —
 * `<sessions root>/<session id>/artifacts/<artifact id>/` — so a chat's
 * work dies with the chat and survives server restarts.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The languages an artifact can take and the entry file each is kept as.
 * @type {Record<ArtifactLanguage, string>}
 */
const ENTRIES = { react: 'main.jsx', html: 'index.html' }

/**
 * @param {unknown} value
 * @returns {value is ArtifactLanguage}
 */
export const isArtifactLanguage = (value) => typeof value === 'string' && value in ENTRIES

/** Model output is unbounded unless the store says otherwise. */
export const MAX_ARTIFACT_BYTES = 256 * 1024

/**
 * @typedef {'react' | 'html'} ArtifactLanguage
 * @typedef {{ id: string, title: string, language: ArtifactLanguage, dir: string }} SavedArtifact
 * @typedef {{ id: string, title: string, language: ArtifactLanguage, dir: string, source: string }} FoundArtifact
 */

/** Folders pi keeps session files in, under the sessions root: they start with `--`. */
const isSessionFolder = (/** @type {import('node:fs').Dirent} */ entry) =>
  entry.isDirectory() && !entry.name.startsWith('--')

/**
 * Read a UTF-8 file, or null when it is not there or not readable.
 *
 * @param {string} path
 * @returns {string | null}
 */
const readText = (path) => {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  } catch {
    return null
  }
}

/**
 * Parse an artifact's metadata file, or null when it is not valid JSON.
 *
 * @param {string} text
 * @returns {SavedArtifact | null}
 */
const parseMeta = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Create the artifact store over a sessions root.
 *
 * @param {string} root pi's sessions directory: one folder per cwd, and
 *   beside them one folder per session id that made artifacts
 * @returns {{
 *   artifactsDir(sessionId: string): string,
 *   save(input: { sessionId: string, title: string, language: string, code: string }):
 *     Promise<{ status: 'ok', artifact: SavedArtifact } | { status: 'error', message: string }>,
 *   find(id: string): Promise<FoundArtifact | null>,
 * }}
 */
export const createArtifactStore = (root) => {
  /**
   * Where one session's artifacts live, whether or not any exist yet.
   *
   * @param {string} sessionId
   * @returns {string}
   */
  const artifactsDir = (sessionId) => join(root, sessionId, 'artifacts')

  return {
    artifactsDir,

    /**
     * Keep an artifact the model wrote: its code verbatim as the entry
     * file, its metadata beside it. Keeps nothing when the input is not a
     * savable artifact.
     *
     * @param {{ sessionId: string, title: string, language: string, code: string }} input
     * @returns {Promise<{ status: 'ok', artifact: SavedArtifact } | { status: 'error', message: string }>}
     */
    async save(input) {
      const language = isArtifactLanguage(input.language) ? input.language : null
      const entry = language === null ? undefined : ENTRIES[language]
      if (language === null || entry === undefined)
        return { status: 'error', message: `unknown artifact language ${input.language}` }
      if (typeof input.code !== 'string' || input.code.trim() === '')
        return { status: 'error', message: 'artifact code is empty' }
      if (Buffer.byteLength(input.code, 'utf8') > MAX_ARTIFACT_BYTES)
        return { status: 'error', message: `artifact is past ${MAX_ARTIFACT_BYTES} bytes` }
      const title =
        typeof input.title === 'string' && input.title.trim() !== ''
          ? input.title.trim()
          : 'Artifact'
      const id = randomUUID()
      const dir = join(artifactsDir(input.sessionId), id)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, entry), input.code)
      await writeFile(join(dir, 'artifact.json'), JSON.stringify({ id, title, language }))
      return { status: 'ok', artifact: { id, title, language, dir } }
    },

    /**
     * A saved artifact by id, with its source read; null when no session
     * under this root holds one. A folder that lost its metadata or entry
     * file is skipped, not an error.
     *
     * @param {string} id
     * @returns {Promise<FoundArtifact | null>}
     */
    async find(id) {
      for (const session of readdirSync(root, { withFileTypes: true }).filter(isSessionFolder)) {
        const dir = join(artifactsDir(session.name), id)
        const details = parseMeta(readText(join(dir, 'artifact.json')) ?? '')
        const entry = details === null ? undefined : ENTRIES[details.language]
        const source = entry === undefined ? null : readText(join(dir, entry))
        if (details === null || source === null) continue
        return { id: details.id, title: details.title, language: details.language, dir, source }
      }
      return null
    },
  }
}
