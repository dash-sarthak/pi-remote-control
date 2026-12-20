/**
 * How well file edits go, read from pi session logs: edit success and
 * failure kinds, bash edits the guard refused, how many changes each
 * editing turn carries, and token usage — per phase, so a change to the
 * edit tool can be compared with what came before it.
 *
 * @typedef {{ name: string, from: string }} Phase a phase runs from its
 *   ISO timestamp until the next phase starts
 * @typedef {{ cwd: string, entries: any[] }} SessionLog parsed jsonl lines
 * @typedef {{
 *   from: string, prompts: number, turns: number,
 *   editCalls: number, editOk: number, errors: Record<string, number>,
 *   loose: number, alreadyApplied: number, noChange: number,
 *   editTurns: number, changes: number, writeCalls: number, guardRefusals: number,
 *   tokens: { input: number, cacheRead: number, output: number, cost: number },
 *   editTurnContext: number,
 * }} PhaseStats
 */

/** Failure kinds by the first pattern their error text matches. */
const FAILURE_KINDS = /** @type {const} */ ([
  ['refused', /read-guard|edit refused/],
  [
    'arguments',
    /Invalid arguments|Validation failed|give either oldText|give newText|must be a string|oldText is empty/,
  ],
  ['notFound', /not found|Could not find/],
  ['ambiguous', /matches \d+ places|occurrences/i],
  ['missingFile', /does not exist|already exists|ENOENT/],
])

/** @param {string} from @returns {PhaseStats} */
const emptyStats = (from) => ({
  from,
  prompts: 0,
  turns: 0,
  editCalls: 0,
  editOk: 0,
  errors: {},
  loose: 0,
  alreadyApplied: 0,
  noChange: 0,
  editTurns: 0,
  changes: 0,
  writeCalls: 0,
  guardRefusals: 0,
  tokens: { input: 0, cacheRead: 0, output: 0, cost: 0 },
  editTurnContext: 0,
})

/**
 * @param {Record<string, unknown>} args an edit call's arguments
 * @returns {number} the changes it asks for
 */
const changesIn = (args) => (Array.isArray(args?.edits) ? args.edits.length : 1)

/**
 * @param {string} text an edit error
 * @returns {string} its failure kind
 */
const failureKind = (text) =>
  FAILURE_KINDS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other'

/**
 * Aggregate session logs into per-phase stats.
 *
 * @param {SessionLog[]} sessions
 * @param {Phase[]} phases in time order
 * @param {RegExp[]} [exclude] sessions whose cwd matches are left out
 * @returns {Record<string, PhaseStats>}
 */
export const collectStats = (sessions, phases, exclude = []) => {
  /** @type {Record<string, PhaseStats>} */
  const stats = Object.fromEntries(phases.map((phase) => [phase.name, emptyStats(phase.from)]))
  const starts = phases.map((phase) => ({ name: phase.name, at: Date.parse(phase.from) }))
  /** @param {string | undefined} timestamp */
  const phaseOf = (timestamp) => {
    const at = Date.parse(timestamp ?? '')
    const phase = starts.filter((start) => start.at <= at).at(-1)
    return phase === undefined ? undefined : stats[phase.name]
  }
  for (const session of sessions) {
    if (exclude.some((pattern) => pattern.test(session.cwd))) continue
    for (const entry of session.entries) {
      const message = entry?.message
      const phase = phaseOf(entry?.timestamp)
      if (message === undefined || phase === undefined) continue
      if (message.role === 'user') phase.prompts++
      if (message.role === 'assistant') {
        phase.turns++
        const usage = message.usage ?? {}
        const context = (usage.input ?? 0) + (usage.cacheRead ?? 0)
        phase.tokens.input += usage.input ?? 0
        phase.tokens.cacheRead += usage.cacheRead ?? 0
        phase.tokens.output += usage.output ?? 0
        phase.tokens.cost += usage.cost?.total ?? 0
        const calls = (message.content ?? []).filter(
          (/** @type {any} */ c) => c.type === 'toolCall',
        )
        const edits = calls.filter((/** @type {any} */ c) => c.name === 'edit')
        phase.writeCalls += calls.filter((/** @type {any} */ c) => c.name === 'write').length
        if (edits.length > 0) {
          phase.editTurns++
          phase.editTurnContext += context
          for (const call of edits) {
            phase.editCalls++
            phase.changes += changesIn(call.arguments)
          }
        }
      }
      if (message.role === 'toolResult') {
        const text = (message.content ?? []).map((/** @type {any} */ c) => c.text ?? '').join('')
        if (message.toolName === 'bash' && message.isError && text.startsWith('edit-guard:')) {
          phase.guardRefusals++
        }
        if (message.toolName !== 'edit') continue
        if (message.isError) {
          const kind = failureKind(text)
          phase.errors[kind] = (phase.errors[kind] ?? 0) + 1
          continue
        }
        phase.editOk++
        if (/matched ignoring whitespace/.test(text)) phase.loose++
        if (/already applied/.test(text)) phase.alreadyApplied++
        if (/^No change/.test(text)) phase.noChange++
      }
    }
  }
  return stats
}

/** @param {number} n */
const short = (n) =>
  n >= 1e6
    ? `${(n / 1e6).toFixed(1)}M`
    : n >= 1e3
      ? `${(n / 1e3).toFixed(1)}k`
      : String(Math.round(n))

/** @param {number} part @param {number} whole */
const percent = (part, whole) => (whole === 0 ? '—' : `${((100 * part) / whole).toFixed(1)}%`)

/** @param {number} part @param {number} whole */
const ratio = (part, whole) => (whole === 0 ? '—' : (part / whole).toFixed(2))

const KIND_NAMES = /** @type {Record<string, string>} */ ({
  notFound: 'not found',
  ambiguous: 'ambiguous',
  arguments: 'bad arguments',
  refused: 'refused',
  missingFile: 'missing file',
  other: 'other',
})

/**
 * @param {Record<string, PhaseStats>} stats
 * @returns {string} a plain-text report, one block per phase
 */
export const formatStats = (stats) =>
  Object.entries(stats)
    .map(([name, s]) => {
      const failures = Object.entries(s.errors)
        .map(([kind, n]) => `${KIND_NAMES[kind] ?? kind} ${n}`)
        .join(', ')
      const context = s.tokens.input + s.tokens.cacheRead
      return [
        `${name} (from ${s.from}) — ${s.prompts} prompts, ${s.turns} turns`,
        `  edit calls ${s.editCalls}   success ${percent(s.editOk, s.editCalls)}   changes ${s.changes}   edit turns ${s.editTurns}   changes per edit turn ${ratio(s.changes, s.editTurns)}`,
        `  failures: ${failures === '' ? 'none' : failures}`,
        `  loose matches ${s.loose}   already applied ${s.alreadyApplied}   no change ${s.noChange}   write calls ${s.writeCalls}   bash edits refused ${s.guardRefusals}`,
        `  tokens: input ${short(s.tokens.input)}   cache read ${short(s.tokens.cacheRead)}   output ${short(s.tokens.output)}   est. cost $${s.tokens.cost.toFixed(2)}`,
        `  per prompt: ${s.prompts === 0 ? '—' : short(context / s.prompts)} context, ${s.prompts === 0 ? '—' : short(s.tokens.output / s.prompts)} output   per change: ${s.changes === 0 ? '—' : short(s.editTurnContext / s.changes)} context   edit turns' share of context ${percent(s.editTurnContext, context)}`,
      ].join('\n')
    })
    .join('\n\n')
