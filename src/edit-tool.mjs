/**
 * The one standard edit tool. Registered as `edit` it replaces pi's
 * built-in; `write` is re-registered hidden so edit is the only file
 * tool any session sees. Every op flows through the same queue, the same
 * freshness tracking and the same rules — including anything a future
 * sub-agent calls.
 *
 * Surface (one file per call, exactly one of `edits` / `create` /
 * `rewrite`):
 * - `edits`: ops applied in order, each against the state the previous op
 *   left — `{ oldText, newText?, all? }` replaces (newText omitted =
 *   delete; all = every occurrence), `{ text, before? | after? }` inserts
 *   whole lines next to the line holding an anchor text (no anchor
 *   appends as the final line).
 * - `create`: make the file with this content; refuses if it exists.
 * - `rewrite`: replace the whole content; file must exist.
 *
 * Text is the anchor (see edit-ops.mjs): an edit applies wherever its text
 * uniquely matches the file as it is now, whether or not the session read
 * it, and survives a format pass in between. Nothing is refused for being
 * stale. Reads and this tool's own edits still record the file's signature
 * (mtime + size) so a not-found error can say the file changed underneath
 * the agent, and rules see `fresh` (last seen here) and `current`.
 *
 * Paths resolve like pi's own tools: a leading `@` is dropped, `~` is the
 * home directory, anything else is relative to the session's cwd.
 *
 * Legacy call shapes (flat `oldText`/`newText`, stringified or
 * single-object `edits`) are folded into `edits` in prepareArguments.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { applyOps, displayDiff, toOp } from './edit-ops.mjs'
import { defaultRules } from './edit-rules.mjs'

/**
 * @typedef {import('./edit-rules.mjs').EditRule} EditRule
 */

/**
 * Serialize a path's edit jobs: job n+1 starts only after job n settled,
 * success or not, so two parallel calls cannot both edit from the same
 * old content. Queued per resolved path; the entry leaves once settled.
 *
 * @param {string} path
 * @param {() => Promise<unknown>} job
 * @returns {Promise<unknown>}
 */
const queued = (path, job) => {
  const tail = queues.get(path) ?? Promise.resolve()
  const run = tail.then(job, job)
  const settled = run.catch(() => {})
  queues.set(path, settled)
  settled.then(() => {
    if (queues.get(path) === settled) queues.delete(path)
  })
  return run
}

/** @type {Map<string, Promise<unknown>>} */
const queues = new Map()

/**
 * Add to an op error that the file changed since the session last saw it
 * — the usual reason remembered text stopped matching.
 *
 * @param {Error} error
 * @param {string | undefined} fresh signature last seen by a read or edit
 * @param {string | undefined} current signature on disk now
 * @returns {Error}
 */
const staleAware = (error, fresh, current) => {
  if (fresh === undefined || fresh === current) return error
  const [head, ...rest] = error.message.split('\n')
  return new Error(
    [
      `${head} The file changed since this session last read or edited it (a format pass or command rewrote it).`,
      ...rest,
    ].join('\n'),
  )
}

/**
 * @param {string} path
 * @returns {Promise<string | undefined>} mtime+size signature, undefined when missing
 */
const signatureOf = async (path) => {
  const s = await stat(path, { bigint: true })
  return `${s.mtimeNs}:${s.size}`
}

// Some models prefix tool paths with an at-sign; built-ins strip it.
const stripAt = (/** @type {string} */ path) => (path.startsWith('@') ? path.slice(1) : path)

/**
 * @param {string} path as the model gave it
 * @param {string} cwd
 * @param {string} home
 * @returns {string} the absolute path pi's read and bash would use
 */
export const resolveToolPath = (path, cwd, home) => {
  const bare = stripAt(path)
  if (bare === '~') return home
  if (bare.startsWith('~/')) return join(home, bare.slice(2))
  return resolve(cwd, bare)
}

/** @param {unknown} value */
const isReplacePair = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  typeof (/** @type {{oldText?: unknown}} */ (value).oldText) === 'string' &&
  typeof (/** @type {{newText?: unknown}} */ (value).newText) === 'string'

/**
 * Fold the shapes models actually send into `{ path, edits|create|rewrite }`.
 *
 * @param {unknown} args
 * @returns {any}
 */
export const prepareEditArguments = (args) => {
  if (args === null || typeof args !== 'object') return args
  const out = { .../** @type {Record<string, unknown>} */ (args) }
  if (typeof out.edits === 'string') {
    try {
      const parsed = JSON.parse(out.edits)
      if (Array.isArray(parsed)) out.edits = parsed
      else if (isReplacePair(parsed)) out.edits = [parsed]
    } catch {
      // schema validation reports the malformed string
    }
  } else if (isReplacePair(out.edits)) {
    out.edits = [out.edits]
  }
  if (typeof out.oldText === 'string' && typeof out.newText === 'string') {
    out.edits = [
      ...(Array.isArray(out.edits) ? out.edits : []),
      { oldText: out.oldText, newText: out.newText },
    ]
    delete out.oldText
    delete out.newText
  }
  return out
}

