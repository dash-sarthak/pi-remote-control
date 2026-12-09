/**
 * The model choices PiChat offers, in the order the sheet lists them, and
 * the rule for reading the plan's usage limit from a failed reply.
 *
 * One plan backs the app — the GLM coding plan — and every model on it
 * draws on the same quota. Switching models never leaves a spent quota
 * behind; it only changes how fast the rest of it is spent.
 */

/**
 * @typedef {{
 *   provider: string,
 *   model: string,
 *   thinking: 'low' | 'high' | 'max',
 *   label: string,
 *   note: string,
 * }} Choice a model at an effort, offered as one option
 */

/** @typedef {Record<string, number | undefined>} OutOfQuota provider → when its limit lifts (ms) */

/** The plan every choice draws on, as the sheet names it. */
export const PLAN = { provider: 'zai-coding-cn', name: 'GLM' }

/**
 * The choices, the default first: a new chat starts on it. A note says
 * what a choice is for and what it costs against the default — the plan's
 * credit multipliers per token, so the ratio holds at any context length.
 *
 * @type {readonly [Choice, Choice, Choice]}
 */
export const CHOICES = [
  {
    provider: 'zai-coding-cn',
    model: 'glm-5.4',
    thinking: 'high',
    label: 'GLM-5.4 · High',
    note: 'Flagship coder, sees photos',
  },
  {
    provider: 'zai-coding-cn',
    model: 'glm-5.3',
    thinking: 'high',
    label: 'GLM-5.3 · High',
    note: 'Earlier flagship, text only · 1.5× the quota of 5.4',
  },
  {
    provider: 'zai-coding-cn',
    model: 'glm-5.3-flash',
    thinking: 'max',
    label: 'GLM-5.3 Flash · Max',
    note: 'Sees photos · ¼ the quota of 5.4 until 24 Dec, then ½',
  },
]

/**
 * @param {{ provider: string, model: string, thinking: string }} a
 * @param {{ provider: string, model: string, thinking: string }} b
 * @returns {boolean}
 */
export const sameChoice = (a, b) =>
  a.provider === b.provider && a.model === b.model && a.thinking === b.thinking

/**
 * The ranked choice a session is on, or null when its model and effort
 * match none of them.
 *
 * @param {{ provider: string, id: string } | null} model
 * @param {string} thinking
 * @returns {Choice | null}
 */
export const choiceOf = (model, thinking) =>
  model === null
    ? null
    : (CHOICES.find((choice) =>
        sameChoice(choice, { provider: model.provider, model: model.id, thinking }),
      ) ?? null)

const GLM_QUOTA = /"code"\s*:\s*"?(1308|1310)(?![0-9])/
const GLM_RESET = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/
const BEIJING_OFFSET_MS = 8 * 3_600_000

/**
 * The plan's usage limit, read from a failed reply's error: which plan ran
 * out and, when the error says, when it lifts. Passing rate limits,
 * content filters and other errors are not quota hits.
 *
 * @param {string} provider the plan the reply was sent on
 * @param {string} errorMessage
 * @returns {{ provider: string, until: number | null } | null}
 */
export const quotaHit = (provider, errorMessage) => {
  if (!GLM_QUOTA.test(errorMessage)) return null
  const reset = errorMessage.match(GLM_RESET)
  if (reset === null) return { provider, until: null }
  const [, y, mo, d, h, mi, s] = reset.map(Number)
  const until =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) -
    BEIJING_OFFSET_MS
  return { provider, until }
}
