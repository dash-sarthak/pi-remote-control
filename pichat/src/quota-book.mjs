import { quotaHit } from '../public/model-plan.js'

/** How long the plan counts as out when its error does not say when the limit lifts. */
const UNKNOWN_RESET_MS = 30 * 60_000

/**
 * Whether the plan is out of quota, and until when — one book for the whole
 * server, so a limit one chat hits is known to every chat and new chat.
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
 * A pi extension that notes when the plan's usage limit stopped a reply,
 * and until when it lifts, so the model sheet can say so and dim. Other
 * errors are left alone. With one plan behind every choice there is no
 * other model to carry on to: the failed reply stands.
 *
 * @param {{ book: QuotaBook }} options
 * @returns {(pi: {
 *   on(
 *     event: string,
 *     handler: (event: {
 *       message?: { role?: string, provider?: string, stopReason?: string, errorMessage?: string },
 *     }) => void,
 *   ): unknown,
 * }) => void}
 */
export const quotaWatchExtension =
  ({ book }) =>
  (pi) => {
    pi.on('message_end', (event) => {
      const message = event.message
      if (message?.role !== 'assistant' || message.stopReason !== 'error') return
      const hit = quotaHit(message.provider ?? '', message.errorMessage ?? '')
      if (hit !== null) book.mark(hit.provider, hit.until)
    })
  }
