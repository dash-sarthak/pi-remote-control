#!/usr/bin/env node
/**
 * Rewrites assets/UPSTREAM.json from a PiChat checkout: every file under
 * assets/ equal to PiChat's `public/` copy is `verbatim` (with its sha-256);
 * one that differs must already be listed as `changed` (its upstream hash
 * is refreshed) or `replaced`; one PiChat lacks must be listed as `shell`;
 * a PiChat file assets/ lacks must be listed as `omitted`. Reasons are kept
 * from the current manifest; anything unaccounted for is reported and
 * nothing is written. The test test/upstream.test.mjs checks the result.
 *
 * Usage: node tools/upstream.mjs <pichat-checkout> [--branch <name>]
 * (RUNBOOK.md, "PiChat reference"; the checkout's UPSTREAM.txt names its commit).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [checkout, ...rest] = process.argv.slice(2)
if (checkout === undefined) {
  process.stderr.write('usage: node tools/upstream.mjs <pichat-checkout> [--branch <name>]\n')
  process.exit(2)
}
const assetsDir = new URL('../assets/', import.meta.url).pathname
const manifestPath = join(assetsDir, 'UPSTREAM.json')
const upstreamDir = join(checkout, 'public')
const current = JSON.parse(readFileSync(manifestPath, 'utf8'))
const branchAt = rest.indexOf('--branch')
const branch = branchAt === -1 ? current.upstream.branch : rest[branchAt + 1]
const commit = readFileSync(join(checkout, 'UPSTREAM.txt'), 'utf8').trim()

/**
 * @param {string} dir
 * @param {string} prefix
 * @returns {string[]}
 */
const filesUnder = (dir, prefix = '') =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesUnder(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  )

/** @param {string} file */
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

const ours = filesUnder(assetsDir).filter((path) => !path.startsWith('pirc/') && path !== 'UPSTREAM.json')
const theirs = filesUnder(upstreamDir)
/** @param {string} path */
const omitted = (path) =>
  Object.keys(current.omitted).some((key) => (key.endsWith('/') ? path.startsWith(key) : path === key))

const next = {
  upstream: { ...current.upstream, branch, commit },
  verbatim: /** @type {Record<string, string>} */ ({}),
  changed: /** @type {Record<string, { upstream: string, why: string }>} */ ({}),
  replaced: /** @type {Record<string, string>} */ ({}),
  omitted: current.omitted,
  shell: /** @type {Record<string, string>} */ ({}),
}
const problems = []

for (const path of ours.sort()) {
  const upstreamFile = join(upstreamDir, path)
  if (!existsSync(upstreamFile)) {
    if (path in current.shell) next.shell[path] = current.shell[path]
    else problems.push(`${path}: PiChat has no such file; list it under "shell" with its purpose`)
    continue
  }
  const upstream = sha256(upstreamFile)
  if (path in current.replaced) next.replaced[path] = current.replaced[path]
  else if (sha256(join(assetsDir, path)) === upstream) next.verbatim[path] = upstream
  else if (path in current.changed) next.changed[path] = { upstream, why: current.changed[path].why }
  else problems.push(`${path}: differs from PiChat; copy PiChat's, or list it under "changed" with why`)
}
for (const path of theirs) {
  if (!ours.includes(path) && !omitted(path)) {
    problems.push(`${path}: new in PiChat; port it, or list it under "omitted" with why`)
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`)
  process.exit(1)
}
writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
process.stdout.write(
  `assets/UPSTREAM.json: ${Object.keys(next.verbatim).length} verbatim, ${Object.keys(next.changed).length} changed, ` +
    `${Object.keys(next.replaced).length} replaced, ${Object.keys(next.shell).length} shell, at ${commit}\n`,
)
