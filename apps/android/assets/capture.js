import { listenForCaptures, reportBench, reportCaptureFailure } from './api.js'
import { benchRequestOf, runBench } from './bench.js'

/** A capture id as pi-serve mints them (a UUID). */
const ID = /^[0-9a-f-]{8,64}$/

/** A fixture is named by its file in tools/visual, without `.html`. */
const FIXTURE = /^[a-z0-9-]+$/

/** How long a fixture page may take to load before the capture fails. */
const LOAD_MS = 8000

/** How long a fixture stays up waiting for the shell to report its capture. */
const SHOWN_MS = 15000

/** Time for a loaded fixture's photos to decode and its layout to settle. */
const SETTLE_MS = 250

/** How long to wait before reopening a dropped request stream. */
const RETRY_MS = 1000

/**
 * @typedef {{ id: string, fixture: string }} CaptureRequest
 * @typedef {{
 *   capture?: (id: string) => void,
 *   touch?: (kind: string, x: number, y: number) => void,
 *   frame?: (label: string) => void,
 *   benchDone?: (id: string) => void,
 * }} CaptureShell
 *   `touch`, `frame` and `benchDone` play test runs: a real touch into the WebView,
 *   a frame of the window kept for the run's contact sheet, and that sheet's upload
 */

/**
 * A capture request from pi-serve, or null when its id or fixture name
 * could reach past its place in a url or a script.
 *
 * @param {unknown} data
 * @returns {CaptureRequest | null}
 */
