#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPiSessions } from './pi-sessions.mjs'
import { latestVersionDir } from './releases.mjs'
import { createServer } from './server.mjs'

const PORT = 7777
const HOST = '127.0.0.1'
const RELEASES = join(process.env.HOME ?? '', '.pi/agent/install/releases')
const PROJECTS = join(process.env.HOME ?? '', 'projects')
const PUBLIC_DIR = new URL('../public', import.meta.url).pathname

/**
 * Import the pi SDK entry from the newest installed release.
 *
 * @returns {Promise<Parameters<typeof createPiSessions>[0]>}
 */
const importPi = async () => {
  const release = latestVersionDir(RELEASES)
  if (release === null) {
    throw new Error(`no pi release found under ${RELEASES}`)
  }
  const entry = join(release, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js')
  if (!existsSync(entry)) {
    throw new Error(`pi SDK entry missing: ${entry}`)
  }
  return await import(pathToFileURL(entry).href)
}

const main = async () => {
  const pi = await importPi()
  const sessions = createPiSessions(pi)
  const server = createServer({ sessions, publicDir: PUBLIC_DIR, projectsRoot: PROJECTS })
  server.listen(PORT, HOST, () => {
    console.log(`pi-serve listening on http://${HOST}:${PORT}`)
  })
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
