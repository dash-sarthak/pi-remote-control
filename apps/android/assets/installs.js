/**
 * What the `install` tool and its card in the transcript share: PiChat's
 * own package list, and the first line of the tool's output, which names
 * the step it is on or how it ended. The server writes these lines; the
 * card reads them back, live and after a reload. Pure.
 *
 * @typedef {'checking' | 'asking' | 'installing' | 'installed' | 'present' | 'declined' | 'unanswered' | 'failed'} InstallPhase
 * @typedef {{
 *   packages: string[],
 *   purpose: string,
 *   phase: InstallPhase,
 *   extra: string[],
 *   added: string[],
 *   detail: string,
 * }} InstallCard
 *   `purpose`: what PiChat's list says the first package is for;
 *   `added`: every package the install brings, in apt's order; `extra`:
 *   those beyond the ones asked for; `detail`: the line under the
 *   headline (why it failed or stopped)
 */

/**
 * Packages PiChat itself relies on: what the card says each is for, and
 * what the model is told once it is installed.
 *
 * @type {Readonly<Record<string, { purpose: string, enables: string }>>}
 */
export const SCRIPTED_PACKAGES = {
  poppler: {
    purpose: 'PiChat uses it to read PDFs: their text, page count and page pictures.',
    enables:
      'PDFs the user attaches to a message in the app (+ → Document) now reach you as text, page by page.',
  },
}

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
  const [headline = '', ...rest] = tool.output.split('\n')
  const added = rest.find((line) => line.startsWith(NEW_PACKAGES))
  const all =
    added === undefined
      ? []
      : added
          .slice(NEW_PACKAGES.length)
          .split(', ')
          .filter((name) => name !== '')
  return {
    packages,
    purpose: SCRIPTED_PACKAGES[packages[0] ?? '']?.purpose ?? '',
    phase: tool.status === 'error' ? 'failed' : (phaseOf(headline) ?? 'checking'),
    extra: all.filter((name) => !packages.includes(name)),
    added: all,
    detail: rest.find((line) => !line.startsWith(NEW_PACKAGES)) ?? '',
  }
}
