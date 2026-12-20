/**
 * PiChat installs only the Termux packages its own features use
 * (`SCRIPTED_PACKAGES`), through one door: the `install` tool, which
 * dry-runs apt, shows the user an Install card and installs only after
 * their tap. Every other install, upgrade or removal is the user's to run
 * in Termux: the install guard refuses them in bash, and the tool refuses
 * packages that are not on the list.
 */
import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { INSTALL_HEADLINES, NEW_PACKAGES, SCRIPTED_PACKAGES } from '../public/installs.js'
import { simpleCommands } from './edit-bash-guard.mjs'

/**
 * @typedef {'install' | 'system' | 'pip' | 'npm'} InstallKind
 *   `install`: Termux packages (pkg, apt, dpkg -i); `system`: an upgrade or
 *   removal of installed packages; `pip` / `npm`: pip or global npm installs
 * @typedef {{ install: string[], upgrade: string[], remove: string[] }} AptPlan
 * @typedef {{ code: number, output: string }} AptResult
 * @typedef {(args: string[]) => Promise<AptResult>} Apt runs apt-get with these arguments
 * @typedef {'install' | 'decline' | 'timeout' | 'stopped'} Decision
 * @typedef {{ content: Array<{ type: 'text', text: string }>, details: undefined, isError?: true }} InstallResult
 */

/** A Debian package name: no option dashes, paths or shell characters. */
const PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]+$/

/** More names than one card can sensibly ask about. */
const MAX_PACKAGES = 8

/** apt flags that only simulate. */
const SIMULATE = new Set(['-s', '--simulate', '--dry-run', '--just-print', '--no-act', '--recon'])

/** apt subcommands that change installed packages without installing new ones. */
const APT_SYSTEM = new Set([
  'autopurge',
  'autoremove',
  'dist-upgrade',
  'full-upgrade',
  'purge',
  'remove',
  'upgrade',
])

/** npm subcommands that change what is installed. */
const NPM_CHANGES = new Set([
  'add',
  'i',
  'install',
  'remove',
  'rm',
  'un',
  'uninstall',
  'up',
  'update',
])

/**
 * What one simple command does to installed packages.
 *
 * @param {string[]} words
 * @returns {InstallKind | undefined}
 */
const commandKind = (words) => {
  const cmd = basename(/** @type {string} */ (words[0]))
  const args = words.slice(1)
  const flags = args.filter((word) => word.startsWith('-'))
  const sub = args.find((word) => !word.startsWith('-')) ?? ''
  if (cmd === 'pkg') {
    if (/^(sh|inf|f|se|list|autoc|cl|upd)/.test(sub)) return undefined
    if (/^(add|i|rei)/.test(sub)) return 'install'
    if (/^(un|rem|rm$|del|up)/.test(sub)) return 'system'
    return undefined
  }
  if (cmd === 'apt' || cmd === 'apt-get' || cmd === 'aptitude') {
    if (flags.some((flag) => SIMULATE.has(flag))) return undefined
    if (sub === 'install' || sub === 'reinstall') return 'install'
    return APT_SYSTEM.has(sub) ? 'system' : undefined
  }
  if (cmd === 'dpkg') {
    if (flags.some((flag) => flag === '-i' || flag === '--install')) return 'install'
    if (flags.some((flag) => ['-r', '-P', '--remove', '--purge'].includes(flag))) return 'system'
    return undefined
  }
  if (/^pip[\d.]*$/.test(cmd)) return sub === 'install' ? 'pip' : undefined
  if (/^python[\d.]*$/.test(cmd)) {
    return /(^| )-m pip( -\S+)* install( |$)/.test(args.join(' ')) ? 'pip' : undefined
  }
  if (cmd === 'npm') {
    const global = flags.includes('-g') || flags.includes('--global')
    return global && NPM_CHANGES.has(sub) ? 'npm' : undefined
  }
  return undefined
}

/**
 * What a bash command would do to the phone's installed packages.
 *
 * @param {string} command
 * @returns {InstallKind | undefined} the first install-like command's kind,
 *   undefined when it installs, upgrades and removes nothing
 */
export const installKind = (command) => {
  for (const words of simpleCommands(command)) {
    const kind = commandKind(words)
    if (kind !== undefined) return kind
  }
  return undefined
}

/**
 * Read `apt-get -s install` output: `Inst x (new)` installs, `Inst x [old] (new)`
 * upgrades, `Remv x` removes.
 *
 * @param {string} output
 * @returns {AptPlan}
 */
