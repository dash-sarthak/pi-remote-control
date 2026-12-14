import { spawn } from 'node:child_process'

/** Where Termux keeps its commands; notification actions run without PATH. */
const TERMUX_BIN = '/data/data/com.termux/files/usr/bin'

/**
 * Post the "reply ready" notification through the Termux:API app.
 * Fire-and-forget: a missing command or companion app must never take
 * the server down, so spawn failures are swallowed.
 *
 * @param {string | null} name the chat's name, when known
 */
export const notifyReply = (name) => {
  const child = spawn(
    'termux-notification',
    ['--id', 'pichat-reply', '--title', 'PiChat', '--content', name ?? 'Reply ready'],
    { stdio: 'ignore' },
  )
  child.on('error', () => {})
}

/**
 * Post a pairing notice — a code to type into PiChat, or that pairing
 * locked — through the Termux:API app, replacing the previous one. High
 * priority, so it shows as a heads-up over the app waiting for it.
 * Fire-and-forget like {@link notifyReply}.
 *
 * @param {string} text
 * @param {string} [copy] digits a Copy button puts on the clipboard; the
 *   action runs under `dash -c` without the user's PATH, hence full paths
 */
export const notifyPairing = (text, copy) => {
  const button =
    copy === undefined || !/^\d+$/.test(copy)
      ? []
      : [
          '--button1',
          'Copy',
          '--button1-action',
          `${TERMUX_BIN}/termux-clipboard-set ${copy}; ${TERMUX_BIN}/termux-toast 'Code copied'`,
        ]
  const child = spawn(
    'termux-notification',
    [
      '--id',
      'pichat-pair',
      '--title',
      'PiChat pairing',
      '--content',
      text,
      '--priority',
      'high',
      ...button,
    ],
    { stdio: 'ignore' },
  )
  child.on('error', () => {})
}
