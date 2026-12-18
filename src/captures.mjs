import { randomUUID } from 'node:crypto'
import { sseFrame } from './sse.mjs'

/**
 * @typedef {{ log: unknown, sheet: Buffer | null }} BenchResult
 * @typedef {{ fixture: string | null }} CaptureRequest
 *   `fixture` names a UI fixture page to show and capture; null (the app
 *   as it is on screen) is refused, see FIXTURES_ONLY
 * @typedef {{
 *   writeHead(status: number, headers?: Record<string, string>): unknown,
 *   write(chunk: string): unknown,
 *   on(event: 'close', listener: () => void): unknown,
 * }} AppStream
 */

/**
 * Hands screenshot requests to the PiChat app on the phone and resolves
 * them with the PNG the app posts back. The app keeps one stream open
 * while it is on screen; a request goes to the newest such stream only,
 * since an older one may belong to a page Android froze in the background.
 *
 * @param {{ timeoutMs?: number, benchTimeoutMs?: number }} [options]
 */
/**
 * Why the real app is never shown to the model: it holds the user's
 * conversations, and a prompt-injected agent must not read them.
 */
export const FIXTURES_ONLY =
  'Only UI fixture pages (tools/visual) can be captured or tested; the real app holds the user’s conversations and is never shown to the model.'

export const createCaptureBroker = ({ timeoutMs = 20_000, benchTimeoutMs = 180_000 } = {}) => {
  /** @type {AppStream[]} */
  const apps = []
  /** @type {Map<string, { resolve: (png: Buffer) => void, reject: (error: Error) => void }>} */
  const pending = new Map()

  /**
   * Settle a pending request once; later answers find nothing to settle.
   *
   * @param {string} id
   * @returns {{ resolve: (png: Buffer) => void, reject: (error: Error) => void } | undefined}
   */
  const take = (id) => {
    const waiting = pending.get(id)
    pending.delete(id)
    return waiting
  }

  /**
   * @type {Map<string, {
   *   resolve: (result: BenchResult) => void,
   *   reject: (error: Error) => void,
   *   log?: unknown,
   *   sheet?: Buffer | null,
   * }>}
   */
  const benches = new Map()

  /**
   * Settle a bench run once both its log and its frames are in.
   *
   * @param {string} id
   */
  const settleBench = (id) => {
    const run = benches.get(id)
    if (run === undefined || !('log' in run) || run.sheet === undefined) return
    benches.delete(id)
    run.resolve({ log: run.log, sheet: run.sheet })
  }

  /**
   * @template T
   * @param {string} id
   * @param {AbortSignal | undefined} signal
   * @param {number} limit ms before the request times out
   * @param {string} what what times out, for the message
   * @param {(settlers: { resolve: (value: T) => void, reject: (error: Error) => void }) => void} wait
   * @returns {Promise<T>}
   */
  const awaitApp = (id, signal, limit, what, wait) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          settlers.reject(new Error(`the app did not finish the ${what} within ${limit / 1000}s`)),
        limit,
      )
      const onAbort = () => settlers.reject(new Error(`${what} aborted`))
      signal?.addEventListener('abort', onAbort, { once: true })
      /** @param {() => void} settle */
      const finish = (settle) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        pending.delete(id)
        benches.delete(id)
        settle()
      }
      const settlers = {
        resolve: (/** @type {T} */ value) => finish(() => resolve(value)),
        reject: (/** @type {Error} */ error) => finish(() => reject(error)),
      }
      wait(settlers)
    })

  return {
    /**
     * Keep an app's stream open for capture requests until it closes.
     *
     * @param {AppStream} res
     */
    connect(res) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(': listening\n\n')
      apps.push(res)
      res.on('close', () => {
        const at = apps.indexOf(res)
        if (at !== -1) apps.splice(at, 1)
      })
    },

    /**
     * Ask the app for a capture.
     *
     * @param {CaptureRequest} request
     * @param {AbortSignal} [signal]
     * @returns {Promise<Buffer>} the PNG the app captured
     * @throws {Error} when the app is not open, fails, does not answer in
     *   time, or the signal aborts
     */
    request(request, signal) {
      if (request.fixture === null) return Promise.reject(new Error(FIXTURES_ONLY))
      const app = apps.at(-1)
      if (app === undefined) {
        return Promise.reject(
          new Error('PiChat is not open on the phone; a capture needs the app in the foreground.'),
        )
      }
      const id = randomUUID()
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          take(id)?.reject(new Error(`the app did not answer within ${timeoutMs / 1000}s`))
        }, timeoutMs)
        const onAbort = () => take(id)?.reject(new Error('capture aborted'))
        signal?.addEventListener('abort', onAbort, { once: true })
        /** @param {() => void} settle */
        const finish = (settle) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          settle()
        }
        pending.set(id, {
          resolve: (png) => finish(() => resolve(png)),
          reject: (error) => finish(() => reject(error)),
        })
        app.write(sseFrame('capture', { id, fixture: request.fixture }))
      })
    },

    /**
     * @param {string} id
     * @param {Buffer} png
     * @returns {boolean} whether a request was waiting for it
     */
    deliver(id, png) {
      const waiting = take(id)
      waiting?.resolve(png)
      return waiting !== undefined
    },

    /**
     * Ask the app to play a bench plan on its test screen.
     *
     * @param {{ page: string, steps: unknown[] }} plan
     * @param {AbortSignal} [signal]
     * @returns {Promise<BenchResult>} the page's log of the run, and the shell's
     *   contact sheet of its frames (null when it took none)
     * @throws {Error} when the app is not open, fails, does not finish in time,
     *   or the signal aborts
     */
    bench(plan, signal) {
      if (plan.page === 'app') return Promise.reject(new Error(FIXTURES_ONLY))
      const app = apps.at(-1)
      if (app === undefined) {
        return Promise.reject(
          new Error('PiChat is not open on the phone; a test run needs the app in the foreground.'),
        )
      }
      const id = randomUUID()
      return awaitApp(id, signal, benchTimeoutMs, 'test run', ({ resolve, reject }) => {
        benches.set(id, { resolve, reject })
        app.write(sseFrame('bench', { id, page: plan.page, steps: plan.steps }))
      })
    },

    /**
     * @param {string} id
     * @param {unknown} log the page's log of the run
     * @returns {boolean} whether a run was waiting for it
     */
    benchLog(id, log) {
      const run = benches.get(id)
      if (run === undefined) return false
      run.log = log
      settleBench(id)
      return true
    },

    /**
     * @param {string} id
     * @param {Buffer | null} sheet the contact sheet png, or null when no frame was taken
     * @returns {boolean} whether a run was waiting for it
     */
    benchFrames(id, sheet) {
      const run = benches.get(id)
      if (run === undefined) return false
      run.sheet = sheet
      settleBench(id)
      return true
    },

    /**
     * @param {string} id
     * @param {string} message why the app could not capture or finish the run
     * @returns {boolean} whether a request was waiting for it
     */
    fail(id, message) {
      const run = benches.get(id)
      if (run !== undefined) {
        run.reject(new Error(message))
        return true
      }
      const waiting = take(id)
      waiting?.reject(new Error(message))
      return waiting !== undefined
    },
  }
}