export const readPlan = (output) => {
  /** @type {AptPlan} */
  const plan = { install: [], upgrade: [], remove: [] }
  for (const line of output.split('\n')) {
    const inst = /^Inst (\S+) (\[)?/.exec(line)
    if (inst !== null)
      plan[inst[2] === '[' ? 'upgrade' : 'install'].push(/** @type {string} */ (inst[1]))
    const remv = /^Remv (\S+)/.exec(line)
    if (remv !== null) plan.remove.push(/** @type {string} */ (remv[1]))
  }
  return plan
}

/** PiChat's own packages, as named in what the model reads. */
const OWN_PACKAGES = Object.keys(SCRIPTED_PACKAGES).join(', ')

/** Where every other install goes, as the model should tell the user. */
const USERS_TERMUX =
  'Anything else the user installs themselves in Termux: tell them the command if it is needed.'

/** Why each kind of bash install is turned away. */
const GUARD_REASONS = /** @type {const} */ ({
  install: `install-guard: PiChat installs only the packages its own features use (${OWN_PACKAGES}), and only with the install tool, which asks the user first. ${USERS_TERMUX}`,
  system: `install-guard: PiChat never upgrades or removes installed Termux packages. ${USERS_TERMUX}`,
  pip: `install-guard: PiChat does not run pip installs. ${USERS_TERMUX}`,
  npm: `install-guard: PiChat does not run global npm installs. ${USERS_TERMUX}`,
})

/**
 * The install guard as a pi extension: bash commands that install,
 * upgrade or remove packages are refused with where to go instead.
 *
 * @returns {(pi: { on(name: string, handler: Function): unknown }) => void}
 */
export const createInstallGuard = () => (pi) => {
  pi.on('tool_call', async (/** @type {any} */ event) => {
    if (event.toolName !== 'bash') return undefined
    const command = event.input?.command
    if (typeof command !== 'string') return undefined
    const kind = installKind(command)
    return kind === undefined ? undefined : { block: true, reason: GUARD_REASONS[kind] }
  })
}

/**
 * Installs waiting for the user's tap, by tool call id.
 *
 * @param {{ timeoutMs?: number }} [options] how long a card waits for a tap
 */
export const createInstallDecisions = ({ timeoutMs = 10 * 60_000 } = {}) => {
  /** @type {Map<string, (install: boolean) => void>} */
  const waiting = new Map()
  return {
    timeoutMs,
    /**
     * Wait for the user's answer to one install card.
     *
     * @param {string} id the tool call id
     * @param {AbortSignal | undefined} signal Stop
     * @returns {Promise<Decision>}
     */
    wait: (id, signal) =>
      new Promise((resolve) => {
        /** @param {Decision} decision */
        const settle = (decision) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onStop)
          waiting.delete(id)
          resolve(decision)
        }
        const onStop = () => settle('stopped')
        const timer = setTimeout(() => settle('timeout'), timeoutMs)
        if (signal?.aborted) return settle('stopped')
        signal?.addEventListener('abort', onStop, { once: true })
        waiting.set(id, (install) => settle(install ? 'install' : 'decline'))
        return undefined
      }),
    /**
     * @param {string} id the tool call id
     * @param {boolean} install
     * @returns {boolean} false when no install is waiting for that id
     */
    answer: (id, install) => {
      const settle = waiting.get(id)
      if (settle === undefined) return false
      settle(install)
      return true
    },
  }
}

/**
 * @param {string} text
 * @param {boolean} [isError]
 * @returns {InstallResult}
 */
const result = (text, isError = false) => ({
  content: [{ type: 'text', text }],
  details: undefined,
  ...(isError ? { isError: /** @type {const} */ (true) } : {}),
})

/**
 * The line of apt's output that says what went wrong: its errors, else its last line.
 *
 * @param {string} output
 * @returns {string}
 */
const aptComplaint = (output) => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const errors = lines.filter((line) => line.startsWith('E:'))
  return (errors.length > 0 ? errors : lines.slice(-1)).join(' ') || 'apt-get failed'
}

/**
 * @param {string[]} names
 * @returns {string}
 */
const listed = (names) => names.join(', ')

/**
 * Build the `install` ToolDefinition.
 *
 * @param {{
 *   type: { Object: (properties: Record<string, any>) => unknown, String: (opts?: Record<string, any>) => unknown },
 *   apt: Apt,
 *   decisions: ReturnType<typeof createInstallDecisions>,
 * }} deps
 */
