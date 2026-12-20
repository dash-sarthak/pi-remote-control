import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Headless Firefox over WebDriver BiDi, after PiChat's tools/visual/ff-shot.mjs:
 * a fresh profile with telemetry off and reduced motion on (so no shot
 * catches an animation midway), a phone-sized viewport, and PiChat's rule
 * for when a page has settled enough to shoot.
 */

/** The viewport PiChat's visual fixtures use: a 412×915 phone. */
export const VIEWPORT = { width: 412, height: 915 }

const PREFS = /** @type {const} */ ([
  ['toolkit.telemetry.enabled', false],
  ['toolkit.telemetry.unified', false],
  ['datareporting.policy.dataSubmissionEnabled', false],
  ['datareporting.healthreport.uploadEnabled', false],
  ['telemetry.fog.enable', false],
  ['ui.prefersReducedMotion', 1],
])

/** How long a page's network must stay quiet before it counts as rendered. */
const QUIET_MS = 400

/** The longest a shot waits for a page to settle before capturing anyway. */
const SETTLE_LIMIT_MS = 10_000

/**
 * Runs in the page: resolves two frames after the network has been quiet
 * for `quiet` ms with fonts loaded and no finite animation running, or
 * after `limit` ms whatever the page is doing (PiChat's `settled`).
 */
const SETTLE = `(quiet, limit) => new Promise((resolve) => {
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
    if (now - start >= limit || (now - quietSince >= quiet && fontsLoaded && !animating)) {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
    } else setTimeout(tick, 50)
  }
  tick()
})`

/**
 * @param {string} url the `ws://` address Firefox printed
 * @param {(event: { method: string, params: any }) => void} onEvent
 */
const connect = async (url, onEvent) => {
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
    if (message.type === 'event') onEvent(message)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  return {
    /**
     * @param {string} method
     * @param {object} params
     * @returns {Promise<any>}
     */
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
 * Starts headless Firefox with one phone-sized tab.
 *
 * @returns {Promise<{
 *   version: string,
 *   preload: (functionDeclaration: string) => Promise<void>,
 *   open: (url: string) => Promise<void>,
 *   evaluate: (expression: string) => Promise<any>,
 *   settle: () => Promise<void>,
 *   shoot: (out: string) => Promise<void>,
 *   consoleLines: string[],
 *   close: () => Promise<void>,
 * }>}
 * @throws when Firefox is missing or does not start
 */
export const startFirefox = async () => {
  const profile = await mkdtemp(join(tmpdir(), 'pirc-visual-ff-'))
  await writeFile(
    join(profile, 'user.js'),
    `${PREFS.map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`).join('\n')}\n`,
  )
  const firefox = spawn(
    'firefox',
    ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const address = await new Promise((resolve, reject) => {
    /** @param {Buffer} chunk */
    const listen = (chunk) => {
      const found = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(String(chunk))
      if (found !== null) resolve(found[1])
    }
    firefox.stdout.on('data', listen)
    firefox.stderr.on('data', listen)
    firefox.on('error', (error) => reject(new Error(`firefox did not start: ${error.message}`)))
    firefox.on('exit', (code) => reject(new Error(`firefox exited ${code} before listening`)))
  })
  /** @type {string[]} */
  const consoleLines = []
  const bidi = await connect(/** @type {string} */ (address), (event) => {
    if (event.method === 'log.entryAdded') {
      consoleLines.push(`${event.params.level}: ${event.params.text}`)
    }
  })
  const session = await bidi.send('session.new', { capabilities: {} })
  await bidi.send('session.subscribe', { events: ['log.entryAdded'] })
  const { context } = await bidi.send('browsingContext.create', { type: 'tab' })
  await bidi.send('browsingContext.setViewport', { context, viewport: VIEWPORT })

  /** @param {string} expression */
  const evaluate = async (expression) => {
    const answer = await bidi.send('script.evaluate', {
      expression,
      target: { context },
      awaitPromise: true,
    })
    if (answer.type === 'exception') {
      throw new Error(`in the page: ${answer.exceptionDetails?.text ?? 'exception'}`)
    }
    return answer.result?.value
  }

  return {
    version: String(session.capabilities?.browserVersion ?? 'unknown'),
    preload: async (functionDeclaration) => {
      await bidi.send('script.addPreloadScript', { functionDeclaration, contexts: [context] })
    },
    open: async (url) => {
      await bidi.send('browsingContext.navigate', { context, url, wait: 'complete' })
    },
    evaluate,
    settle: async () => {
      await evaluate(`(${SETTLE})(${QUIET_MS}, ${SETTLE_LIMIT_MS})`)
    },
    shoot: async (out) => {
      const { data } = await bidi.send('browsingContext.captureScreenshot', { context })
      await writeFile(out, Buffer.from(data, 'base64'))
    },
    consoleLines,
    close: async () => {
      await bidi.send('session.end', {}).catch(() => {})
      bidi.close()
      firefox.kill()
      await rm(profile, { recursive: true, force: true })
    },
  }
}
