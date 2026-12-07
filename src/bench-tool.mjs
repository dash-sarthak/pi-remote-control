/**
 * @typedef {{ type: 'text', text: string } | { type: 'image', data: string, mimeType: string }} ToolContent
 * @typedef {{ content: ToolContent[], details: { page: string, frames: boolean } | null, isError?: boolean }} BenchToolResult
 * @typedef {{ step: number, did: string, value?: unknown, error?: string }} BenchLogEntry
 */

/**
 * @param {string} text
 * @returns {BenchToolResult}
 */
const failed = (text) => ({ content: [{ type: 'text', text }], details: null, isError: true })

/**
 * One line of the run's log, as the model reads it.
 *
 * @param {BenchLogEntry} entry
 * @returns {string}
 */
const logLine = (entry) => {
  const head = `${entry.step}. ${entry.did}`
  if (entry.error !== undefined) return `${head} failed: ${entry.error}`
  if (entry.value !== undefined) return `${head} → ${JSON.stringify(entry.value)}`
  return head
}

const DESCRIPTION = [
  "Test the PiChat app on the user's phone by driving its REAL WebView: real touches through Android's input path (scrolling, touch-action, pointercancel all behave as under a finger), scripts in the page, and filmed frames. Use it to check gestures, scrolling and behaviour over time; headless browsers and dispatchEvent skip the WebView's touch handling and can pass while the phone fails.",
  'The run happens on a test screen laid over the app, then removed. `page` is "app" — the real app, read-only (it can open and scroll real chats; sending, deleting, renaming and model changes are refused) — or the name of a UI fixture in tools/visual (without .html).',
  'Set the stage with actions, not touches: {"act": {"chat": "<id or exact title>"}} opens a chat, {"act": {"home": true}} goes home, {"act": {"drawer": "open"|"closed"}} sets the drawer.',
  'Gestures go on named surfaces, never guessed coordinates: {"tap": "composer"}, {"hold": <target>, "ms": 600?}, {"drag": {"on": <target>, "dx": 120, "dy": 0, "ms": 300?, "holdMs": 450?}, "film": true?}, {"swipe": {"on": <target>, "dir": "up"|"down"|"left"|"right"}}. A <target> is "surface-name", {"surface": "name", "at": [rx, ry] ratios inside it, "label": "aria-label of a control inside it"} , or {"segment": <transcript row number>}. Surfaces: header, menu, home, chat, transcript, jump, composer, composer-field, plus, send, drawer, recents, model-sheet, menu-sheet, picker-sheet, search-sheet, trash-sheet, context-sheet, pick-strip, preview.',
  'Raw steps when a gesture needs exact points: {"touch": [[x, y, ms], ...], "film": true?} — one finger: down at the first point, moving to each later point ms after the previous one, lifting at the last. x, y in css px from the top-left of the screen. At least 2 points.',
  'Plus {"wait": ms}, {"frame": "label"} (one frame of the screen), and {"run": "<body of an async function>"} — runs in the page; what it returns is logged as JSON, e.g. "return document.querySelector(\'.drawer\').hidden". Use it to read state before and after gestures.',
  'film takes a frame every 100 ms from touch down until 400 ms after lift. Frames come back as one contact sheet image, in order. Fails when the app is not open in the foreground.',
].join('\n')

/**
 * Build the `test_app` ToolDefinition: an agent's scripted test run of the
 * PiChat app on the phone, played by the app itself (see public/bench.js).
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Array: (items: unknown, opts?: Record<string, any>) => unknown, Unknown: () => unknown },
 *   captures: { bench(plan: { page: string, steps: unknown[] }, signal?: AbortSignal): Promise<{ log: unknown, sheet: Buffer | null }> },
 * }} deps
 */
export const createBenchTool = ({ type, captures }) => ({
  name: 'test_app',
  label: 'Test App',
  description: DESCRIPTION,
  promptSnippet:
    'test_app — drive the real PiChat app on the phone: touches, scripts, filmed frames',
  promptGuidelines: [
    'For PiChat gestures, scrolling or anything that unfolds over time, verify with test_app on the phone before calling it done; a pass in a headless browser is not evidence.',
  ],
  parameters: type.Object({
    page: type.String({
      description: '"app" for the real app (read-only), or a fixture name in tools/visual',
    }),
    steps: type.Array(type.Unknown(), {
      description: 'touch / wait / frame / run steps, played in order (see the tool description)',
    }),
  }),
  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   * @param {unknown} _onUpdate
   * @param {unknown} _ctx
   * @returns {Promise<BenchToolResult>}
   */
  execute: async (_toolCallId, params, signal, _onUpdate, _ctx) => {
    const { page, steps } = params
    if (typeof page !== 'string' || !Array.isArray(steps) || steps.length === 0) {
      return failed('A test run needs a page ("app" or a fixture name) and at least one step.')
    }
    try {
      const { log, sheet } = await captures.bench({ page, steps }, signal)
      const lines = Array.isArray(log) ? log.map(logLine) : []
      if (sheet !== null)
        lines.push('Contact sheet of the frames attached, in order, left to right then down.')
      /** @type {ToolContent[]} */
      const content = [{ type: 'text', text: [`Test run on "${page}":`, ...lines].join('\n') }]
      if (sheet !== null)
        content.push({ type: 'image', data: sheet.toString('base64'), mimeType: 'image/png' })
      return { content, details: { page, frames: sheet !== null } }
    } catch (error) {
      return failed(
        `The test run failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  },
})