export const captureRequestOf = (data) => {
  if (data === null || typeof data !== 'object') return null
  const { id, fixture } = /** @type {{ id?: unknown, fixture?: unknown }} */ (data)
  if (typeof id !== 'string' || !ID.test(id)) return null
  return typeof fixture === 'string' && FIXTURE.test(fixture) ? { id, fixture } : null
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** How long the fixture agent may take to answer one call; a test script may run a while. */
const CALL_MS = 30000

/** The class on the root while a fixture covers the app; app.css hides the app under it. */
const COVERED = 'fixture-up'

/**
 * Open a fixture page in a sealed frame over the app: `sandbox` without
 * `allow-same-origin` gives it an opaque origin (pi-serve's FIXTURE_CSP
 * says the same), so nothing that runs in it — a test script included —
 * can reach the app's window, cookies or api. The app is hidden under it,
 * so no frame of it can show a conversation.
 *
 * @param {string} name a fixture's name
 * @returns {Promise<HTMLIFrameElement>} once the page has loaded
 */
const openSealed = async (name) => {
  const frame = /** @type {HTMLIFrameElement} */ (document.createElement('iframe'))
  frame.className = 'capture-frame'
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.src = `/tools/visual/${name}.html`
  const loaded = new Promise((resolve, reject) => {
    frame.addEventListener('load', resolve, { once: true })
    setTimeout(() => reject(new Error('the fixture page did not load in time')), LOAD_MS)
  })
  document.documentElement.classList.add(COVERED)
  document.body.append(frame)
  try {
    await loaded
  } catch (error) {
    closeSealed(frame)
    throw error
  }
  return frame
}

/**
 * Take a sealed frame down; the app shows again once none is left.
 *
 * @param {HTMLIFrameElement} frame
 */
const closeSealed = (frame) => {
  frame.remove()
  if (document.querySelector('.capture-frame') === null) {
    document.documentElement.classList.remove(COVERED)
  }
}

let calls = 0

/**
 * Ask the fixture agent inside a sealed frame (public/fixture-agent.js)
 * to do something there, and wait for its answer.
 *
 * @param {HTMLIFrameElement} frame
 * @param {Record<string, unknown>} call an `op` and its fields
 * @returns {Promise<unknown>} what the agent answered
 * @throws {Error} what the agent reported, or when it did not answer in time
 */
const callSealed = (frame, call) =>
  new Promise((resolve, reject) => {
    const id = ++calls
    const target = frame.contentWindow
    if (target === null) return reject(new Error('the fixture page is gone'))
    /** @param {MessageEvent} event */
    const onReply = (event) => {
      const reply =
        /** @type {{ pichatFixtureReply?: unknown, value?: unknown, error?: unknown }} */ (
          event.data ?? {}
        )
      if (event.source !== target || reply.pichatFixtureReply !== id) return
      window.removeEventListener('message', onReply)
      clearTimeout(timer)
      if (typeof reply.error === 'string') reject(new Error(reply.error))
      else resolve(reply.value)
    }
    const timer = setTimeout(() => {
      window.removeEventListener('message', onReply)
      reject(new Error('the fixture page did not answer'))
    }, CALL_MS)
    window.addEventListener('message', onReply)
    target.postMessage({ ...call, pichatFixture: id }, '*')
  })

/**
 * Settle a sealed fixture for a capture or a run: the shell's insets
 * passed in, fonts loaded, photos decoded.
 *
 * @param {HTMLIFrameElement} frame
 */
const settleSealed = async (frame) => {
  const insets = getComputedStyle(document.documentElement)
  await callSealed(frame, {
    op: 'insets',
    top: insets.getPropertyValue('--shell-inset-top'),
    bottom: insets.getPropertyValue('--shell-inset-bottom'),
  })
  await callSealed(frame, { op: 'ready' })
  await sleep(SETTLE_MS)
}

/**
 * Take pi-serve's screenshot requests while the page is visible. Each asks
 * for a UI fixture, never the app itself: the app covers itself with the
 * fixture in a sealed frame, the shell captures its window and posts the
 * PNG to pi-serve itself, then calls `window.piChatCaptured(id)`, which
 * takes the fixture down. Pages that cannot capture (a browser tab, an
 * older app) answer every request with the reason.
 *
 * @param {(CaptureShell & { held?: () => boolean }) | undefined} shell the app's bridge (public/bridge.js)
 */
export const startCaptures = (shell) => {
  /** @type {Map<string, () => void>} */
  const shown = new Map()
  /** @type {Map<string, () => void>} */
  const benchShown = new Map()
  Object.assign(window, {
    piChatCaptured: (/** @type {string} */ id) => {
      shown.get(id)?.()
      shown.delete(id)
    },
    piChatBenchDone: (/** @type {string} */ id) => {
      benchShown.get(id)?.()
      benchShown.delete(id)
    },
  })

  /** Why a sealed frame may not open: the app must hold the bridge's token first. */
  const unheld = () =>
    shell?.held?.() === true ? null : 'the app does not hold its bridge token; reopen PiChat'

  /** @param {CaptureRequest} request */
  const showFixture = async (request) => {
    const frame = await openSealed(request.fixture)
    try {
      await settleSealed(frame)
    } catch (error) {
      closeSealed(frame)
      throw error
    }
    shown.set(request.id, () => closeSealed(frame))
    setTimeout(() => {
      if (shown.delete(request.id)) closeSealed(frame)
    }, SHOWN_MS)
  }

  /**
   * Play a test run on a sealed fixture and report it: the page's log to
   * pi-serve, then the shell uploads its frames and calls
   * `window.piChatBenchDone(id)`, which takes the fixture down.
   *
   * @param {unknown} data
   */
  const serveBench = async (data) => {
    const id = /** @type {{ id?: unknown }} */ (data ?? {}).id
    const request = benchRequestOf(data)
    if (request === null) {
      if (typeof id === 'string' && ID.test(id)) {
        await reportBench(id, {
          error:
            'the app cannot play that plan: a step is malformed or out of range, or it asks for the real app',
        })
      }
      return
    }
    const { touch, frame: keepFrame, benchDone } = shell ?? {}
    if (
      typeof touch !== 'function' ||
      typeof keepFrame !== 'function' ||
      typeof benchDone !== 'function'
    ) {
      await reportBench(request.id, {
        error:
          'This PiChat page cannot run tests: it is a browser tab, or the installed app predates them (install the new APK).',
      })
      return
    }
    const refused = unheld()
    if (refused !== null) return void (await reportBench(request.id, { error: refused }))
    /** @type {HTMLIFrameElement | null} */
    let screen = null
    try {
      screen = await openSealed(request.page)
      await settleSealed(screen)
      const sealed = screen
      const log = await runBench(request.steps, {
        touch: (kind, x, y) => touch.call(shell, kind, x, y),
        frame: (label) => keepFrame.call(shell, label),
        sleep,
        evaluate: (source) => callSealed(sealed, { op: 'evaluate', source }),
        locate: async (target) =>
          /** @type {{ x: number, y: number, w: number, h: number } | null} */ (
            await callSealed(sealed, { op: 'locate', target })
          ),
        viewport: () => ({ w: sealed.clientWidth, h: sealed.clientHeight }),
      })
      benchShown.set(request.id, () => closeSealed(sealed))
      setTimeout(() => {
        if (benchShown.delete(request.id)) closeSealed(sealed)
      }, SHOWN_MS)
      await reportBench(request.id, { log })
      benchDone.call(shell, request.id)
    } catch (error) {
      if (screen !== null) closeSealed(screen)
      await reportBench(request.id, { error: String(error) })
      benchDone.call(shell, request.id)
    }
  }

  /** @param {unknown} data */
  const serve = async (data) => {
    const request = captureRequestOf(data)
    if (request === null) return
    const capture = shell?.capture
    if (typeof capture !== 'function') {
      await reportCaptureFailure(
        request.id,
        'This PiChat page cannot take screenshots: it is a browser tab, or the installed app predates them (install the new APK).',
      )
      return
    }
    const refused = unheld()
    if (refused !== null) return void (await reportCaptureFailure(request.id, refused))
    try {
      await showFixture(request)
      capture.call(shell, request.id)
    } catch (error) {
      shown.delete(request.id)
      await reportCaptureFailure(request.id, String(error))
    }
  }

  /** @type {AbortController | null} */
  let listening = null
  const listen = async () => {
    if (listening !== null) return
    const controller = new AbortController()
    listening = controller
    while (listening === controller && document.visibilityState === 'visible') {
      try {
        await listenForCaptures(
          (kind, data) => void (kind === 'bench' ? serveBench(data) : serve(data)),
          controller.signal,
        )
      } catch {
        if (controller.signal.aborted) break
      }
      await sleep(RETRY_MS)
    }
    if (listening === controller) listening = null
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') return void listen()
    listening?.abort()
    listening = null
  })
  listen()
}
