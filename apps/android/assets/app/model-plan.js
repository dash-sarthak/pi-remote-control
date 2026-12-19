/**
 * The model choices Pi RC offers, ranked per mode, and the rule for
 * reading the plan's usage limit from a failed reply. Ported from PiChat's
 * model-plan.js (public/, UPSTREAM.txt) with one owner change (2026-12-19):
 * the ranking below puts GLM-5.3 Flash · Max first, so a new session
 * starts on it; PiChat's own default, GLM-5.4 · High, is second.
 *
 * One plan backs the app — the GLM coding plan — and every model on it
 * draws on the same quota. Switching models never leaves a spent quota
 * behind; it only changes how fast the rest of it is spent.
 */

/** @typedef {'conversation' | 'project'} ChatMode */

/**
 * @typedef {{
 *   provider: string,
 *   model: string,
 *   thinking: 'low' | 'medium' | 'high' | 'max',
 *   label: string,
 *   note: string,
 * }} Choice a model at an effort, offered as one option
 */

/** @typedef {Record<string, number | undefined>} OutOfQuota provider → when its limit lifts (ms) */

/** The plan every choice draws on, as the sheet names it. */
export const PLAN = { provider: 'zai-coding-cn', name: 'GLM' };

/** @type {Choice} */
const GLM_54_HIGH = {
  provider: 'zai-coding-cn',
  model: 'glm-5.4',
  thinking: 'high',
  label: 'GLM-5.4 · High',
  note: 'Flagship coder, sees photos',
};

/** @type {Choice} */
const FLASH_MAX = {
  provider: 'zai-coding-cn',
  model: 'glm-5.3-flash',
  thinking: 'max',
  label: 'GLM-5.3 Flash · Max',
  note: 'Sees photos · ¼ the quota of 5.4 until 24 Dec, then ½',
};

/** @type {Choice} */
const GLM_54_MEDIUM = {
  provider: 'zai-coding-cn',
  model: 'glm-5.4',
  thinking: 'medium',
  label: 'GLM-5.4 · Medium',
  note: '5.4 for small tasks, thinks briefly',
};

/** @type {Choice} */
const FLASH_HIGH = {
  provider: 'zai-coding-cn',
  model: 'glm-5.3-flash',
  thinking: 'high',
  label: 'GLM-5.3 Flash · High',
  note: 'Flash for quick answers, least thinking',
};

/**
 * Each mode's choices, best first; a new chat starts on the first. A
 * model appears only at the efforts chosen for it, so there is no separate
 * effort to pick. A note says what a choice is for and what it costs
 * against the default — the plan's credit multipliers per token, so the
 * ratio holds at any context length.
 *
 * @type {Record<ChatMode, readonly [Choice, ...Choice[]]>}
 */
export const CHOICES = {
  conversation: [FLASH_MAX, GLM_54_HIGH, GLM_54_MEDIUM, FLASH_HIGH],
  project: [FLASH_MAX, GLM_54_HIGH, GLM_54_MEDIUM, FLASH_HIGH],
};

/**
 * @param {{ provider: string, model: string, thinking: string }} a
 * @param {{ provider: string, model: string, thinking: string }} b
 * @returns {boolean}
 */
export const sameChoice = (a, b) =>
  a.provider === b.provider && a.model === b.model && a.thinking === b.thinking;

/**
 * The ranked choice a session is on, or null when its model and effort
 * match none of its mode's.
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
      ) ?? null);

/**
 * The choice a new chat in a mode starts on: the mode's first. It stays so
 * while the plan is out of quota, since every choice draws on that one
 * quota — there is nowhere else to go.
 *
 * @param {ChatMode} mode
 * @returns {Choice}
 */
export const defaultChoice = (mode) => CHOICES[mode][0];

const GLM_QUOTA = /"code"\s*:\s*"?(1308|1310)(?![0-9])/;
const GLM_RESET = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/;
const BEIJING_OFFSET_MS = 8 * 3_600_000;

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
  if (!GLM_QUOTA.test(errorMessage)) return null;
  const reset = errorMessage.match(GLM_RESET);
  if (reset === null) return { provider, until: null };
  const [, y, mo, d, h, mi, s] = reset.map(Number);
  const until =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) -
    BEIJING_OFFSET_MS;
  return { provider, until };
};
