import { fallbackChoice, quotaHit } from '../public/model-plan.js'
import { chatMode } from './chat-context.mjs'

/** How long a plan counts as out when neither its error nor its usage page says. */
const UNKNOWN_RESET_MS = 30 * 60_000

/** What the model reads, out of sight, when its reply moves to another plan mid-run. */
const CARRY_ON =
  'The previous model ran out of plan quota mid-reply; you are taking over this chat. Carry on with the task from where it stopped.'

/**
 * Which plans are out of quota, and until when — one book for the whole
 * server, so a limit one chat hits steers every chat and new chat.
 *
 * @param {() => number} [now]
 */
export const createQuotaBook = (now = Date.now) => {
  /** @type {import('../public/model-plan.js').OutOfQuota} */
  const out = {}
  return {
    /** @returns {import('../public/model-plan.js').OutOfQuota} */
    out: () => ({ ...out }),
    /**
     * @param {string} provider
     * @param {number | null} until when its limit lifts; null when unknown
     */
    mark(provider, until) {
      out[provider] = until ?? now() + UNKNOWN_RESET_MS
    },
  }
}

/** @typedef {ReturnType<typeof createQuotaBook>} QuotaBook */

/**
 * When Kimi's spent limits lift, from its coding plan's `/usages` page:
 * the latest reset among the limits used up, or null when none is.
 *
 * @param {unknown} page
 * @returns {number | null}
 */
export const kimiResetAt = (page) => {
  const usages =
    /** @type {{ usages?: Record<string, { used_ratio?: unknown, reset_time?: unknown }> } | null} */ (
      page
    )?.usages
  if (usages === undefined || usages === null || typeof usages !== 'object') return null
  const resets = Object.values(usages)
    .filter((limit) => Number(limit?.used_ratio) >= 1 && typeof limit.reset_time === 'string')
    .map((limit) => Date.parse(String(limit.reset_time)))
    .filter((at) => !Number.isNaN(at))
  return resets.length === 0 ? null : Math.max(...resets)
}

/**
 * @typedef {{
 *   cwd: string,
 *   model?: { baseUrl?: string },
 *   modelRegistry: {
 *     find(provider: string, id: string): unknown,
 *     getApiKeyForProvider(provider: string): Promise<string | undefined>,
 *   },
 * }} FallbackContext the parts of pi's extension context this uses
 */

/**
 * A pi extension that moves a chat to its mode's best model on another
 * plan when its plan's usage limit stops a reply, and finishes the reply
 * there:
 *
 * - The switch happens as the failed reply ends. When pi retries the
 *   error itself (Kimi's limit comes as a plain 429), the retry already
 *   runs on the new model.
 * - When pi does not retry (GLM's code 1308), the run carries on once
 *   before it settles, with a hidden note to the new model.
 *
 * Other errors are left alone. Nothing changes when every plan is out.
 *
 * @param {{
 *   conversationsDir: string,
 *   book: QuotaBook,
 *   now?: () => number,
 *   fetchJson?: (url: string, apiKey: string) => Promise<unknown>,
 * }} options
 * @returns {(pi: { on(event: string, handler: Function): unknown, setModel(model: unknown): Promise<boolean>, setThinkingLevel(level: string): void }) => void}
 */
export const quotaFallbackExtension =
  ({ conversationsDir, book, now = Date.now, fetchJson = fetchUsage }) =>
  (pi) => {
    let switched = false

    /**
     * @param {FallbackContext} ctx
     * @param {string} provider
     * @returns {Promise<number | null>}
     */
    const resetFromUsagePage = async (ctx, provider) => {
      const base = ctx.model?.baseUrl
      if (provider !== 'kimi-coding' || base === undefined) return null
      const key = await ctx.modelRegistry.getApiKeyForProvider(provider)
      if (key === undefined) return null
      return kimiResetAt(await fetchJson(`${base}/usages`, key).catch(() => null))
    }

    pi.on(
      'message_end',
      async (
        /** @type {{ message?: { role?: string, provider?: string, stopReason?: string, errorMessage?: string } }} */ event,
        /** @type {FallbackContext} */ ctx,
      ) => {
        const message = event.message
        if (message?.role !== 'assistant') return
        if (message.stopReason !== 'error') {
          switched = false
          return
        }
        const hit = quotaHit(message.provider ?? '', message.errorMessage ?? '')
        if (hit === null) return
        book.mark(hit.provider, hit.until ?? (await resetFromUsagePage(ctx, hit.provider)))
        const to = fallbackChoice(chatMode(ctx.cwd, conversationsDir), book.out(), now())
        if (to === null) return
        const model = ctx.modelRegistry.find(to.provider, to.model)
        if (model === undefined || model === null || !(await pi.setModel(model))) return
        pi.setThinkingLevel(to.thinking)
        switched = true
      },
    )

    pi.on('agent_before_settle', (/** @type {{ entries: unknown[] }} */ event) => {
      if (!switched) return undefined
      switched = false
      return {
        entries: [
          ...event.entries,
          {
            type: 'custom_message',
            customType: 'pichat-plan-switch',
            content: CARRY_ON,
            display: false,
          },
        ],
        continue: true,
      }
    })
  }

/**
 * GET a JSON page with a bearer key, giving up after ten seconds.
 *
 * @param {string} url
 * @param {string} apiKey
 * @returns {Promise<unknown>}
 */
const fetchUsage = async (url, apiKey) => {
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  })
  return res.ok ? res.json() : null
}
