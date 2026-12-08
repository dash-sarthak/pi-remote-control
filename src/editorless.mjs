import { fileURLToPath } from 'node:url'

/**
 * @typedef {{
 *   exec(
 *     command: string,
 *     cwd: string,
 *     options: { onData: (data: Buffer) => void, signal?: AbortSignal, timeout?: number, env?: NodeJS.ProcessEnv },
 *   ): Promise<{ exitCode: number | null }>,
 * }} ShellOperations pi's `BashOperations`: how a command reaches a shell
 */

/** The shell script that turns editors off (`src/no-editors.sh`). */
export const NO_EDITORS_SCRIPT = fileURLToPath(new URL('./no-editors.sh', import.meta.url))

/**
 * Pi's shell, with `NO_EDITORS_SCRIPT` sourced in the same shell right
 * before each command — after any bashrc the shell read, so a bashrc's
 * EDITOR cannot undo it. Pi records the command as typed: the guard is
 * added only on its way to the shell.
 *
 * @param {ShellOperations} local
 * @returns {ShellOperations}
 */
export const editorlessOperations = (local) => ({
  exec: (command, cwd, options) =>
    local.exec(`. '${NO_EDITORS_SCRIPT.replaceAll("'", "'\\''")}'\n${command}`, cwd, options),
})
