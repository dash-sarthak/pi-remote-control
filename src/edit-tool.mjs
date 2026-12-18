/**
 * The one standard edit tool. Registered as `edit` it replaces pi's
 * built-in; `write` is re-registered hidden so edit is the only file
 * tool any session sees. Every call flows through the same queue, the
 * same freshness tracking and the same rules — including anything a
 * future sub-agent calls.
 *
 * Surface — four flat strings, one change per call, because that is the
 * shape models get right: GLM writes each argument as a plain key/value
 * pair, and nested JSON (an array of edit objects) is where its calls
 * broke and where batches failed three times as often (logs, 2026-12):
 * - `path` + `oldText` + `newText`: replace the one place oldText matches
 *   ('' newText deletes).
 * - `path` + `content`: write the whole file — create it (with its
 *   folders) or replace it.
 *
 * Text is the anchor (see edit-ops.mjs): an edit applies wherever its
 * text uniquely matches the file as it is now, whether or not the
 * session read it, and survives a format pass in between. Nothing is
 * refused for being stale. Reads and this tool's own edits record the
 * file's signature (mtime + size) so a not-found error can say the file
 * changed underneath the agent, and rules see `fresh` and `current`.
 *
 * Paths resolve like pi's own tools: a leading `@` is dropped, `~` is the
 * home directory, anything else is relative to the session's cwd.
 *
 * Shapes models bring from other edit tools are folded in quietly by
 * prepareEditArguments; a batch sent anyway applies in order, all or
 * nothing.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { displayDiff, replaceText } from './edit-ops.mjs'
import { defaultRules } from './edit-rules.mjs'

/**
 * @typedef {import('./edit-rules.mjs').EditRule} EditRule
 * @typedef {{ oldText: string, newText: string }} Change
 * @typedef {{ action: 'write', content: string, fromNewText?: boolean } | { action: 'edits', changes: Change[] }} Plan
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
 * Add to an edit error that the file changed since the session last saw it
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

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {Record<string, unknown>} change
 * @returns {Record<string, unknown>} the change with other tools' names
 *   for oldText/newText renamed
 */
const renamed = (change) => {
  const out = { ...change }
  for (const [from, to] of /** @type {const} */ ([
    ['old_string', 'oldText'],
    ['new_string', 'newText'],
    ['old_str', 'oldText'],
    ['new_str', 'newText'],
  ])) {
    if (out[to] === undefined && out[from] !== undefined) out[to] = out[from]
    delete out[from]
  }
  return out
}

/**
 * Fold the shapes models bring from other edit tools into the flat call:
 * `file_path`, `old_string`/`new_string`, `create`/`rewrite`, and an
 * `edits` array (or one object, or either as a JSON string). One change
 * becomes flat oldText/newText; several stay in `edits` for an
 * all-or-nothing batch.
 *
 * @param {unknown} args
 * @returns {any}
 */
export const prepareEditArguments = (args) => {
  if (!isRecord(args)) return args
  const out = renamed(args)
  if (out.path === undefined && out.file_path !== undefined) out.path = out.file_path
  delete out.file_path
  for (const key of ['create', 'rewrite']) {
    if (out.content === undefined && out[key] !== undefined) out.content = out[key]
    delete out[key]
  }
  let edits = out.edits
  if (typeof edits === 'string') {
    try {
      edits = JSON.parse(edits)
    } catch {
      return out
    }
  }
  if (isRecord(edits)) edits = [edits]
  if (Array.isArray(edits)) {
    const changes = edits.map((change) => (isRecord(change) ? renamed(change) : change))
    delete out.edits
    if (changes.length === 1 && out.oldText === undefined && isRecord(changes[0])) {
      out.oldText = changes[0].oldText
      out.newText = changes[0].newText
    } else {
      out.edits = changes
    }
  }
  return out
}

/**
 * Both call shapes, filled in for one path — what a model that sent a
 * broken call should send instead.
 *
 * @param {string} path as the model gave it
 */
const exampleCalls = (path) =>
  `For example: {"path": ${JSON.stringify(path)}, "oldText": "<a few exact lines from the file>", "newText": "<the same lines as they should read>"}, or {"path": ${JSON.stringify(path)}, "content": "<the whole file>"}.`

/**
 * An error in the call's shape, as opposed to its text: what a model
 * that keeps sending broken calls is told about more firmly.
 *
 * @param {string} message
 */
