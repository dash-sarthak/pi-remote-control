import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bashOnPath, bashToolFor } from '../src/shell-tool.mjs'

/** A PATH over a pretend file system: `files` are the executables that exist. */
/** @param {Set<string>} files @returns {(path: string) => boolean} */
const executableIn = (files) => (path) => files.has(path)

describe('finding bash', () => {
  const PREFIX = '/data/data/com.termux/files/usr'

  it('finds the first bash on PATH without asking which, which Termux may not have', () => {
    const path = `/nowhere:${PREFIX}/bin:/bin`
    const files = new Set([`${PREFIX}/bin/bash`, '/bin/bash'])
    assert.equal(bashOnPath(path, executableIn(files)), `${PREFIX}/bin/bash`)
    assert.equal(bashOnPath('/nowhere:/bin', executableIn(files)), '/bin/bash')
  })

  it('ignores a bash that is not executable, and empty PATH entries', () => {
    const files = new Set([`${PREFIX}/bin/bash`])
    assert.equal(bashOnPath(`::${PREFIX}/bin:`, executableIn(files)), `${PREFIX}/bin/bash`)
    assert.equal(bashOnPath(`${PREFIX}/bin`, executableIn(new Set())), undefined)
  })

  it('gives up when no directory on PATH holds bash, leaving pi’s own lookup to decide', () => {
    assert.equal(bashOnPath('/nowhere:/elsewhere', executableIn(new Set())), undefined)
    assert.equal(bashOnPath('', executableIn(new Set(['/bin/bash']))), undefined)
  })
})

describe('the bash tool pi-serve registers', () => {
  /** A pi SDK that remembers how its bash tool was asked for. */
  const fakePi = () => {
    /** @type {Array<{ cwd: string, options: { shellPath?: string } | undefined }>} */
    const asked = []
    return {
      asked,
      /** @param {string} cwd @param {{ shellPath?: string } | undefined} options */
      createBashToolDefinition(cwd, options) {
        asked.push({ cwd, options })
        return { name: 'bash', label: 'Bash', description: 'pi’s own', ...options }
      },
    }
  }

  it('is pi’s own bash tool, bound to the shell pi-serve resolved', () => {
    const pi = fakePi()
    const tool = bashToolFor(pi, { cwd: '/tmp/demo', shellPath: '/usr/bin/bash' })
    assert.equal(tool?.name, 'bash')
    assert.equal(tool?.shellPath, '/usr/bin/bash')
    assert.deepEqual(pi.asked, [{ cwd: '/tmp/demo', options: { shellPath: '/usr/bin/bash' } }])
  })

  it('stays out of the way when no shell was found, so pi’s own lookup stands', () => {
    const pi = fakePi()
    assert.equal(bashToolFor(pi, { cwd: '/tmp/demo', shellPath: undefined }), undefined)
    assert.deepEqual(pi.asked, [])
  })
})
