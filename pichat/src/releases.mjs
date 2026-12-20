import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Compare two dotted numeric version strings.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative when a < b, positive when a > b, 0 when equal
 */
const compareVersions = (a, b) => {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Find the installed release with the highest plain version.
 *
 * @param {string} releasesRoot directory holding one subdirectory per release
 * @returns {string | null} absolute path of that release, or null when the
 *   root holds no plain version directories.
 */
export const latestVersionDir = (releasesRoot) => {
  const versions = readdirSync(releasesRoot, { withFileTypes: true })
    .filter(
      (/** @type {import("node:fs").Dirent} */ entry) =>
        entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name),
    )
    .map((/** @type {import("node:fs").Dirent} */ entry) => entry.name)
    .sort(compareVersions)
  const latest = versions.at(-1)
  return latest === undefined ? null : join(releasesRoot, latest)
}