export const createInstallTool = ({ type, apt, decisions }) => ({
  name: 'install',
  label: 'Install',
  description: `Install a package one of PiChat's own features needs (${OWN_PACKAGES}) when it is missing. The app shows the user an Install card and installs only after they tap Install; the call returns when it is done or declined. It checks what is already installed and confirms the install itself: no need to check before or verify after. Any other package is refused: the user installs it themselves in Termux.`,
  promptSnippet: `install — install a package PiChat's own features need (${OWN_PACKAGES}) after the user taps Install`,
  promptGuidelines: [
    `PiChat installs only its own packages (${OWN_PACKAGES}), with the install tool, never with pkg or apt in bash; for anything else give the user the command to run in Termux. If the user taps Not now, do not ask again unless they bring it up.`,
  ],
  parameters: type.Object({
    packages: type.String({
      description: `Package names separated by spaces, from PiChat's own: ${OWN_PACKAGES}.`,
    }),
  }),
  /**
   * @param {string} toolCallId
   * @param {Record<string, unknown>} params
   * @param {AbortSignal | undefined} signal
   * @param {((partial: InstallResult) => void) | undefined} onUpdate
   * @returns {Promise<InstallResult>}
   */
  execute: async (toolCallId, params, signal, onUpdate) => {
    const packages = String(params.packages ?? '')
      .split(/[\s,]+/)
      .filter(Boolean)
    if (
      packages.length === 0 ||
      packages.length > MAX_PACKAGES ||
      !packages.every((name) => PACKAGE_NAME.test(name))
    ) {
      return result(
        `${INSTALL_HEADLINES.failed}\n"${String(params.packages ?? '')}" is not a list of up to ${MAX_PACKAGES} Termux package names separated by spaces.`,
        true,
      )
    }
    const others = packages.filter((name) => !(name in SCRIPTED_PACKAGES))
    if (others.length > 0) {
      return result(
        `${INSTALL_HEADLINES.failed}\nPiChat installs only the packages its own features use (${OWN_PACKAGES}); ${listed(others)} ${others.length === 1 ? 'is' : 'are'} not one of them.\n${USERS_TERMUX}`,
        true,
      )
    }
    /** @param {string} text */
    const say = (text) => onUpdate?.(result(text))
    say(INSTALL_HEADLINES.checking)
    await apt(['update', '-q'])
    const dry = await apt(['install', '-s', ...packages])
    if (dry.code !== 0)
      return result(`${INSTALL_HEADLINES.failed}\n${aptComplaint(dry.output)}`, true)
    const plan = readPlan(dry.output)
    if (plan.upgrade.length > 0 || plan.remove.length > 0) {
      const changes = [
        ...(plan.upgrade.length > 0
          ? [`upgrade installed packages (${listed(plan.upgrade)})`]
          : []),
        ...(plan.remove.length > 0 ? [`remove installed packages (${listed(plan.remove)})`] : []),
      ]
      return result(
        `${INSTALL_HEADLINES.failed}\nIt would ${changes.join(' and ')}.\nAsk the user to run \`pkg upgrade\` in Termux first, then try again.`,
        true,
      )
    }
    if (plan.install.length === 0) {
      return result(
        `${INSTALL_HEADLINES.present}\nNothing to do: ${listed(packages)} ${packages.length === 1 ? 'is' : 'are'} already installed.`,
      )
    }
    const adds = `${NEW_PACKAGES}${listed(plan.install)}`
    say(`${INSTALL_HEADLINES.asking}\n${adds}`)
    const decision = await decisions.wait(toolCallId, signal)
    if (decision === 'decline') {
      return result(
        `${INSTALL_HEADLINES.declined}\nDo not ask again in this chat unless the user brings it up.`,
      )
    }
    if (decision !== 'install') {
      const why =
        decision === 'stopped'
          ? 'The user pressed Stop.'
          : `Nobody tapped within ${decisions.timeoutMs / 60_000} minutes.`
      return result(
        `${INSTALL_HEADLINES.unanswered}\n${why} Ask in your reply whether to install ${listed(packages)}.`,
      )
    }
    say(`${INSTALL_HEADLINES.installing}\n${adds}`)
    const installed = await apt(['install', '-y', '-q', ...packages])
    if (installed.code !== 0) {
      return result(`${INSTALL_HEADLINES.failed}\n${aptComplaint(installed.output)}`, true)
    }
    return result(
      [
        INSTALL_HEADLINES.installed,
        adds,
        ...packages.map((name) => SCRIPTED_PACKAGES[name]?.enables ?? ''),
      ].join('\n'),
    )
  },
})

/** Output kept from one apt-get run, from its end. */
const KEPT_OUTPUT = 64 * 1024

/**
 * Run apt-get non-interactively, keeping installed config files as they
 * are, and collect its output. Never rejects: a failure to start is a
 * non-zero result.
 *
 * @type {Apt}
 */
export const runApt = (args) =>
  new Promise((resolve) => {
    const child = spawn(
      'apt-get',
      ['-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold', ...args],
      {
        env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let output = ''
    /** @param {Buffer} chunk */
    const keep = (chunk) => {
      output = (output + chunk.toString('utf8')).slice(-KEPT_OUTPUT)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', (error) => resolve({ code: 1, output: `E: ${error.message}` }))
    child.on('close', (code) => resolve({ code: code ?? 1, output }))
  })
