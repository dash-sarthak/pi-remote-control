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

/** Time for the real app on the test screen to fetch its first data and render. */
const APP_BOOT_MS = 1500

/** How long to wait before reopening a dropped request stream. */
const RETRY_MS = 1000

/**
 * @typedef {{ id: string, fixture: string | null }} CaptureRequest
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
  if (fixture === null || fixture === undefined) return { id, fixture: null }
  return typeof fixture === 'string' && FIXTURE.test(fixture) ? { id, fixture } : null
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Where a gesture's target sits on the test screen: a named surface, a
 * point inside one, a labelled control inside one, or a transcript row.
 * Null when it is not on screen (absent, or hidden at zero size).
 *
 * @param {any} page the test screen's window
 * @param {import('./bench.js').BenchTarget} target
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
const locateIn = (page, target) => {
  const doc = /** @type {Document} */ (page.document)
  /** @type {Element | null} */
  let node = null
  if (typeof target === 'string') {
    node = doc.querySelector(`[data-component="${target}"]`)
  } else if ('segment' in target) {
    node = doc.querySelector(`.transcript [data-segment="${target.segment}"]`)
  } else {
    const surface = doc.querySelector(`[data-component="${target.surface}"]`)
    node =
      target.label !== undefined && surface !== null
        ? surface.querySelector(`[aria-label="${CSS.escape(target.label)}"]`)
        : surface
  }
  if (node === null) return null
  const rect = node.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
}

/**
 * A setup action on the test screen, through the app's bench hook: open a
 * chat, go home, set the drawer. Fixtures take no actions.
 *
 * @param {any} page the test screen's window
 * @param {import('./bench.js').BenchAct['act']} what
 * @returns {Promise<unknown>} what the hook says it did
 */
const actIn = async (page, what) => {
  const bench = page.__bench
  if (bench === undefined) throw new Error('this page takes no actions')
  if ('chat' in what) return bench.openChat(what.chat)
  if ('home' in what) return bench.home()
  return bench.drawer(what.drawer === 'open')
}

/**
 * Take pi-serve's screenshot requests while the page is visible. The shell
 * captures its own window and posts the PNG to pi-serve itself, then calls
 * `window.piChatCaptured(id)`. A fixture request first covers the app with
 * the fixture page, which the shell's report takes down again. Pages that
 * cannot capture (a browser tab, an older app) answer every request with
 * the reason.
 *
 * @param {CaptureShell | undefined} shell `window.PiChatShell`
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

  /** @param {CaptureRequest} request */
  const showFixture = async (request) => {
    const frame = /** @type {HTMLIFrameElement} */ (document.createElement('iframe'))
    frame.className = 'capture-frame'
    frame.setAttribute('aria-hidden', 'true')
    frame.src = `/tools/visual/${request.fixture}.html`
    const loaded = new Promise((resolve, reject) => {
      frame.addEventListener('load', resolve, { once: true })
      setTimeout(() => reject(new Error('the fixture page did not load in time')), LOAD_MS)
    })
    document.body.append(frame)
    await loaded
    const page = frame.contentDocument
    if (page === null) throw new Error('the fixture page is not readable')
    const insets = getComputedStyle(document.documentElement)
    for (const name of ['--shell-inset-top', '--shell-inset-bottom']) {
      page.documentElement.style.setProperty(name, insets.getPropertyValue(name))
    }
    await page.fonts.ready
    await sleep(SETTLE_MS)
    shown.set(request.id, () => frame.remove())
    setTimeout(() => {
      if (shown.delete(request.id)) frame.remove()
    }, SHOWN_MS)
  }

  /**
   * Cover the app with the test screen for a run: the real app in read-only
   * bench mode, or a fixture, settled and ready for touches.
   *
   * @param {string} page `app` or a fixture name
   * @returns {Promise<HTMLIFrameElement>}
   */
  const showBench = async (page) => {
    const frame = /** @type {HTMLIFrameElement} */ (document.createElement('iframe'))
    frame.className = 'capture-frame'
    frame.setAttribute('aria-hidden', 'true')
    frame.src = page === 'app' ? '/?bench' : `/tools/visual/${page}.html`
    const loaded = new Promise((resolve, reject) => {
      frame.addEventListener('load', resolve, { once: true })
      setTimeout(() => reject(new Error('the test page did not load in time')), LOAD_MS)
    })
    document.body.append(frame)
    await loaded
    await frame.contentDocument?.fonts.ready
    await sleep(page === 'app' ? APP_BOOT_MS : SETTLE_MS)
    return frame
  }

  /**
   * Play a test run on the test screen and report it: the page's log to
   * pi-serve, then the shell uploads its frames and calls
   * `window.piChatBenchDone(id)`, which takes the test screen down.
   *
   * @param {unknown} data
   */
  const serveBench = async (data) => {
    const id = /** @type {{ id?: unknown }} */ (data ?? {}).id
    const request = benchRequestOf(data)
    if (request === null) {
      if (typeof id === 'string' && ID.test(id)) {
        await reportBench(id, {
          error: 'the app cannot play that plan: a step is malformed or out of range',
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
    /** @type {HTMLIFrameElement | null} */
    let screen = null
    try {
      screen = await showBench(request.page)
      const page = /** @type {any} */ (screen.contentWindow)
      const log = await runBench(request.steps, {
        touch: (kind, x, y) => touch.call(shell, kind, x, y),
        frame: (label) => keepFrame.call(shell, label),
        sleep,
        evaluate: (source) => new page.Function(`return (async () => {\n${source}\n})()`)(),
        locate: async (target) => locateIn(page, target),
        viewport: () => ({ w: page.innerWidth, h: page.innerHeight }),
        act: (what) => actIn(page, what),
      })
      const shown = screen
      benchShown.set(request.id, () => shown.remove())
      setTimeout(() => {
        if (benchShown.delete(request.id)) shown.remove()
      }, SHOWN_MS)
      await reportBench(request.id, { log })
      benchDone.call(shell, request.id)
    } catch (error) {
      screen?.remove()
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
    try {
      if (request.fixture !== null) await showFixture(request)
      capture.call(shell, request.id)
    } catch (error) {
      document.querySelector('.capture-frame')?.remove()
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
