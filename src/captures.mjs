import { randomUUID } from 'node:crypto'
import { sseFrame } from './sse.mjs'

/**
 * @typedef {{ fixture: string | null }} CaptureRequest
 *   `fixture` names a UI fixture page to show and capture; null captures
 *   the app as it is on screen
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
 * @param {{ timeoutMs?: number }} [options]
 */
export const createCaptureBroker = ({ timeoutMs = 20_000 } = {}) => {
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
     * @param {string} id
     * @param {string} message why the app could not capture
     * @returns {boolean} whether a request was waiting for it
     */
    fail(id, message) {
      const waiting = take(id)
      waiting?.reject(new Error(message))
      return waiting !== undefined
    },
  }
}
