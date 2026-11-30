#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPiSessions } from './pi-sessions.mjs'
import { latestVersionDir } from './releases.mjs'
import { createServer } from './server.mjs'

const PORT = 7777
const HOST = '127.0.0.1'
const RELEASES = join(process.env.HOME ?? '', '.pi/agent/install/releases')
const PUBLIC_DIR = new URL('../public', import.meta.url).pathname
const PITALK_DIR = join(process.env.HOME ?? '', '.pitalk')
const WORKSPACES_FILE = join(PITALK_DIR, 'workspaces.json')
const DEFAULT_WORKSPACE = join(process.env.HOME ?? '', 'conversations')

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
  await mkdir(PITALK_DIR, { recursive: true })
  await mkdir(DEFAULT_WORKSPACE, { recursive: true })
  const server = createServer({
    sessions,
    publicDir: PUBLIC_DIR,
    workspacesFile: WORKSPACES_FILE,
    defaultWorkspace: DEFAULT_WORKSPACE,
  })
  server.listen(PORT, HOST, () => {
    console.log(`pi-serve listening on http://${HOST}:${PORT}`)
  })
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
