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
 * is half full, from then on — and that unbricks a chat the provider's
 * safety filter killed: when the last turn died of the filter (GLM's code
 * 1301), the next request goes out without the pictures that turn added,
 * with a note saying why; if it dies again, without every video picture;
 * again, without any picture at all. Once a turn succeeds, the ladder
 * starts over. Registered on every session.
 *
 * @returns {(pi: { on(event: 'context', handler: (event: { messages: Message[] }, ctx: { getContextUsage(): unknown }) => unknown): void }) => void}
 */
export const videoEvictionExtension = () => (pi) => {
  let started = false
  let level = 0
  pi.on('context', (event, ctx) => {
    if (refused(event.messages)) {
      level = Math.min(level + 1, UNBRICK_LEVELS)
      const { messages, evicted, note } = unbricking(event.messages, level)
      if (evicted === 0 || note === null) return undefined
      return { messages: noted(messages, note) }
    }
    level = 0
    if (!started && !due(/** @type {any} */ (ctx.getContextUsage()))) return undefined
    const { messages, evicted } = evicting(event.messages)
    if (evicted === 0) return undefined
    started = true
    return { messages }
  })
}

/** The line that stands in for a picture the filter refused. */
const REFUSED_STUB =
  "[picture removed: the provider's safety filter refused the request that carried it (code 1301); ask video_frame for a smaller piece — a crop, or fewer frames]"

/** The rungs of the ladder: the failed turn's pictures, every video picture, every picture. */
export const UNBRICK_LEVELS = 3

/**
 * Whether the chat's last turn died of the provider's safety filter: its
 * last assistant message is an error whose text names GLM's code 1301 or a
 * content filter.
 *
 * @param {Message[]} messages
 * @returns {boolean}
 */
export const refused = (messages) => {
  const last = [...messages].reverse().find((message) => message.role === 'assistant')
  return (
    last !== undefined &&
    last.stopReason === 'error' &&
    /1301|contentFilter/.test(String(last.errorMessage ?? ''))
  )
}

/**
 * The messages with pictures removed at a rung of the ladder: at 1, the
 * pictures added since the last turn that succeeded (the failed turn's);
 * at 2, every video tool result's pictures; at 3, every picture, the
 * user's own included. Messages are copied, never changed in place.
 *
 * @param {Message[]} messages
 * @param {number} level 1 to UNBRICK_LEVELS
 * @returns {{ messages: Message[], evicted: number, note: string | null }} `note` says what was removed, null when nothing was
 */
export const unbricking = (messages, level) => {
  let since = -1
  messages.forEach((message, i) => {
    if (message.role === 'assistant' && message.stopReason !== 'error') since = i
  })
  const hits = (/** @type {Message} */ message, /** @type {number} */ i) => {
    if (!Array.isArray(message.content)) return false
    if (!message.content.some((/** @type {{ type?: unknown }} */ part) => part?.type === 'image'))
      return false
    if (level >= 3) return true
    if (level === 2) {
      return (
        message.role === 'toolResult' &&
        typeof message.toolName === 'string' &&
        /** @type {readonly string[]} */ (VIDEO_TOOLS).includes(message.toolName)
      )
    }
    return i > since
  }
  let evicted = 0
  const out = messages.map((message, i) => {
    if (!hits(message, i)) return message
    return {
      ...message,
      content: /** @type {any[]} */ (message.content).map(
        (/** @type {{ type?: unknown }} */ part) => {
          if (part?.type !== 'image') return part
          evicted += 1
          return { type: 'text', text: REFUSED_STUB }
        },
      ),
    }
  })
  if (evicted === 0) return { messages, evicted: 0, note: null }
  const pictures = `${evicted} ${evicted === 1 ? 'picture' : 'pictures'}`
  const what =
    level >= 3
      ? `${pictures} the user's own photos included`
      : level === 2
        ? `${pictures} of the video`
        : `${pictures} from the turn before`
  return {
    messages: out,
    evicted,
    note: `[pi-serve] ${what} ${evicted === 1 ? 'was' : 'were'} removed: the provider's safety filter refused the request that carried ${evicted === 1 ? 'it' : 'them'} (code 1301), and would refuse every later one. Say so if they mattered, and ask for them again in smaller pieces — a crop, fewer frames.]`,
  }
}

/**
 * The messages with a note added at the end of the last user message, so
 * the model reads it where it reads the turn.
 *
 * @param {Message[]} messages
 * @param {string} note
 * @returns {Message[]}
 */
const noted = (messages, note) => {
  const at = [...messages].reverse().findIndex((message) => message.role === 'user')
  if (at === -1) return messages
  const i = messages.length - 1 - at
  const user = messages[i]
  if (user === undefined || !Array.isArray(user.content)) return messages
  return messages.map((message, j) =>
    j === i
      ? {
          ...message,
          content: [.../** @type {any[]} */ (message.content), { type: 'text', text: note }],
        }
      : message,
  )
}
