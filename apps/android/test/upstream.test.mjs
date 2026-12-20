import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, it } from 'node:test'

/**
 * The phone's UI is PiChat's, ported as is (PLAN.md, Phase 5). The
 * manifest at assets/UPSTREAM.json accounts for every file under assets/:
 * PiChat's byte for byte (`verbatim`, with its upstream sha-256), PiChat's
 * with a recorded change (`changed`), PiChat's replaced at the transport
 * seam (`replaced`), or the shell's own (`shell`). These specs keep the
 * port honest: a rewritten PiChat module, or a new screen of our own, fails
 * here until the manifest says why. tools/upstream.mjs rewrites it from a
 * PiChat checkout (RUNBOOK.md, "PiChat reference").
 */

const assets = new URL('../assets/', import.meta.url)
const manifest =
  /**
   * @type {{
   *   upstream: { repository: string, branch: string, commit: string, path: string },
   *   verbatim: Record<string, string>,
   *   changed: Record<string, { upstream: string, why: string }>,
   *   replaced: Record<string, string>,
   *   omitted: Record<string, string>,
   *   shell: Record<string, string>,
   * }}
   */ (JSON.parse(readFileSync(new URL('UPSTREAM.json', assets), 'utf8')))

/** Build output, never committed: the compiled client (tools/build-client.sh). */
const BUILT = 'pirc/'

/**
 * @param {URL} dir
 * @param {string} prefix
 * @returns {string[]} every file under dir, as paths relative to assets/
 */
const filesUnder = (dir, prefix = '') =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`
    if (entry.isDirectory()) return filesUnder(new URL(`${entry.name}/`, dir), `${path}/`)
    return [path]
  })

const shipped = filesUnder(assets).filter(
  (path) => !path.startsWith(BUILT) && path !== 'UPSTREAM.json',
)

/** @param {string} path relative to assets/ */
const sha256 = (path) =>
  createHash('sha256')
    .update(readFileSync(new URL(path, assets)))
    .digest('hex')

describe('the PiChat port manifest', () => {
  it('names the PiChat commit the port follows', () => {
    assert.match(manifest.upstream.commit, /^[0-9a-f]{40}$/)
    assert.equal(manifest.upstream.path, 'public/')
  })

  it('accounts for every file the app ships, each exactly once', () => {
    const kinds = ['verbatim', 'changed', 'replaced', 'shell']
    for (const path of shipped) {
      const listed = kinds.filter((kind) => path in manifest[kind])
      assert.equal(listed.length, 1, `${path} is listed under ${listed.join(', ') || 'nothing'}`)
    }
    for (const kind of kinds) {
      for (const path of Object.keys(manifest[kind])) {
        assert.ok(shipped.includes(path), `${kind} lists ${path}, which assets/ does not hold`)
      }
    }
  })

  it('keeps every verbatim file byte for byte as PiChat has it', () => {
    for (const [path, upstream] of Object.entries(manifest.verbatim)) {
      assert.equal(sha256(path), upstream, `${path} drifted from PiChat`)
    }
  })

  it('says why each changed file differs from PiChat, and it really differs', () => {
    for (const [path, { upstream, why }] of Object.entries(manifest.changed)) {
      assert.match(upstream, /^[0-9a-f]{64}$/, path)
      assert.notEqual(sha256(path), upstream, `${path} equals PiChat's: list it as verbatim`)
      assert.ok(why.length > 20, `${path} needs a reason`)
    }
  })

  it('says what each replaced file and each of the shell’s own files is for', () => {
    for (const kind of /** @type {const} */ (['replaced', 'shell', 'omitted'])) {
      for (const [path, why] of Object.entries(manifest[kind])) {
        assert.ok(why.length > 20, `${kind} ${path} needs a reason`)
      }
    }
  })

  it('ships none of the PiChat files it leaves out', () => {
    for (const path of Object.keys(manifest.omitted)) {
      assert.ok(!existsSync(new URL(path, assets)), `${path} is omitted, yet assets/ holds it`)
    }
  })
})
