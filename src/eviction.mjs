/**
 * Old video pictures leave the model's context. Every watch and every
 * look attaches pictures — sheets, frames, strips — and they are re-read
 * on every later turn for as long as the chat lives. Cached, they cost
 * next to nothing; what they cost is window. So, once the chat's context
 * is half full, the pictures of every video tool result but the most
 * recent two are replaced by a line saying how to see them again, and
 * stay out. The user's own photos are never touched. One change to the
 * early messages costs one cache miss; evicting them all at once, once,
 * is the batch.
 *
 * @typedef {{ role: string, toolName?: string, content: unknown, [more: string]: unknown }} Message
 */

/** The tools whose pictures are video pictures. */
export const VIDEO_TOOLS = /** @type {const} */ (['watch_video', 'video_frame'])

/** How full the context must be, in percent of its window, before pictures leave. */
export const EVICT_AT_PERCENT = 50

/** The same, in tokens, when the window is unknown. */
export const EVICT_AT_TOKENS = 100_000

/** The most recent video tool results keep their pictures: the chat is usually still about them. */
export const KEEP_RECENT = 2

/**
 * The line that stands in for a picture.
 *
 * @param {string} toolName
 * @returns {string}
 */
export const stubFor = (toolName) =>
  toolName === 'watch_video'
    ? `[watch_video's picture was shown earlier; call video_frame for a moment of the video, or watch_video again]`
    : `[${toolName}'s picture was shown earlier; call ${toolName} again to see it]`

/**
 * The messages with the pictures of all but the last `keep` video tool
 * results replaced by a line. Messages are copied, never changed in place.
 *
 * @param {Message[]} messages
 * @param {{ keep?: number }} [options]
 * @returns {{ messages: Message[], evicted: number }}
 */
export const evicting = (messages, { keep = KEEP_RECENT } = {}) => {
  const video = messages.flatMap((message, i) =>
    message.role === 'toolResult' &&
    typeof message.toolName === 'string' &&
    /** @type {readonly string[]} */ (VIDEO_TOOLS).includes(message.toolName) &&
    Array.isArray(message.content) &&
    message.content.some((/** @type {{ type?: unknown }} */ part) => part?.type === 'image')
      ? [i]
      : [],
  )
  const stale = new Set(video.slice(0, Math.max(0, video.length - keep)))
  let evicted = 0
  const out = messages.map((message, i) => {
    if (!stale.has(i) || !Array.isArray(message.content)) return message
    return {
      ...message,
      content: message.content.map((/** @type {{ type?: unknown }} */ part) => {
        if (part?.type !== 'image') return part
        evicted += 1
        return { type: 'text', text: stubFor(String(message.toolName)) }
      }),
    }
  })
  return { messages: out, evicted }
}

/**
 * Whether the context is full enough to evict for.
 *
 * @param {{ tokens?: number | null, percent?: number | null } | undefined | null} usage what pi reports of the context
 * @returns {boolean}
 */
export const due = (usage) => {
  if (usage === undefined || usage === null) return false
  if (typeof usage.percent === 'number') return usage.percent >= EVICT_AT_PERCENT
  return (usage.tokens ?? 0) >= EVICT_AT_TOKENS
}

/**
 * A pi extension that keeps old video pictures out of the context once it
 * is half full, from then on. Registered on every session.
 *
 * @returns {(pi: { on(event: 'context', handler: (event: { messages: Message[] }, ctx: { getContextUsage(): unknown }) => unknown): void }) => void}
 */
export const videoEvictionExtension = () => (pi) => {
  let started = false
  pi.on('context', (event, ctx) => {
    if (!started && !due(/** @type {any} */ (ctx.getContextUsage()))) return undefined
    const { messages, evicted } = evicting(event.messages)
    if (evicted === 0) return undefined
    started = true
    return { messages }
  })
}