const shapeError = (message) => Object.assign(new Error(message), { shape: true })

/**
 * The call as a plan: a whole-file write, or replacements in order.
 * newText alone becomes a write that only a missing file accepts.
 *
 * @param {Record<string, unknown>} params
 * @param {string} path as the model gave it, for examples
 * @returns {Plan}
 * @throws {Error} naming the right shape when the call has the wrong one
 */
const parsePlan = (params, path) => {
  const batched = Array.isArray(params.edits)
  const writing = params.content !== undefined
  if (!batched && !writing && params.oldText === undefined && typeof params.newText === 'string') {
    return { action: 'write', content: params.newText, fromNewText: true }
  }
  const replacing = params.oldText !== undefined || params.newText !== undefined
  const given = [replacing, batched, writing].filter(Boolean).length
  if (given === 0) {
    throw shapeError(
      `edit: this call carries only path — give oldText + newText to replace text, or content to write the whole file. ${exampleCalls(path)}`,
    )
  }
  if (given > 1) {
    throw shapeError(
      `edit: give either oldText + newText (replace that text) or content (write the whole file), not both. ${exampleCalls(path)}`,
    )
  }
  if (writing) {
    if (typeof params.content !== 'string') throw new Error('edit: content must be a string.')
    return { action: 'write', content: params.content }
  }
  const raw = batched ? /** @type {unknown[]} */ (params.edits) : [params]
  const changes = raw.map((change, i) => {
    const which = raw.length > 1 ? `change ${i + 1}: ` : ''
    const { oldText, newText } = isRecord(change) ? change : {}
    if (typeof oldText !== 'string') throw new Error(`edit: ${which}oldText must be a string.`)
    if (typeof newText !== 'string') {
      throw new Error(`edit: ${which}give newText too — the replacement ('' deletes oldText).`)
    }
    return { oldText, newText }
  })
  return { action: 'edits', changes }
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
    /** Broken-shape edit calls in a row; any other outcome ends the run. */
    let shapeStreak = 0
    /** Whether the previous and the current assistant response only edited files; tipped once per prompt. */
    const responses = { previousEditOnly: false, currentEditOnly: false, tipped: false }

    pi.on('message_end', async (/** @type {any} */ event) => {
      const message = event.message
      if (message?.role === 'user') {
        responses.previousEditOnly = false
        responses.currentEditOnly = false
        responses.tipped = false
      }
      if (message?.role !== 'assistant') return
      const calls = (message.content ?? []).filter((/** @type {any} */ c) => c.type === 'toolCall')
      responses.previousEditOnly = responses.currentEditOnly
      responses.currentEditOnly =
        calls.length > 0 && calls.every((/** @type {any} */ c) => c.name === 'edit')
    })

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

    /**
     * One call's whole job, run inside the path's queue.
     *
     * @param {string} abs
     * @param {string} displayPath
     * @param {string} cwd
     * @param {Record<string, unknown>} params
     */
    const editFile = async (abs, displayPath, cwd, params) => {
      const plan = parsePlan(params, displayPath)
      if (
        plan.action === 'write' &&
        plan.fromNewText === true &&
        (await signatureOf(abs).catch(() => undefined)) !== undefined
      ) {
        throw shapeError(
          `edit: ${displayPath} exists, and this call has newText but no oldText — give the oldText it replaces, or content to replace the whole file. ${exampleCalls(displayPath)}`,
        )
      }
      const current = await signatureOf(abs).catch(() => undefined)
      const before = await readFile(abs, 'utf8').catch(() => null)
      const action = plan.action === 'write' ? (before === null ? 'create' : 'rewrite') : 'edits'
      const ruleCtx = {
        path: abs,
        displayPath,
        cwd,
        action: /** @type {'create' | 'rewrite' | 'edits'} */ (action),
        ops: plan.action === 'edits' ? plan.changes : undefined,
        fresh: fresh.get(abs),
        current,
      }
      for (const rule of rules) {
        const veto = rule.beforeEdit?.(ruleCtx)
        if (veto !== undefined) throw new Error(`edit refused — ${rule.name}: ${veto}`)
      }
      /** @type {string[]} */
      const notes = []
      let content
      if (plan.action === 'write') {
        content = plan.content
      } else if (before === null) {
        throw new Error(
          `edit: ${displayPath} does not exist — to make it, call edit with path and content.`,
        )
      } else {
        content = before
        for (const [i, change] of plan.changes.entries()) {
          const which = plan.changes.length > 1 ? `change ${i + 1}: ` : ''
          try {
            const result = replaceText(content, change.oldText, change.newText)
            content = result.content
            notes.push(...result.notes.filter((n) => n !== 'no change').map((n) => which + n))
          } catch (error) {
            const message = /** @type {Error} */ (error).message.replace(
              /^edit: /,
              `edit: ${which}`,
            )
            throw staleAware(new Error(message), ruleCtx.fresh, current)
          }
        }
      }
      for (const rule of rules) {
        if (rule.transform !== undefined) content = rule.transform({ ...ruleCtx, content })
      }
      if (responses.previousEditOnly && responses.currentEditOnly && !responses.tipped) {
        responses.tipped = true
        notes.push(
          'tip: your last two responses only edited files — when several changes are ready, send them as several edit calls in one response (each response re-sends the whole chat)',
        )
      }
      const told = notes.map((note) => `\n- ${note}`).join('')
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
      await writeFile(abs, content, 'utf8')
      fresh.set(abs, await signatureOf(abs))
      const verb = action === 'create' ? 'Created' : action === 'rewrite' ? 'Rewrote' : 'Edited'
      return {
        content: [{ type: 'text', text: `${verb} ${displayPath}.${told}` }],
        details: { diff: displayDiff(before ?? '', content) },
      }
    }

    pi.registerTool({
      name: 'edit',
      label: 'edit',
      description:
        "Change a file. Replace text: path, oldText (exact text now in the file, matching one place), newText (its replacement; '' deletes). Write a whole file (new or existing): path, content. One change per call; for several changes, make several edit calls in the same response. Whitespace and line breaks in oldText may differ from the file; nothing else may. If oldText is not found, the error shows the file's current text — copy oldText from it and call again. This is the only way to change a file.",
      promptSnippet: 'Change a file: replace oldText with newText, or write its whole content',
      promptGuidelines: [
        'Change files only with edit: path + oldText + newText to replace text, path + content to write a whole file.',
        'Copy oldText from the file as it is now, with enough lines to match one place. To insert, put a nearby line in oldText and that line plus the new lines in newText.',
        'One change per edit call. For several changes, make several edit calls in the same response — they run together, and each succeeds or fails on its own.',
        'Write long whole-file content one per response: a response cut off at its output limit loses every call in it.',
        'Never change files through bash (sed -i, > or >> into a file, python/node scripts that rewrite a file): those changes are invisible in the app and refused.',
      ],
      parameters: type.Object({
        path: type.String({ description: 'File to change (relative, absolute, or ~/...)' }),
        oldText: type.Optional(
          type.String({
            description: 'Exact text now in the file to replace; must match one place',
          }),
        ),
        newText: type.Optional(
          type.String({ description: "Replacement for oldText ('' deletes it)" }),
        ),
        content: type.Optional(
          type.String({
            description: 'The whole file content: creates the file, or replaces all of it',
          }),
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
        const cwd = cwdOf(ctx)
        const displayPath = stripAt(String(params.path))
        const abs = resolveToolPath(displayPath, cwd, home)
        return /** @type {any} */ (
          queued(abs, () => editFile(abs, displayPath, cwd, params)).then(
            (result) => {
              shapeStreak = 0
              return result
            },
            (error) => {
              const shape = /** @type {{ shape?: boolean }} */ (error).shape === true
              shapeStreak = shape ? shapeStreak + 1 : 0
              const firmly =
                shapeStreak >= 2
                  ? `edit: ${shapeStreak} edit calls in a row arrived with only path or a broken shape — the text arguments did not reach the tool. Do not resend the same call: write oldText and newText (or content) out in full, keeping oldText to a few lines.\n`
                  : ''
              throw new Error(
                `${firmly}${/** @type {Error} */ (error).message}\nNothing was written.`,
              )
            },
          )
        )
      },
    })

    // Withdraw write: registered over the built-in, hidden so no session
    // sees or calls it. edit's content covers create and rewrite.
    pi.registerTool({
      name: 'write',
      label: 'write',
      exposure: 'hidden',
      description: 'Withdrawn — all file changes go through edit.',
      parameters: type.Object({
        path: type.String(),
        content: type.Optional(type.String()),
      }),
      execute: async () => {
        throw new Error('write is withdrawn; use edit with path and content.')
      },
    })
  }
}