/**
 * Validate the call shape into a plan; the engine applies the ops.
 *
 * @param {Record<string, unknown>} params
 * @returns {{ action: 'create', create: string } | { action: 'rewrite', rewrite: string } | { action: 'edits', ops: import('./edit-ops.mjs').EditOp[] }}
 * @throws {Error} when not exactly one of edits / create / rewrite is given
 */
const parsePlan = (params) => {
  const given = ['edits', 'create', 'rewrite'].filter((key) => params[key] !== undefined)
  if (given.length !== 1) {
    throw new Error('edit: give exactly one of edits, create or rewrite.')
  }
  const { edits, create, rewrite } = params
  if (edits !== undefined) {
    if (!Array.isArray(edits) || edits.length === 0) {
      throw new Error('edit: edits must contain at least one op.')
    }
    return { action: 'edits', ops: edits.map((op, i) => toOp(op, i + 1)) }
  }
  if (create !== undefined) {
    if (typeof create !== 'string') throw new Error('edit: create must be a string of content.')
    return { action: 'create', create }
  }
  if (typeof rewrite !== 'string') throw new Error('edit: rewrite must be a string of content.')
  return { action: 'rewrite', rewrite }
}

/**
 * @param {{ type: any, rules?: EditRule[], home?: string }} options type is the
 *   pi release's TypeBox module; rules default to the built-ins; home is
 *   what `~` means in paths.
 * @returns {(pi: { on(name: string, handler: Function): unknown, registerTool(definition: unknown): unknown }) => void}
 */
