#!/usr/bin/env node
/**
 * Converts an unpacked Bypass Paywalls Clean release into the JSON the
 * fetch tool reads. `tools/fetch-bpc.sh` runs this once the package's
 * sha256 is verified against its pin; the result goes to stdout, to be kept
 * as `vendor/bpc/sites.json`.
 *
 * Usage: node src/bpc-cli.mjs <unpacked-package-dir> <sha256-of-the-package>
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { rulesFromPackage } from './bpc.mjs'

const [dir, sha256] = process.argv.slice(2)
if (dir === undefined || sha256 === undefined) {
  console.error('usage: node src/bpc-cli.mjs <unpacked-package-dir> <sha256-of-the-package>')
  process.exit(2)
}

/**
 * @param {string} name a file in the package
 * @returns {Promise<Record<string, any>>} its JSON, or an empty table when the package lacks it
 */
const json = async (name) => JSON.parse(await readFile(join(dir, name), 'utf8').catch(() => '{}'))

const data = rulesFromPackage({
  sitesJs: await readFile(join(dir, 'sites.js'), 'utf8'),
  updated: await json('sites_updated.json'),
  custom: await json('custom/sites_custom.json'),
  version: String((await json('manifest.json'))['version'] ?? 'unknown'),
  sha256,
})
process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
