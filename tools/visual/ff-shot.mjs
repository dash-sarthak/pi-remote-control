import { spawn } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Prefs that keep headless firefox out of the telemetry/Glean init whose
 * startup race segfaults on-device (glean.init thread, ~2s after launch),
 * and that report reduced motion so shots never catch an animation midway. */
const PREFS = /** @type {const} */ ([
  ['toolkit.telemetry.enabled', false],
  ['toolkit.telemetry.unified', false],
  ['datareporting.policy.dataSubmissionEnabled', false],
  ['datareporting.healthreport.uploadEnabled', false],
  ['telemetry.fog.enable', false],
  ['ui.prefersReducedMotion', 1],
])

/**
 * Prepare a firefox profile that never initializes telemetry or Glean.
 * @param {string} [dir] existing profile dir to seed; defaults to a fresh
 *   recognizable temp dir (`ff-shot-*`).
 * @returns {Promise<string>} the profile dir, containing a disabling `user.js`.
 */
export async function seedProfile(dir) {
  const profile = dir ?? (await mkdtemp(join(tmpdir(), 'ff-shot-')))
  const userJs = PREFS.map(
    ([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`,
  ).join('\n')
  await writeFile(join(profile, 'user.js'), `${userJs}\n`)
  return profile
}

/**
 * Screenshot `url` into `out` at the phone viewport, from a fresh seeded
 * profile that is removed afterwards.
 * @param {string} url page to shoot.
 * @param {string} out png path to write.
 * @returns {Promise<string>} `out`, once firefox exited cleanly and wrote it.
 * @throws if firefox crashes or writes no file.
 */
export async function shoot(url, out) {
  const profile = await seedProfile()
  try {
    await /** @type {Promise<void>} */ (
      new Promise((resolve, reject) => {
      const child = spawn(
        'firefox',
        [
          '--headless',
          '--no-remote',
          '--profile',
          profile,
          '--screenshot',
          out,
          '--window-size',
          '412,915',
          url,
        ],
        { stdio: ['ignore', 'inherit', 'inherit'] },
      )
      child.on('error', reject)
      child.on('exit', (code, signal) => {
        if (code === 0) resolve()
        else reject(new Error(`firefox ${signal ? `killed by ${signal}` : `exited ${code}`} shooting ${url}`))
      })
      })
    )
    await access(out)
    return out
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [url, out] = process.argv.slice(2)
  if (!url || !out) {
    console.error('usage: node tools/visual/ff-shot.mjs <url> <out.png>')
    process.exit(1)
  }
  await shoot(url, out)
}