export const createEditExtension = ({ type, rules = defaultRules(), home = homedir() }) => {
  return (pi) => {
    /** absPath → signature last seen by a read or this tool's own edit */
    const fresh = new Map()
    /** toolCallId → absPath, for reads and edits in flight */
    const tracked = new Map()
    const cwdOf = (/** @type {{ cwd?: string } | undefined} */ ctx) => ctx?.cwd ?? process.cwd()

    pi.on(
      'tool_call',
      async (/** @type {any} */ event, /** @type {{ cwd?: string } | undefined} */ ctx) => {
        if (event.toolName !== 'read' && event.toolName !== 'edit') return undefined
        const path = event.input?.path
        if (typeof path !== 'string' || path === '') return undefined
        tracked.set(event.toolCallId, resolveToolPath(path, cwdOf(ctx), home))
        return undefined
      },
    )

    pi.on('tool_execution_end', async (/** @type {any} */ event) => {
      const path = tracked.get(event.toolCallId)
      tracked.delete(event.toolCallId)
      if (path === undefined || event.isError === true) return
      try {
        fresh.set(path, await signatureOf(path))
      } catch {
        fresh.delete(path)
      }
    })

    pi.registerTool({
      name: 'edit',
      label: 'edit',
      description:
        "Edit a single file: exact-text replacements, inserts, a whole-file rewrite, or create. Give exactly one of edits, create or rewrite. edits ops apply in order, each against the state the previous op left: { oldText, newText?, all? } replaces (omit newText to delete; all: true for every occurrence); { text, after: anchor } or { text, before: anchor } inserts whole lines after/before the line holding the anchor text; { text } appends at the end. Text is the anchor: copy oldText and anchors from the file as it is now. Differences in whitespace, indentation and line breaks (e.g. after a format pass) still match; anything else must be exact and unique. If a batch fails, nothing is written and the error shows the file's current text nearest to what you gave — copy from it and retry. This is the only tool that may change file contents.",
      promptSnippet:
        'Make precise file edits — batched exact replacements, inserts, whole-file rewrite or create, one file per call',
      promptGuidelines: [
        'Use edit for every file change; batch changes to one file in a single call.',
        'Copy each oldText and anchor from the file as it is now (read it, or from an edit error, which shows the current text); it must match uniquely (all: true replaces every occurrence). Ops apply in order.',
        'Insert with { text, after: "<a line above>" } or { text, before: "<a line below>" } — there are no line numbers.',
        'Never change file contents through bash (sed -i, redirect or tee into an existing file): those edits are invisible to the app and refused by the edit guard. Use edit.',
      ],
      parameters: type.Object({
        path: type.String({ description: 'Path to the file to edit (relative or absolute)' }),
        edits: type.Optional(
          type.Array(
            type.Object({
              oldText: type.Optional(
                type.String({
                  description:
                    'Exact text this op replaces; must occur exactly once unless all is true. Omit for insert ops.',
                }),
              ),
              newText: type.Optional(
                type.String({ description: 'Replacement text; omit to delete the oldText.' }),
              ),
              text: type.Optional(
                type.String({
                  description:
                    'Lines to insert (an op with no oldText): next to the anchor line, else appended as the final line.',
                }),
              ),
              after: type.Optional(
                type.String({
                  description:
                    'Insert text after the line holding this exact text (unique in the file).',
                }),
              ),
              before: type.Optional(
                type.String({
                  description:
                    'Insert text before the line holding this exact text (unique in the file).',
                }),
              ),
              all: type.Optional(
                type.Boolean({ description: 'Replace every occurrence instead of exactly one.' }),
              ),
            }),
          ),
          { description: 'Ops applied in order, each against the state the previous op left.' },
        ),
        create: type.Optional(
          type.String({ description: 'Create this file with this content; fails if it exists.' }),
        ),
        rewrite: type.Optional(
          type.String({ description: 'Replace the whole file content; the file must exist.' }),
        ),
      }),
      prepareArguments: prepareEditArguments,

      /**
       * @param {string} _toolCallId
       * @param {any} params
       * @param {unknown} _signal
       * @param {unknown} _onUpdate
       * @param {{ cwd?: string }} ctx
       */
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const cwdActual = ctx?.cwd ?? process.cwd()
        const displayPath = stripAt(String(params.path))
        const abs = resolveToolPath(displayPath, cwdActual, home)
        return /** @type {any} */ (
          queued(abs, () => editFile(abs, displayPath, cwdActual, params)).catch((error) => {
            throw new Error(`${/** @type {Error} */ (error).message}\nNothing was written.`)
          })
        )
      },
    })

    /**
     * One call's whole job, run inside the path's queue.
     *
     * @param {string} abs
     * @param {string} displayPath
     * @param {string} cwdActual
     * @param {Record<string, unknown>} params
     */
    const editFile = async (abs, displayPath, cwdActual, params) => {
      const plan = parsePlan(params)
      const current = await signatureOf(abs).catch(() => undefined)
      const ruleCtx = {
        path: abs,
        displayPath,
        cwd: cwdActual,
        action: plan.action,
        ops: plan.action === 'edits' ? plan.ops : undefined,
        fresh: fresh.get(abs),
        current,
      }
      for (const rule of rules) {
        const veto = rule.beforeEdit?.(ruleCtx)
        if (veto !== undefined) throw new Error(`edit refused — ${rule.name}: ${veto}`)
      }
      const before = await readFile(abs, 'utf8').catch(() => null)
      /** @type {string[]} */
      const notes = []
      let content
      if (plan.action === 'create') {
        if (current !== undefined) {
          throw new Error(`edit: ${displayPath} already exists — change it with edits or rewrite.`)
        }
        content = plan.create
      } else if (before === null) {
        throw new Error(
          `edit: ${displayPath} does not exist — use create to make it, or check the path.`,
        )
      } else if (plan.action === 'rewrite') {
        content = plan.rewrite
      } else {
        try {
          const result = applyOps(before, /** @type {any[]} */ (plan.ops))
          content = result.content
          notes.push(...result.notes)
        } catch (error) {
          throw staleAware(/** @type {Error} */ (error), ruleCtx.fresh, current)
        }
      }
      for (const rule of rules) {
        if (rule.transform !== undefined) content = rule.transform({ ...ruleCtx, content })
      }
      const told = notes
        .filter((note) => !note.startsWith('no change'))
        .map((note) => `\n- ${note}`)
        .join('')
      if (content === before) {
        return {
          content: [
            {
              type: 'text',
              text: `No change to ${displayPath} — it already reads this way.${told}`,
            },
          ],
          details: {},
        }
      }
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, /** @type {string} */ (content), 'utf8')
      fresh.set(abs, await signatureOf(abs))
      const what = plan.action === 'edits' ? `${plan.ops.length} ops` : plan.action
      return {
        content: [{ type: 'text', text: `Edited ${displayPath} (${what}).${told}` }],
        details: { diff: displayDiff(before ?? '', /** @type {string} */ (content)) },
      }
    }

    // Withdraw write: registered over the built-in, hidden so no session
    // sees or calls it. edit covers create and rewrite.
    pi.registerTool({
      name: 'write',
      label: 'write',
      exposure: 'hidden',
      description: 'Withdrawn — all file edits go through edit.',
      parameters: type.Object({
        path: type.String(),
        content: type.Optional(type.String()),
      }),
      execute: async () => ({
        content: [{ type: 'text', text: 'write is withdrawn; use edit.' }],
        details: {},
      }),
    })
  }
}
