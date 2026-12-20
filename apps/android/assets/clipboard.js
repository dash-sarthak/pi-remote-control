/**
 * Copying text. Prefers the app shell's bridge to Android's clipboard: the
 * browser's clipboard refuses writes that do not follow a tap, and a long
 * press copies its pick while the finger is still down. Falls back to the
 * browser's clipboard outside the app.
 *
 * @param {{
 *   shell?: { copy?: (text: string) => void },
 *   writeText?: (text: string) => Promise<void>,
 * }} host in the page: `{ shell: window.PiChatShell, writeText: (text) => navigator.clipboard.writeText(text) }`
 * @returns {(text: string) => Promise<void>} rejects when no clipboard takes the text
 */
export const createClipboard = (host) => async (text) => {
  if (typeof host.shell?.copy === 'function') return host.shell.copy(text)
  if (host.writeText === undefined) throw new Error('no clipboard')
  return host.writeText(text)
}
