import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * @typedef {{ zaiApiKey?: string, exaApiKey?: string }} SearchConfig
 */

/**
 * Read and validate search.json, returning only well-formed string keys.
 *
 * @param {string} dir directory holding search.json
 * @returns {Promise<SearchConfig>}
 */
const readSearchFile = async (dir) => {
  try {
    const raw = JSON.parse(await readFile(join(dir, 'search.json'), 'utf8'))
    if (raw === null || typeof raw !== 'object') return {}
    const file = /** @type {{ exaApiKey?: unknown, zaiApiKey?: unknown }} */ (raw)
    /** @type {SearchConfig} */
    const config = {}
    if (typeof file.exaApiKey === 'string' && file.exaApiKey !== '') {
      config.exaApiKey = file.exaApiKey
    }
    if (typeof file.zaiApiKey === 'string' && file.zaiApiKey !== '') {
      config.zaiApiKey = file.zaiApiKey
    }
    return config
  } catch {
    // Unconfigured: no file or unreadable JSON. Other sources may still apply.
    return {}
  }
}

/**
 * Extract the Z.ai credential pi itself authenticates with, so web search
 * works with zero extra setup on a device that already runs pi.
 *
 * @param {string} file path to ~/.pi/agent/auth.json
 * @returns {Promise<string | undefined>}
 */
const piZaiKey = async (file) => {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (raw === null || typeof raw !== 'object') return undefined
    const entry = /** @type {{ key?: unknown }} */ (
      /** @type {Record<string, unknown>} */ (raw)['zai-coding-cn']
    )
    return typeof entry?.key === 'string' && entry.key !== '' ? entry.key : undefined
  } catch {
    return undefined
  }
}

/**
 * Read web search settings for pi-serve, with precedence environment over
 * `search.json` over the pi credential. A missing or malformed source is
 * unconfigured, never a startup failure.
 *
 * @param {string} dir directory holding search.json
 * @param {Record<string, string | undefined>} env environment variables
 * @param {string} [piAuthFile] path to pi's auth.json for the zai fallback
 * @returns {Promise<SearchConfig>}
 */
export const loadSearchConfig = async (dir, env, piAuthFile) => {
  const file = await readSearchFile(dir)
  const piKey = piAuthFile === undefined ? undefined : await piZaiKey(piAuthFile)
  const exaApiKey = env.PITALK_EXA_API_KEY || file.exaApiKey
  const zaiApiKey = env.PITALK_ZAI_API_KEY || file.zaiApiKey || piKey
  /** @type {SearchConfig} */
  const config = {}
  if (exaApiKey !== undefined && exaApiKey !== '') config.exaApiKey = exaApiKey
  if (zaiApiKey !== undefined && zaiApiKey !== '') config.zaiApiKey = zaiApiKey
  return config
}
