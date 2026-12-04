/**
 * Rules for the standard edit tool. A rule is a named object with
 * optional hooks: `beforeEdit(ctx)` returns a veto reason (a string) or
 * undefined to allow, and `transform(ctx)` rewrites the final content
 * before it is written and diffed. Rules load once at server start; the
 * user adds project-wide rules by dropping modules into
 * `~/.pichat/edit-rules/*.mjs` (default export = rule).
 *
 * @typedef {{
 *   path: string, displayPath: string, cwd: string,
 *   action: 'create' | 'rewrite' | 'edits', ops?: unknown[],
 *   fresh: string | undefined, current: string | undefined,
 * }} EditContext
 * @typedef {{
 *   name: string,
 *   beforeEdit?: (ctx: EditContext) => string | undefined,
 *   transform?: (ctx: EditContext & { content: string }) => string,
 * }} EditRule
 */
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The read-before-edit discipline as a rule: an edit must anchor on the
 * file's current state — read this session, unchanged since. `create`
 * and `rewrite` write whole files and are not anchored.
 *
 * @returns {EditRule}
 */
export const anchoredEdits = () => ({
  name: 'anchored edits',
  /**
   * @param {EditContext} ctx
   */
  beforeEdit: (ctx) => {
    if (ctx.action !== 'edits') return undefined
    if (ctx.current === undefined) {
      return `${ctx.displayPath} does not exist. Read what is there or create the file, then edit.`
    }
    if (ctx.fresh === undefined) {
      return `${ctx.displayPath} has not been read in this session. Read it first, then edit.`
    }
    if (ctx.fresh !== ctx.current) {
      return `${ctx.displayPath} changed since you last read it (a tool or command rewrote it). Re-read it, then edit.`
    }
    return undefined
  },
})

/**
 * Files that hold credentials are never edited by an agent. Extend via a
 * rule module in `~/.pichat/edit-rules/`, not here.
 *
 * @returns {EditRule}
 */
export const protectedFiles = () => {
  const patterns = [
    /(^|\/)\.env($|\.)/,
    /(^|\/)[^/]*\.keystore$/,
    /(^|\/)\.pi\/agent\/auth\.json$/,
    /(^|\/)\.ssh\//,
    /\.pem$/,
  ]
  return {
    name: 'protected files',
    /**
     * @param {EditContext} ctx
     */
    beforeEdit: (ctx) => {
      const hit = patterns.find((pattern) => pattern.test(ctx.path))
      return hit === undefined
        ? undefined
        : `${ctx.displayPath} is protected (credentials) and is never edited by an agent. If it truly must change, ask the user.`
    },
  }
}

/**
 * Load rule modules from directories, sorted per directory. A module
 * that fails to import or exports no named default rule is skipped with
 * a logged warning — one broken rule must not stop sessions from
 * starting.
 *
 * @param {string[]} dirs
 * @returns {Promise<EditRule[]>}
 */
export const loadRuleFiles = async (dirs) => {
  /** @type {EditRule[]} */
  const rules = []
  for (const dir of dirs) {
    let names = []
    try {
      names = (await readdir(dir)).filter((name) => name.endsWith('.mjs')).sort()
    } catch {
      continue
    }
    for (const name of names) {
      try {
        const exported = (await import(pathToFileURL(join(dir, name)).href)).default
        const rule = typeof exported === 'function' ? exported() : exported
        if (rule !== null && typeof rule === 'object' && typeof rule.name === 'string') {
          rules.push(/** @type {EditRule} */ (rule))
        } else {
          console.error(`edit rules: ${join(dir, name)} exports no rule; skipped`)
        }
      } catch (error) {
        console.error(`edit rules: ${join(dir, name)} failed to load; skipped`, error)
      }
    }
  }
  return rules
}

/** The default rules every chat gets. */
export const defaultRules = () => [anchoredEdits(), protectedFiles()]

/** Where the user drops rule modules; loaded once at server start. */
export const userRulesDir = (home = homedir()) => join(home, '.pichat/edit-rules')
