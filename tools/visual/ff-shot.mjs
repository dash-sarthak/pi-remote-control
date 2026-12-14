import { spawn } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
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
 * The dev tools' token (`~/.pichat/identity/tools-token`) when `url` is the
 * live pi-serve, so a shot of the live app shows the app rather than its
 * pairing screen; null for any other page or when the token is missing.
 *
 * @param {string} url
 * @returns {Promise<string | null>}
 */
async function toolsTokenFor(url) {
  if (!url.startsWith('https://127.0.0.1:7777/')) return null
  const file = join(homedir(), '.pichat', 'identity', 'tools-token')
  return readFile(file, 'utf8').then(
    (text) => text.trim(),
    () => null,
  )
}

/** How long a page's network must stay quiet before it counts as rendered. */
const QUIET_MS = 400

/** The longest a shot waits for a page to settle before capturing anyway. */
const SETTLE_LIMIT_MS = 10_000

/**
 * Whether a page has settled enough to shoot: its network has been quiet
 * for `quiet` ms, its fonts are loaded and no finite animation runs — or
 * `limit` ms have passed since waiting began, whatever the page is doing.
 * Pure and self-contained: its source is embedded in the page script.
 *
 * @param {{ now: number, start: number, quietSince: number, fontsLoaded: boolean,
 *   animating: boolean, quiet: number, limit: number }} page
 * @returns {boolean}
 */
export function settled(page) {
  if (page.now - page.start >= page.limit) return true
  return page.now - page.quietSince >= page.quiet && page.fontsLoaded && !page.animating
}

/**
 * Runs in the page: polls `settled` every 50 ms, counting finished
 * resources to tell when the network went quiet, then resolves two frames
 * after it holds. Pages that render after a fetch (the live app awaits
 * /api/workspaces) are caught after that render, not at the load event.
 */
const SETTLE = `(quiet, limit) => new Promise((resolve) => {
  const settled = ${settled.toString()}
  const start = performance.now()
  let count = -1
  let quietSince = start
  const tick = () => {
    const now = performance.now()
    const seen = performance.getEntriesByType('resource').length
    if (seen !== count) { count = seen; quietSince = now }
    const animating = document.getAnimations().some((a) =>
      a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
    const fontsLoaded = document.fonts.status === 'loaded'
    if (settled({ now, start, quietSince, fontsLoaded, animating, quiet, limit })) {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
    } else setTimeout(tick, 50)
  }
  tick()
})`

/**
 * A minimal WebDriver BiDi client over Node's built-in WebSocket.
 * @param {string} url the `ws://` address firefox printed
 * @returns {Promise<{ send(method: string, params: object): Promise<any>, close(): void }>}
 * @throws when firefox answers a command with an error
 */
async function connect(url) {
  const ws = new WebSocket(`${url}/session`)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error(`cannot reach ${url}`)), { once: true })
  })
  let next = 0
  /** @type {Map<number, (message: any) => void>} */
  const waiting = new Map()
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  return {
    send: (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++next
        waiting.set(id, (message) =>
          message.type === 'success'
            ? resolve(message.result)
            : reject(new Error(`${method}: ${message.error} ${message.message ?? ''}`)),
        )
        ws.send(JSON.stringify({ id, method, params }))
      }),
    close: () => ws.close(),
  }
}

/**
 * Screenshot `url` into `out` at the phone viewport, from a fresh seeded
 * profile that is removed afterwards. Firefox is driven over WebDriver
 * BiDi so the capture waits for the page to settle (see SETTLE) instead
 * of firing at the load event, which beat pages that render after a fetch.
 * @param {string} url page to shoot.
 * @param {string} out png path to write.
 * @returns {Promise<string>} `out`, once the png is written.
 * @throws if firefox fails to start, the page fails to load, or no file is written.
 */
export async function shoot(url, out) {
  const profile = await seedProfile()
  const firefox = spawn(
    'firefox',
    [
      '--headless',
      '--no-remote',
      '--profile',
      profile,
      '--remote-debugging-port',
      '0',
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  try {
    const address = await new Promise((resolve, reject) => {
      /** @param {Buffer} chunk */
      const listen = (chunk) => {
        const found = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(String(chunk))
        if (found !== null) resolve(found[1])
      }
      firefox.stdout.on('data', listen)
      firefox.stderr.on('data', listen)
      firefox.on('error', reject)
      firefox.on('exit', (code, signal) =>
        reject(new Error(`firefox ${signal ? `killed by ${signal}` : `exited ${code}`} before ${url}`)),
      )
    })
    const bidi = await connect(address)
    try {
      await bidi.send('session.new', {
        capabilities: { alwaysMatch: { acceptInsecureCerts: true } },
      })
      const { context } = await bidi.send('browsingContext.create', { type: 'tab' })
      await bidi.send('browsingContext.setViewport', {
        context,
        viewport: { width: 412, height: 915 },
      })
      const token = await toolsTokenFor(url)
      if (token !== null) {
        await bidi.send('storage.setCookie', {
          cookie: {
            name: 'pichat_client',
            value: { type: 'string', value: token },
            domain: '127.0.0.1',
            path: '/',
            secure: true,
            httpOnly: true,
            sameSite: 'strict',
          },
        })
      }
      await bidi.send('browsingContext.navigate', { context, url, wait: 'complete' })
      await bidi.send('script.callFunction', {
        functionDeclaration: SETTLE,
        arguments: [
          { type: 'number', value: QUIET_MS },
          { type: 'number', value: SETTLE_LIMIT_MS },
        ],
        awaitPromise: true,
        target: { context },
      })
      const { data } = await bidi.send('browsingContext.captureScreenshot', { context })
      await writeFile(out, Buffer.from(data, 'base64'))
      await bidi.send('session.end', {}).catch(() => {})
    } finally {
      bidi.close()
    }
    await access(out)
    return out
  } finally {
    firefox.kill()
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
