/**
 * What the `install` tool and its card in the transcript share: PiChat's
 * own package list, and the first line of the tool's output, which names
 * the step it is on or how it ended. The server writes these lines; the
 * card reads them back, live and after a reload. Pure.
 *
 * @typedef {'checking' | 'asking' | 'installing' | 'installed' | 'present' | 'declined' | 'unanswered' | 'failed'} InstallPhase
 * @typedef {{
 *   packages: string[],
 *   scripted: boolean,
 *   purpose: string,
 *   phase: InstallPhase,
 *   extra: string[],
 *   detail: string,
 * }} InstallCard
 *   `scripted`: every package is on PiChat's own list; `purpose`: what the
 *   list says it is for, else the model's reason; `extra`: packages the
 *   install brings beyond those asked for; `detail`: the line under the
 *   headline (why it failed or stopped)
 */

/** Packages PiChat itself relies on, and what each is for. */
export const SCRIPTED_PACKAGES = /** @type {Readonly<Record<string, string>>} */ ({
  poppler: 'PiChat uses it to read PDFs: their text, page count and page pictures.',
})

/** The first line of the install tool's output, per step or outcome. */
export const INSTALL_HEADLINES = /** @type {const} */ ({
  checking: 'Checking what this would install…',
  asking: 'Waiting for the user to tap Install or Not now.',
  installing: 'Installing…',
  installed: 'Installed.',
  present: 'Already installed.',
  declined: 'Not installed: the user tapped Not now.',
  unanswered: 'Not installed: no answer from the user.',
  failed: 'Not installed.',
})

/** The line of the output listing what the install adds. */
export const NEW_PACKAGES = 'New packages: '

/**
 * @param {string} line
 * @returns {InstallPhase | undefined}
 */
const phaseOf = (line) =>
  /** @type {InstallPhase | undefined} */ (
    Object.entries(INSTALL_HEADLINES).find(([, headline]) => headline === line)?.[0]
  )

/**
 * The card an `install` tool call shows in the transcript.
 *
 * @param {import('./conversation.js').ToolBlock} tool
 * @returns {InstallCard}
 */
export const installCard = (tool) => {
  const packages = String(tool.args.packages ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
  const scripted = packages.length > 0 && packages.every((name) => name in SCRIPTED_PACKAGES)
  const [headline = '', ...rest] = tool.output.split('\n')
  const added = rest.find((line) => line.startsWith(NEW_PACKAGES))
  const extra =
    added === undefined
      ? []
      : added
          .slice(NEW_PACKAGES.length)
          .split(', ')
          .filter((name) => name !== '' && !packages.includes(name))
  return {
    packages,
    scripted,
    purpose: scripted
      ? /** @type {string} */ (SCRIPTED_PACKAGES[/** @type {string} */ (packages[0])])
      : String(tool.args.reason ?? ''),
    phase: tool.status === 'error' ? 'failed' : (phaseOf(headline) ?? 'checking'),
    extra,
    detail: rest.find((line) => !line.startsWith(NEW_PACKAGES)) ?? '',
  }
}
