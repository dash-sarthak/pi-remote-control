#!/usr/bin/env node
/**
 * Unbrick a session file the provider's safety filter killed:
 * `node src/session-repair-cli.mjs <session.jsonl>`. Every picture in the
 * chat's history is replaced with a note (`src/session-repair.mjs`); the
 * original is kept under ~/.pichat/trash first. Restart pi-serve
 * afterwards, so a session it holds in memory is reloaded from the file.
 */
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { unbrickingLines } from './session-repair.mjs'

const file = process.argv[2]
if (file === undefined || !file.endsWith('.jsonl')) {
  console.error('usage: node src/session-repair-cli.mjs <session.jsonl>')
  process.exit(2)
}

const original = await readFile(file, 'utf8')
const { lines, replaced } = unbrickingLines(original.split('\n'))
if (replaced === 0) {
  console.log(`${file}: no pictures to remove`)
  process.exit(0)
}
const trash = join(process.env.HOME ?? '', '.pichat', 'trash')
await mkdir(trash, { recursive: true })
const backup = join(trash, `${basename(file)}.${new Date().toISOString().replaceAll(':', '-')}.bak`)
await copyFile(file, backup)
const part = `${file}.${process.pid}.part`
await writeFile(part, lines.join('\n'))
await rename(part, file)
console.log(`${file}: ${replaced} pictures replaced with a note; the original is at ${backup}`)
console.log('restart pi-serve (just restart) before opening that chat again')
