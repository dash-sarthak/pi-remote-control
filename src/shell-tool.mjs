import { accessSync, constants, statSync } from 'node:fs'

/**
 * The shell every command runs on. pi looks for bash with `which`, and a
 * Termux without the `which` package has none: pi then falls back to `sh`,
 * which is dash here — no `time`, `command -v a b c` reports only the first
 * name, and the scripts the model writes assume bash. So pi-serve finds
 * bash itself, on PATH, and binds pi's own `bash` tool to it.
 *
 * @typedef {{ name: string, shellPath?: string, [field: string]: unknown }} BashTool
 */

/**
 * Whether a path is a file pi can run.
 *
 * @param {string} path
 * @returns {boolean}
 */
const executable = (path) => {
  try {
    return statSync(path).isFile() && accessSync(path, constants.X_OK) === undefined
  } catch {
    return false
  }
}

/**
 * The first `bash` on a PATH, without asking `which`.
 *
 * @param {string} path a PATH value, directories separated by colons
 * @param {(path: string) => boolean} [isExecutable] injectable so specs need no files
 * @returns {string | undefined} undefined when no directory on PATH holds a bash
 */
export const bashOnPath = (path, isExecutable = executable) => {
  for (const dir of path.split(':')) {
    if (dir === '') continue
    const candidate = `${dir.replace(/\/+$/, '')}/bash`
    if (isExecutable(candidate)) return candidate
  }
  return undefined
}

/**
 * The `bash` tool definition every session registers in place of pi's own:
 * pi's tool, bound to `shellPath`. Nothing is returned when there is none,
 * so pi's own lookup stands.
 *
 * @param {{ createBashToolDefinition(cwd: string, options?: { shellPath?: string }): BashTool }} pi the pi SDK
 * @param {{ cwd: string, shellPath: string | undefined }} deps `cwd` is the chat's folder
 * @returns {BashTool | undefined}
 */
export const bashToolFor = (pi, { cwd, shellPath }) =>
  shellPath === undefined ? undefined : pi.createBashToolDefinition(cwd, { shellPath })
