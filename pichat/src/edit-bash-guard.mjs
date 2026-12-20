/**
 * Guard that keeps file contents in the standard edit tool: bash
 * commands that would change a file's contents are refused with a
 * pointer to `edit`, because the app shows edits ("edited N files" and
 * diffs) only for edit-tool calls — a sed edit is invisible to the user.
 *
 * Classification is heuristic over the command string: heredoc bodies
 * and quoted strings are dropped, the command is cut into simple commands
 * (lines, chains, pipes, subshells, backgrounding), wrappers are unwrapped
 * (env, sudo, timeout, xargs, VAR=, find -exec, fd -x), `cd` is followed,
 * and each command and its redirects are checked; `sh -c` strings are
 * judged as commands, and an inline interpreter script (python heredoc,
 * `node -e`, …) is refused when its code both reads and writes a file —
 * the shape of an in-place edit. Known gaps, accepted: script files and
 * `just` recipes that write, `curl -o`/`wget`, and `rm`/`git` state
 * changes. Extend via code here, not config.
 */
import { statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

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

/** Commands that run the command after them; their flags and numbers are skipped. */
const WRAPPERS = new Set([
  'builtin',
  'command',
  'doas',
  'env',
  'exec',
  'ionice',
  'nice',
  'nohup',
  'stdbuf',
  'sudo',
  'time',
  'timeout',
])

/** Shell words that start a command without being one. */
const KEYWORDS = new Set(['!', 'do', 'elif', 'else', 'if', 'then', 'until', 'while'])

/** An interpreter run on code given inline: -c/-e/--eval, or a script on stdin. */
const INLINE_SCRIPT =
  /\b(python3?(?:\.\d+)?|node|bun|deno|ruby|perl)\b(?:\s+--?[\w=.-]+)*?\s+(?:-[ce]\b|--eval\b|-(?=\s|$)|<<)/m

/** Code that reads a file, and code that writes one, in the common interpreters. */
const READS_FILE =
  /\bopen\([^)]*\)\s*\.read\(|\.read_text\(|\bread(?:File|FileSync)\(|\bFile\.read\(/
const WRITES_FILE =
  /\bopen\([^)]*,\s*['"][wa]\+?b?['"]|\.write_text\(|\b(?:write|append)File(?:Sync)?\(|\bFile\.write\(/

/** A shell run on a quoted command string; group 2 is the string. */
const SH_C = /\b(?:ba|da|z)?sh\s+-c\s+(['"])((?:\\.|(?!\1)[^\\])*)\1/g

/** xargs flags that take the next word as their value. */
const XARGS_VALUE_FLAGS = new Set(['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s'])

/** Per in-place-capable command: its short-option cluster that carries -i. */
const IN_PLACE = /** @type {Record<string, RegExp>} */ ({
  sed: /^-[nErsuz]*i/,
  perl: /^-[aclnpsTtuUwWX0-9]*i/,
  ruby: /^-[acdlnpsvwWx]*i/,
})

/**
 * What a bash command would do to file contents.
 *
 * @param {string} command the raw command string
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup what exists
 *   at a path (relative to the session's cwd; `~` is home)
 * @returns {'allow' | { block: true, why: string }}
 */
export const commandAction = (command, lookup) => {
  const script = INLINE_SCRIPT.exec(command)?.[1]
  if (script !== undefined && READS_FILE.test(command) && WRITES_FILE.test(command)) {
    return { block: true, why: `an inline ${script} script reads a file and writes one back` }
  }
  for (const match of command.matchAll(SH_C)) {
    const inner = commandAction(/** @type {string} */ (match[2]), lookup)
    if (inner !== 'allow') return inner
  }
  let dir = '.'
  for (const segment of segmentsOf(command)) {
    /** @param {string} path */
    const scoped = (path) =>
      lookup(path.startsWith('/') || path.startsWith('~') ? path : join(dir, path))
    const { words, why } = takeRedirects(segment, scoped)
    if (why !== undefined) return { block: true, why }
    if (words[0] === 'cd') {
      const to = words[1] ?? '~'
      dir = to.startsWith('/') || to.startsWith('~') ? to : join(dir, to)
      continue
    }
    const action = wordsAction(words, scoped)
    if (action !== undefined) return { block: true, why: action }
  }
  return 'allow'
}

/**
 * Split a command into simple-command segments: heredoc bodies dropped,
 * quoted strings blanked (they never redirect or flag), then cut at
 * newlines, `;`, `&&`, `||`, pipes, background `&`, subshell and group
 * brackets, and backticks.
 *
 * @param {string} command
 * @returns {string[]}
 */
const segmentsOf = (command) =>
  blankQuotes(dropHeredocBodies(command))
    .replace(/>\|/g, '>')
    .split(/\n|&&|\|\||[;|()`{}]|(?<![<>&])&(?![>&])/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')

/**
 * @param {string} command
 * @returns {string} the command without the lines heredocs feed in
 */
const dropHeredocBodies = (command) => {
  /** @type {string[]} */
  const kept = []
  /** @type {string[]} */
  const waiting = []
  for (const line of command.split('\n')) {
    if (waiting.length > 0) {
      if (line.trim() === waiting[0]) waiting.shift()
      continue
    }
    kept.push(line)
    for (const match of line.matchAll(/<<-?\s*(['"]?)([\w.-]+)\1/g)) {
      waiting.push(/** @type {string} */ (match[2]))
    }
  }
  return kept.join('\n')
}

/**
 * @param {string} text
 * @returns {string} text with every quoted string replaced by `""`
 */
const blankQuotes = (text) => {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      out += text.slice(i, i + 2)
      i++
    } else if (ch === "'" || ch === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== ch) end += ch === '"' && text[end] === '\\' ? 2 : 1
      out += ' "" '
      i = end
    } else {
      out += ch
    }
  }
  return out
}

/**
 * Pull output redirects out of a segment. `>`, `>>`, `1>` and `&>` into
 * an existing file write content; other descriptors (`2> err.log`) and
 * duplications (`2>&1`, `>&2`) do not.
 *
 * @param {string} segment
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup
 * @returns {{ words: string[], why?: string }}
 */
const takeRedirects = (segment, lookup) => {
  /** @type {string | undefined} */
  let why
  const rest = segment.replace(/(\d+|&)?(>>|>)(&?)\s*([^\s<>]*)/g, (_all, fd, _op, dup, target) => {
    const content = fd === undefined || fd === '1' || fd === '&'
    if (why === undefined && content && dup === '' && target !== '' && lookup(target) === 'file') {
      why = `a redirect writes into the existing file ${target}`
    }
    return ' '
  })
  return { words: rest.split(/\s+/).filter(Boolean), why }
}

/**
 * The simple commands a bash command runs, each as its words: heredoc
 * bodies, quoted strings and redirects taken out, wrappers (env, sudo,
 * timeout, xargs, VAR=, shell keywords) and find -exec / fd -x unwrapped.
 * `sh -c` strings count as commands of their own.
 *
 * @param {string} command
 * @returns {string[][]} non-empty word lists, in order
 */
export const simpleCommands = (command) => [
  ...segmentsOf(command)
    .map((segment) => unwrap(takeRedirects(segment, () => undefined).words))
    .filter((words) => words.length > 0),
  ...[...command.matchAll(SH_C)].flatMap((match) =>
    simpleCommands(/** @type {string} */ (match[2])),
  ),
]

/**
 * @param {string[]} words one simple command, redirects removed
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup
 * @returns {string | undefined} why it mutates contents
 */
const wordsAction = (words, lookup) => {
  const rest = unwrap(words)
  if (rest.length === 0) return undefined
  return segmentAction(basename(/** @type {string} */ (rest[0])), rest, lookup)
}

/**
 * @param {string[]} words one simple command
 * @returns {string[]} the command the wrappers run, or [] when they run none
 */
const unwrap = (words) => {
  let rest = words
  while (rest.length > 0) {
    const head = basename(/** @type {string} */ (rest[0]))
    if (KEYWORDS.has(head) || /^[A-Za-z_]\w*=/.test(/** @type {string} */ (rest[0]))) {
      rest = rest.slice(1)
    } else if (WRAPPERS.has(head)) {
      let i = 1
      while (i < rest.length && /^(-|\d|[A-Za-z_]\w*=)/.test(/** @type {string} */ (rest[i]))) i++
      rest = rest.slice(i)
    } else if (head === 'xargs') {
      let i = 1
      while (i < rest.length && /** @type {string} */ (rest[i]).startsWith('-')) {
        i += XARGS_VALUE_FLAGS.has(/** @type {string} */ (rest[i])) ? 2 : 1
      }
      rest = rest.slice(i)
    } else {
      break
    }
  }
  if (rest.length === 0) return rest
  const nested = nestedCommand(basename(/** @type {string} */ (rest[0])), rest)
  return nested === undefined ? rest : unwrap(nested)
}

/**
 * @param {string} cmd
 * @param {string[]} words
 * @returns {string[] | undefined} the command find -exec or fd -x runs
 */
const nestedCommand = (cmd, words) => {
  const flags =
    cmd === 'find'
      ? ['-exec', '-execdir', '-ok', '-okdir']
      : cmd === 'fd' || cmd === 'fdfind'
        ? ['-x', '--exec', '-X', '--exec-batch']
        : []
  const at = words.findIndex((word) => flags.includes(word))
  return at === -1 ? undefined : words.slice(at + 1)
}

/**
 * @param {string} cmd the segment's command
 * @param {string[]} tokens
 * @param {(path: string) => 'file' | 'dir' | undefined} lookup
 * @returns {string | undefined} why it mutates contents
 */
const segmentAction = (cmd, tokens, lookup) => {
  const inPlace = IN_PLACE[cmd]
  if (inPlace !== undefined) {
    const hit = tokens
      .slice(1)
      .some(
        (token) => token === '--in-place' || token.startsWith('--in-place=') || inPlace.test(token),
      )
    return hit ? `${cmd} -i rewrites files in place` : undefined
  }
  if (cmd === 'awk' || cmd === 'gawk') {
    const hit = tokens.some(
      (token, i) =>
        /^(-i|--include=?)inplace/.test(token) ||
        ((token === '-i' || token === '--include') && tokens[i + 1]?.startsWith('inplace')),
    )
    return hit ? `${cmd} -i inplace rewrites files in place` : undefined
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
 * What exists at a path, as the guard needs to know it: only regular
 * files count as files — anything under /dev or /proc (where /dev/stderr
 * can resolve to the server's log file), pipes, and files under the temp
 * directories are scratch, never edits worth showing.
 *
 * @param {string} cwd
 * @param {{ home?: string, temp?: string[] }} [options]
 * @returns {(path: string) => 'file' | 'dir' | undefined}
 */
export const pathKind = (cwd, { home = homedir(), temp = [tmpdir()] } = {}) => {
  return (path) => {
    const expanded = path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path
    const abs = resolve(cwd, expanded)
    if (abs.startsWith('/dev/') || abs.startsWith('/proc/')) return undefined
    if (temp.some((dir) => abs === dir || abs.startsWith(`${dir}/`))) return undefined
    try {
      const s = statSync(abs, { throwIfNoEntry: false })
      if (s === undefined) return undefined
      return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : undefined
    } catch {
      return undefined
    }
  }
}

/**
 * The guard as a pi extension: refuse bash calls that would change file
 * contents, with the reason that teaches the edit tool.
 *
 * @param {{ home?: string, temp?: string[] }} [options] see pathKind
 * @returns {(pi: { on(name: string, handler: Function): unknown }) => void}
 */
export const createBashEditGuard = (options = {}) => {
  return (pi) => {
    pi.on('tool_call', async (/** @type {any} */ event, /** @type {any} */ ctx) => {
      if (event.toolName !== 'bash') return undefined
      const command = event.input?.command
      if (typeof command !== 'string') return undefined
      const lookup = pathKind(ctx?.cwd ?? process.cwd(), options)
      const action = commandAction(command, lookup)
      if (action === 'allow') return undefined
      return {
        block: true,
        reason:
          `edit-guard: ${action.why}. Bash edits are invisible in the app — "edited N files" counts only the ` +
          'edit tool. Change the file with edit (path + oldText + newText, or path + content) instead; if this command ' +
          'only resembles an edit, rephrase it so it does not write into an existing file.',
      }
    })
  }
}
