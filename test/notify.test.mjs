import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { notifyReply } from '../src/notify.mjs'

const originalPath = process.env.PATH
after(() => {
  if (originalPath !== undefined) process.env.PATH = originalPath
})

/**
 * Let the spawned command (or its failure) land.
 *
 * @param {number} ms
 */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A PATH directory holding a termux-notification shim that appends its
 * arguments, one per line, to argv.log.
 *
 * @param {string} label unique per spec
 * @returns {{ bin: string, argvFile: string }}
 */
const shimPath = (label) => {
  const bin = join(tmpdir(), `pichat-notify-${label}`, 'bin')
  rmSync(bin, { recursive: true, force: true })
  mkdirSync(bin, { recursive: true })
  const argvFile = join(bin, 'argv.log')
  writeFileSync(
    join(bin, 'termux-notification'),
    `#!/data/data/com.termux/files/usr/bin/sh\nprintf '%s\\n' "$@" >> '${argvFile}'\n`,
    { mode: 0o755 },
  )
  return { bin, argvFile }
}

/**
 * The arguments of the first shimmed invocation, once they have landed.
 * @param {string} argvFile
 * @returns {Promise<string[]>}
 */
const firstInvocation = async (argvFile) => {
  for (let waited = 0; waited < 2000; waited += 20) {
    try {
      const args = readFileSync(argvFile, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
      if (args.length >= 6) return args
    } catch {
      // the shim has not run yet
    }
    await delay(20)
  }
  throw new Error('the notification command never ran')
}

describe('the reply notification', () => {
  it('posts the chat through termux-notification', async () => {
    const { bin, argvFile } = shimPath('reply')
    process.env.PATH = bin
    notifyReply('Build Triage')
    assert.deepEqual(await firstInvocation(argvFile), [
      '--id',
      'pichat-reply',
      '--title',
      'PiChat',
      '--content',
      'Build Triage',
    ])
  })

  it('names an unnamed chat "Reply ready"', async () => {
    const { bin, argvFile } = shimPath('unnamed')
    process.env.PATH = bin
    notifyReply(null)
    const args = await firstInvocation(argvFile)
    assert.equal(args.at(-1), 'Reply ready')
  })

  it('stays up when the command is missing', async () => {
    const empty = join(tmpdir(), 'pichat-notify-missing-bin')
    rmSync(empty, { recursive: true, force: true })
    mkdirSync(empty, { recursive: true })
    process.env.PATH = empty
    assert.doesNotThrow(() => notifyReply(null))
    await delay(100) // an unswallowed spawn failure would crash the process here
  })
})
