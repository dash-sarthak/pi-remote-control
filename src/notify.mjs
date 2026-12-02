import { spawn } from 'node:child_process'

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
