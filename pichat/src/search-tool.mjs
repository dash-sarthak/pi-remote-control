/**
 * The `youtube_search` tool: videos for a query, YouTube's own search
 * first and yt-dlp's `ytsearch` when it refuses. The model gets up to ten
 * hits, one per line with its length, channel, reach and the link that
 * `watch_video` reads.
 *
 * @typedef {{ content: Array<{ type: 'text', text: string }>, details: Record<string, unknown>, isError?: boolean }} ToolResult
 */

import { clock } from './captions.mjs'

/** A search lists this many videos at most, whichever source answered. */
export const LISTED_HITS = 10

/**
 * @param {number} n a count
 * @returns {string} `19.3M`, `574K`, `12`
 */
const compact = (n) => {
  if (n >= 1e6) return `${Number((n / 1e6).toFixed(1))}M`
  if (n >= 1e3) return `${Number((n / 1e3).toFixed(1))}K`
  return String(n)
}

/**
 * @param {unknown} error
 * @returns {string} what an error says, on one line
 */
const reason = (error) =>
  (error instanceof Error ? error.message : String(error)).trim().split('\n')[0] ?? ''

/**
 * A hit as two lines: what it is, then where it is.
 *
 * @param {import('./youtube.mjs').SearchHit} each
 * @param {number} index
 * @returns {string[]}
 */
const lineOf = (each, index) => [
  `${index + 1}. ${each.durationSeconds !== null ? `[${clock(each.durationSeconds * 1000)}] ` : ''}${each.title}` +
    `${each.channel === '' ? '' : ` — ${each.channel}`}` +
    `${each.views === null ? '' : ` · ${compact(each.views)} views`}` +
    `${each.published === null ? '' : ` · ${each.published}`}`,
  `   ${each.url}`,
]

/**
 * The list as the model reads it: a header, the hits, where to go next.
 *
 * @param {string} query
 * @param {import('./youtube.mjs').SearchHit[]} hits
 * @param {'youtube' | 'yt-dlp'} source
 * @param {string | null} note what went wrong on the way, when it did
 * @returns {ToolResult}
 */
const render = (query, hits, source, note) => {
  const cut = hits.slice(0, LISTED_HITS)
  return {
    content: [
      {
        type: 'text',
        text: [
          `${cut.length} videos for "${query}"${note === null ? ':' : ` — ${note} — found through yt-dlp:`}`,
          '',
          ...cut.flatMap((each, index) => lineOf(each, index)),
          '',
          'Pass any link to watch_video to read its transcript.',
        ].join('\n'),
      },
    ],
    details: { query, source, hits: cut.length },
  }
}

/**
 * @param {string} text
 * @returns {ToolResult}
 */
const failed = (text) => ({ content: [{ type: 'text', text }], details: {}, isError: true })

/**
 * Build the `youtube_search` ToolDefinition handed to every pi session.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown, Optional: (schema: any) => unknown },
 *   youtube: { search(query: string, signal?: AbortSignal): Promise<import('./youtube.mjs').SearchHit[]> },
 *   ytdlp: { search(query: string, signal?: AbortSignal): Promise<import('./youtube.mjs').SearchHit[]> },
 * }} deps
 */
export const createSearchTool = ({ type, youtube, ytdlp }) => ({
  name: 'youtube_search',
  label: 'YouTube Search',
  description:
    'Search YouTube for videos on a topic. Returns up to 10 results: title, channel, length, views, when published, and the link — pass a link to watch_video to read one.',
  promptSnippet: 'youtube_search — find videos on a topic on YouTube, in about a second',
  promptGuidelines: [
    'Call youtube_search when the user asks for videos on a topic — tutorials, reviews, talks, music, event footage — or says "search YouTube": watching is what they want. Facts and pages stay with web_search. A result worth reading? Pass its link to watch_video.',
  ],
  parameters: type.Object({
    query: type.String({
      description: 'The search query. Keywords work better than full sentences.',
    }),
  }),
  /**
   * @param {string} _toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   * @param {unknown} _onUpdate
   * @param {unknown} _ctx
   * @returns {Promise<ToolResult>}
   */
  execute: async (_toolCallId, params, signal, _onUpdate, _ctx) => {
    const query = typeof params.query === 'string' ? params.query.trim() : ''
    if (query === '') return failed('youtube_search needs what to look for in `query`.')
    /** @type {string[]} */
    const failures = []
    try {
      return render(query, await youtube.search(query, signal), 'youtube', null)
    } catch (error) {
      if (signal?.aborted === true) return failed('Searching YouTube was aborted.')
      failures.push(`YouTube's own search refused (${reason(error)})`)
    }
    try {
      return render(query, await ytdlp.search(query, signal), 'yt-dlp', failures.join(' '))
    } catch (error) {
      failures.push(`yt-dlp: ${reason(error)}`)
    }
    return failed(`Could not search YouTube for "${query}". ${failures.join(' ')}`)
  },
})
