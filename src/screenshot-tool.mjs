import { FIXTURES_ONLY } from './captures.mjs'

/**
 * @typedef {{ type: 'text', text: string } | { type: 'image', data: string, mimeType: string }} ToolContent
 * @typedef {{ content: ToolContent[], details: { fixture: string, width: number, height: number } | null, isError?: boolean }} ScreenshotResult
 */

/** A fixture is named by its file in tools/visual, without `.html`. */
const FIXTURE_NAME = /^[a-z0-9-]+$/

/**
 * The pixel size a PNG declares in its IHDR chunk.
 *
 * @param {Buffer} png
 * @returns {{ width: number, height: number }} zeros when the header is too short
 */
const pngSize = (png) =>
  png.length >= 24
    ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
    : { width: 0, height: 0 }

/**
 * @param {string} text
 * @returns {ScreenshotResult}
 */
const failed = (text) => ({ content: [{ type: 'text', text }], details: null, isError: true })

/**
 * Build the `screenshot_app` ToolDefinition: a screenshot of a UI fixture
 * page the PiChat app on the user's phone shows for the moment of the
 * capture, taken by the app itself (real WebView, real fonts, device
 * pixels). Never the real app: see FIXTURES_ONLY.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown },
 *   captures: { request(request: { fixture: string | null }, signal?: AbortSignal): Promise<Buffer> },
 *   fixtures: () => Promise<string[]>,
 * }} deps `fixtures` lists the fixture names there are
 */
export const createScreenshotTool = ({ type, captures, fixtures }) => ({
  name: 'screenshot_app',
  label: 'App Screenshot',
  description:
    "Take a screenshot of a PiChat UI fixture page, rendered by the phone's own WebView with the real fonts and pixel density: the app briefly shows tools/visual/<fixture>.html (made-up chats, sealed off from the app) and captures that. The real app is never captured: it holds the user's conversations. Fails when the app is not open in the foreground.",
  promptSnippet: 'screenshot_app — screenshot a PiChat UI fixture as it renders on the phone',
  promptGuidelines: [
    'For PiChat UI work, use screenshot_app and look at the image before reasoning from CSS or measuring pixels; the phone is the ground truth, headless browser shots are not.',
  ],
  parameters: type.Object({
    fixture: type.String({
      description: 'A fixture page in tools/visual, named without .html (e.g. "models").',
    }),
  }),
  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   * @param {unknown} _onUpdate
   * @param {unknown} _ctx
   * @returns {Promise<ScreenshotResult>}
   */
  execute: async (_toolCallId, params, signal, _onUpdate, _ctx) => {
    const fixture = params.fixture
    if (typeof fixture !== 'string') return failed(FIXTURES_ONLY)
    const known = await fixtures()
    if (!FIXTURE_NAME.test(fixture) || !known.includes(fixture)) {
      return failed(`No fixture "${fixture}". Fixtures: ${known.join(', ')}.`)
    }
    try {
      const png = await captures.request({ fixture }, signal)
      const { width, height } = pngSize(png)
      const what = `fixture "${fixture}"`
      return {
        content: [
          { type: 'text', text: `Screenshot of ${what}, ${width}×${height} device pixels.` },
          { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
        ],
        details: { fixture, width, height },
      }
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error))
    }
  },
})
