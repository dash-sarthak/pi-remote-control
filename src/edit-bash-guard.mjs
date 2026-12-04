/**
 * Guard that keeps file contents in the standard edit tool: bash
 * commands that would change a file's contents are refused with a
 * pointer to `edit`, because the app shows edits ("edited N files" and
 * diffs) only for edit-tool calls — a sed edit is invisible to the user.
 *
 * Classification is heuristic over the command string: quotes are
 * stripped first, then per pipe/chain segment the command and its
 * operands are checked. Known gaps, accepted: `just` recipes and other
 * opaque programs can still rewrite files (the anchored-edits rule sends
 * the next edit back to re-read), `curl -o`/`wget` may overwrite, and
 * `rm`/`git` state changes are not content edits. Extend via code here,
 * not config.
 */
import { statSync } from 'node:fs'
import { basename, resolve } from 'node:path'

/** Interactive editors would hang the tool call or mutate invisibly. */
const EDITORS = new Set([
  'ed',
  'emacs',
  'ex',
  'joe',
  'mcedit',
  'micro',
  'nano',
  'pico',
  'vi',
  'view',
  'vim',
])

/**
 * What a bash command would do to file contents.
 *
 * @param {string} command the raw command string
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup what exists
 *   at a path (relative to the session's cwd)
 * @returns {'allow' | { block: true, why: string }}
 */
export const commandAction = (command, lookup) => {
  // Quoted strings never redirect or flag; strip them whole.
  const clean = command.replace(/'(?:[^'\\]|\\.)*'/g, ' "" ').replace(/"(?:[^"\\]|\\.)*"/g, ' "" ')
  for (const segment of clean.split(/(?:\|\||&&|[;|])/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) continue
    const cmd = basename(/** @type {string} */ (tokens[0]))
    const action =
      segmentAction(cmd, /** @type {string[]} */ (tokens), lookup) ??
      redirectAction(/** @type {string[]} */ (tokens), lookup)
    if (action !== undefined) return { block: true, why: action }
  }
  return 'allow'
}

/**
 * @param {string} cmd the segment's command
 * @param {string[]} tokens
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup
 * @returns {string | undefined} why it mutates contents
 */
const segmentAction = (cmd, tokens, lookup) => {
  if (cmd === 'sed' || cmd === 'perl' || cmd === 'ruby') {
    const inPlace = tokens
      .slice(1)
      .some((token) => token === '--in-place' || /^-[\w]*i[\w]*$/.test(token))
    if (inPlace) return `${cmd} -i rewrites files in place`
    return undefined
  }
  if (cmd === 'patch' || cmd === 'apply_patch') return `${cmd} rewrites files in place`
  if (cmd === 'git' && tokens[1] === 'apply') return 'git apply rewrites files in place'
  if (EDITORS.has(cmd)) return `${cmd} is an interactive editor`
  const operands = () =>
    tokens
      .slice(1)
      .filter((token) => !token.startsWith('-'))
      .map((token) => token.replace(/^--?[\w-]+=?/, ''))
  if (cmd === 'tee') {
    const target = operands().find((path) => path !== '' && lookup(path) === 'file')
    if (target !== undefined) return `tee writes into the existing file ${target}`
    return undefined
  }
  if (cmd === 'dd') {
    const of = tokens.map((token) => /^of=(.+)$/.exec(token)?.[1]).find(Boolean)
    if (of !== undefined && lookup(/** @type {string} */ (of)) === 'file') {
      return `dd of= overwrites the existing file ${of}`
    }
    return undefined
  }
  if (cmd === 'cp' || cmd === 'mv' || cmd === 'truncate') {
    const targets = cmd === 'truncate' ? operands() : [/** @type {string} */ (tokens.at(-1))]
    const target = targets.find((path) => path !== undefined && lookup(path) === 'file')
    if (target !== undefined) return `${cmd} overwrites the existing file ${target}`
    return undefined
  }
  return undefined
}

/**
 * Redirects anywhere in the segment: `>` and `>>` into an existing file
 * overwrite or append content. File-descriptor redirects (`2>`, `>&`,
 * `&>`) and `<>` are not content writes.
 *
 * @param {string[]} tokens
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup
 * @returns {string | undefined}
 */
const redirectAction = (tokens, lookup) => {
  for (let i = 0; i < tokens.length; i++) {
    const match = /^(?:(\d+)|&)?(>>|>|>&)(.*)$/.exec(/** @type {string} */ (tokens[i]))
    if (match === null || match[1] !== undefined || match[2] === '>&') continue
    let target = /** @type {string} */ (match[3])
    if (target === '' && i + 1 < tokens.length) target = /** @type {string} */ (tokens[++i])
    if (target !== '' && lookup(target) === 'file') {
      return `a redirect writes into the existing file ${target}`
    }
  }
  return undefined
}

/**
 * The guard as a pi extension: refuse bash calls that would change file
 * contents, with the reason that teaches the edit tool.
 *
 * @returns {(pi: { on(name: string, handler: Function): unknown }) => void}
 */
export const createBashEditGuard = () => {
  return (pi) => {
    pi.on('tool_call', async (/** @type {any} */ event, /** @type {any} */ ctx) => {
      if (event.toolName !== 'bash') return undefined
      const command = event.input?.command
      if (typeof command !== 'string') return undefined
      const cwd = ctx?.cwd ?? process.cwd()
      const lookup = (/** @type {string} */ path) => {
        try {
          const s = statSync(resolve(cwd, path), { throwIfNoEntry: false })
          return s === undefined ? undefined : s.isDirectory() ? 'dir' : 'file'
        } catch {
          return undefined
        }
      }
      const action = commandAction(command, lookup)
      if (action === 'allow') return undefined
      return {
        block: true,
        reason:
          `edit-guard: ${action.why}. Bash edits are invisible in the app — "edited N files" counts only the ` +
          'edit tool. Change the file with edit (path + edits / create / rewrite) instead; if this command ' +
          'only resembles an edit, rephrase it so it does not write into an existing file.',
      }
    })
  }
}
