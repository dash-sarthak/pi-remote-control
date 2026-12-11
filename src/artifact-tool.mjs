/**
 * The artifact tool: saves an interactive component the model wrote — React
 * or a self-contained HTML page — under the session it is talking in, for
 * the app to open in the viewer.
 */

/** @typedef {{ type: 'text', text: string }} ToolContent */
/** @typedef {{ content: ToolContent[], details: { id: string, title: string, language: 'react' | 'html' } | null, isError?: boolean }} ArtifactResult */

/**
 * The marker the tool puts at the end of its result text. The transcript
 * is the only thing that survives a restart, so the card the app draws is
 * keyed off this line rather than in-memory details.
 */
export const ARTIFACT_MARKER = 'pichat-artifact'

/**
 * @param {string} text
 * @returns {ArtifactResult}
 */
const failed = (text) => ({ content: [{ type: 'text', text }], details: null, isError: true })

/**
 * Build the `artifact` ToolDefinition.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown },
 *   artifacts: ReturnType<typeof import('./artifacts.mjs').createArtifactStore>,
 * }} deps
 */
export const createArtifactTool = ({ type, artifacts }) => ({
  name: 'artifact',
  label: 'Artifact',
  description:
    'Save an interactive component for the user to open and interact with: a React component or a self-contained HTML page. Use it whenever the user asks to see, try or play with something — a demo, a visualization, a simulation, a small game, an explorable explanation ("show me an interactive demo of photosynthesis"). React artifacts: write JSX, import only react and react-dom, and `export default` the component to render; it runs full-screen in a sandbox with no network access, so no CDN scripts, fonts or images — inline styles only. HTML artifacts: one complete HTML document with inline scripts and styles, no external resources. Keep artifacts small, self-contained and touch-friendly.',
  promptSnippet: 'artifact — save an interactive React or HTML component the user can open',
  promptGuidelines: [
    'Use artifact when the user asks for something interactive to look at or play with; write React (JSX, default export) unless they ask for a plain HTML page.',
    'The artifact runs offline in a sandbox: only react and react-dom can be imported and nothing loads from the network.',
  ],
  parameters: type.Object({
    title: type.Optional(
      type.String({
        description: 'A short name for the component, shown on its card and page title.',
      }),
    ),
    language: type.String({
      description: "'react' for a default-exported React component, 'html' for a full HTML page.",
    }),
    code: type.String({ description: 'The full source of the artifact.' }),
  }),
  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} _signal
   * @param {unknown} _onUpdate
   * @param {{ sessionManager?: { getSessionId?: () => string } } | undefined} ctx
   * @returns {Promise<ArtifactResult>}
   */
  execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
    const sessionId = ctx?.sessionManager?.getSessionId?.()
    if (typeof sessionId !== 'string' || sessionId === '')
      return failed('No session to save the artifact into.')
    const saved = await artifacts.save({
      sessionId,
      title: typeof params.title === 'string' ? params.title : '',
      language: typeof params.language === 'string' ? params.language : '',
      code: typeof params.code === 'string' ? params.code : '',
    })
    if (saved.status === 'error') return failed(saved.message)
    const { id, title, language } = saved.artifact
    return {
      content: [
        {
          type: 'text',
          text: `Artifact “${title}” (${language}) saved — open it from the card in the chat.\n${ARTIFACT_MARKER} ${id}`,
        },
      ],
      details: { id, title, language },
    }
  },
})
