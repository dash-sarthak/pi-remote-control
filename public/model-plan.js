/**
 * The model choices PiChat offers, ranked per mode, and the rule for
 * moving to another plan when one runs out of quota.
 *
 * Two plans back the app: the Kimi coding plan (`kimi-coding`) and the
 * GLM coding plan (`zai-coding-cn`). Each has its own quota, shared by
 * every model on that plan, so falling back always means changing plan.
 */

/** @typedef {'conversation' | 'project'} ChatMode */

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

/** @type {Record<ChatMode, readonly Choice[]>} */
export const CHOICES = {
  project: [
    {
      provider: 'kimi-coding',
      model: 'k3',
      thinking: 'high',
      label: 'Kimi K3 · High',
      note: 'Top coding at a fair quota cost',
    },
    {
      provider: 'kimi-coding',
      model: 'k3.1-pro',
      thinking: 'high',
      label: 'Kimi K3.1 Pro · High',
      note: 'Longest tasks, burns Kimi quota faster',
    },
    {
      provider: 'zai-coding-cn',
      model: 'glm-5.4',
      thinking: 'high',
      label: 'GLM-5.4 · High',
      note: 'Strong coder on the GLM plan',
    },
    {
      provider: 'zai-coding-cn',
      model: 'glm-5.4',
      thinking: 'max',
      label: 'GLM-5.4 · Max',
      note: 'Hard problems, shorter sessions',
    },
    {
      provider: 'kimi-coding',
      model: 'kimi-for-coding',
      thinking: 'high',
      label: 'Kimi K2.8 · High',
      note: 'Older Kimi coder',
    },
    {
      provider: 'zai-coding-cn',
      model: 'glm-5.3-flash',
      thinking: 'max',
      label: 'GLM-5.3 Flash · Max',
      note: 'Longest sessions, least sharp',
    },
  ],
  conversation: [
    {
      provider: 'zai-coding-cn',
      model: 'glm-5.3-flash',
      thinking: 'max',
      label: 'GLM-5.3 Flash · Max',
      note: 'Longest sessions, sees photos, keeps Kimi for projects',
    },
    {
      provider: 'kimi-coding',
      model: 'k3',
      thinking: 'high',
      label: 'Kimi K3 · High',
      note: 'Sharper, on the Kimi plan',
    },
    {
      provider: 'zai-coding-cn',
      model: 'glm-5.4',
      thinking: 'high',
      label: 'GLM-5.4 · High',
      note: 'Sharper and quicker, about 3× the quota',
    },
    {
      provider: 'zai-coding-cn',
      model: 'glm-5.4',
      thinking: 'max',
      label: 'GLM-5.4 · Max',
      note: 'Thinks longest',
    },
  ],
}

/**
 * @param {{ provider: string, model: string, thinking: string }} a
 * @param {{ provider: string, model: string, thinking: string }} b
 * @returns {boolean}
 */
export const sameChoice = (a, b) =>
  a.provider === b.provider && a.model === b.model && a.thinking === b.thinking

/**
 * The ranked choice a session is on, or null when its model and effort
 * are not one of the mode's choices.
 *
 * @param {ChatMode} mode
 * @param {{ provider: string, id: string } | null} model
 * @param {string} thinking
 * @returns {Choice | null}
 */
export const choiceOf = (mode, model, thinking) =>
  model === null
    ? null
    : (CHOICES[mode].find((choice) =>
        sameChoice(choice, { provider: model.provider, model: model.id, thinking }),
      ) ?? null)

/**
 * @param {string} provider
 * @param {OutOfQuota} out
 * @param {number} now
 * @returns {boolean}
 */
const isOut = (provider, out, now) => (out[provider] ?? 0) > now

/**
 * The choice a new chat starts on: the best one whose plan has quota, or
 * the top one when every plan is out (its error then says when it lifts).
 *
 * @param {ChatMode} mode
 * @param {OutOfQuota} out
 * @param {number} now
 * @returns {Choice}
 */
export const defaultChoice = (mode, out, now) => {
  const ranked = CHOICES[mode]
  return (
    ranked.find((choice) => !isOut(choice.provider, out, now)) ?? /** @type {Choice} */ (ranked[0])
  )
}

/**
 * Where a chat goes when its plan runs out: the best choice on a plan
 * that still has quota, or null when none has.
 *
 * @param {ChatMode} mode
 * @param {OutOfQuota} out
 * @param {number} now
 * @returns {Choice | null}
 */
export const fallbackChoice = (mode, out, now) =>
  CHOICES[mode].find((choice) => !isOut(choice.provider, out, now)) ?? null

const KIMI_QUOTA = /exceeded_current_quota_error|reached your \d+-hour usage limit/i
const GLM_QUOTA = /"code"\s*:\s*"?(1308|1310)(?![0-9])/
const GLM_RESET = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/
const BEIJING_OFFSET_MS = 8 * 3_600_000

/**
 * A plan's usage limit, read from a failed reply's error: which plan ran
 * out and, when the error says, when it lifts. Passing rate limits,
 * content filters and other errors are not quota hits.
 *
 * @param {string} provider the plan the reply was sent on
 * @param {string} errorMessage
 * @returns {{ provider: string, until: number | null } | null}
 */
export const quotaHit = (provider, errorMessage) => {
  if (KIMI_QUOTA.test(errorMessage)) return { provider, until: null }
  if (!GLM_QUOTA.test(errorMessage)) return null
  const reset = errorMessage.match(GLM_RESET)
  if (reset === null) return { provider, until: null }
  const [, y, mo, d, h, mi, s] = reset.map(Number)
  const until =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) -
    BEIJING_OFFSET_MS
  return { provider, until }
}
