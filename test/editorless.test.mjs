import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { describe, it } from 'node:test'
import { NO_EDITORS_SCRIPT, editorlessOperations } from '../src/editorless.mjs'

/**
 * A shell the way pi runs one: bash -c over piped stdio, so bash reads the
 * user's bashrc first, just as it does for real commands.
 *
 * @type {import('../src/editorless.mjs').ShellOperations}
 */
const piLikeShell = {
  exec: (command, cwd, { onData, env }) =>
    new Promise((resolve) => {
      const child = spawn('bash', ['-c', command], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
      child.stdin.end()
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
      child.on('close', (exitCode) => resolve({ exitCode }))
    }),
}

/**
 * @param {string} command
 * @returns {Promise<{ exitCode: number | null, output: string }>}
 */
const run = async (command) => {
  let output = ''
  const { exitCode } = await editorlessOperations(piLikeShell).exec(command, process.cwd(), {
    onData: (data) => {
      output += data.toString()
    },
  })
  return { exitCode, output }
}

describe('commands you run never open an editor', () => {
  it('refuses an editor typed directly, saying why, without waiting', async () => {
    for (const editor of ['vim', 'vi', 'nvim', 'nano', 'emacs', 'micro']) {
      const ran = await run(`${editor} notes.txt`)
      assert.equal(ran.exitCode, 1, `${editor} must fail`)
      assert.match(ran.output, new RegExp(`${editor} can't open here`))
    }
  })

  it('points every editor setting at false, over whatever the bashrc set', async () => {
    const ran = await run('echo "$EDITOR $VISUAL $GIT_EDITOR $GIT_SEQUENCE_EDITOR"')
    assert.equal(ran.output.trim().split('\n').at(-1), 'false false false false')
  })

  it('leaves every other command alone', async () => {
    const ran = await run('echo fine; exit 3')
    assert.equal(ran.exitCode, 3)
    assert.match(ran.output, /fine\n$/)
  })

  it('runs the guard in the shell before the command, passing the rest through', async () => {
    /** @type {unknown[]} */
    const seen = []
    const signal = new AbortController().signal
    await editorlessOperations({
      exec: async (command, cwd, options) => {
        seen.push([command, cwd, options.signal === signal])
        return { exitCode: 0 }
      },
    }).exec('ls', '/tmp', { onData: () => {}, signal })
    assert.deepEqual(seen, [[`. '${NO_EDITORS_SCRIPT}'\nls`, '/tmp', true]])
  })
})
