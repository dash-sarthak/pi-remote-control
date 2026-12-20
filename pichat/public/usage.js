import { compactNumber, formatCost } from './format.js'

/**
 * @typedef {import('../src/server.mjs').ChatUsage} ChatUsage
 * @typedef {{ percent: number | null, context: string, rows: Array<[string, string]> }} UsageSummary
 */

/**
 * @param {number} count
 * @param {string} noun singular
 * @returns {string} the count and the noun, plural unless the count is one
 */
const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`

/**
 * What the usage sheet says about a chat: the context window as one line
 * with its whole-number percent, then four rows that each pair related
 * numbers, so the sheet stays short.
 *
 * @param {ChatUsage} usage
 * @returns {UsageSummary}
 */
export const usageSummary = (usage) => {
  const context = usage.context
  const known = context !== null && context.tokens !== null
  return {
    percent: context?.percent == null ? null : Math.round(context.percent),
    context: known
      ? `${compactNumber(context.tokens ?? 0)} of ${compactNumber(context.window)}`
      : 'Known after the next reply',
    rows: [
      [
        'Tokens',
        `${compactNumber(usage.tokens.input)} in · ${compactNumber(usage.tokens.output)} out`,
      ],
      [
        'Cache',
        `${compactNumber(usage.tokens.cacheRead)} read · ${compactNumber(usage.tokens.cacheWrite)} write`,
      ],
      ['Turns', `${counted(usage.messages.user, 'message')} · ${counted(usage.toolCalls, 'tool')}`],
      ['Cost', formatCost(usage.cost)],
    ],
  }
}
