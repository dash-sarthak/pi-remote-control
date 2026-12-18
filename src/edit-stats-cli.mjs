/**
 * `just edit-stats`: the edit tool's success rate and token usage per
 * phase, from every pi session log (trashed chats included). Phases mark
 * the edit tool's versions; add one when the tool changes. Scratch
 * sessions from edit-tool tests (`~/tmp/edit-live-*`) are left out.
 */
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { collectStats, formatStats } from './edit-stats.mjs'

/** @type {import('./edit-stats.mjs').Phase[]} */
const PHASES = [
  { name: "baseline: pi's edit + read-guard", from: '2026-11-01T00:00:00Z' },
  { name: 'flat edit, one call per turn', from: '2026-12-05T00:47:48Z' },
  { name: 'flat edit, calls grouped per response', from: '2026-12-05T01:19:22Z' },
  { name: 'plus grouping tip, call examples, newText creates', from: '2026-12-12T14:00:00Z' },
]

/**
 * @param {string} dir
 * @returns {Promise<string[]>} every .jsonl file under dir
 */
const logsUnder = async (dir) => {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(entry.parentPath, entry.name))
}

/**
 * @param {string} path
 * @returns {Promise<import('./edit-stats.mjs').SessionLog>}
 */
const readLog = async (path) => {
  /** @type {any[]} */
  const entries = []
  for (const line of (await readFile(path, 'utf8')).split('\n')) {
    try {
      entries.push(JSON.parse(line))
    } catch {
      // a torn last line while a session is writing
    }
  }
  const header = entries.find((entry) => entry?.type === 'session')
  return { cwd: typeof header?.cwd === 'string' ? header.cwd : '', entries }
}

const home = homedir()
const files = [
  ...(await logsUnder(join(home, '.pi/agent/sessions'))),
  ...(await logsUnder(join(home, '.pichat/trash'))),
]
const sessions = await Promise.all(files.map(readLog))
console.log(formatStats(collectStats(sessions, PHASES, [/\/tmp\/edit-live-/])))
