import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { bridgeOf } from '../assets/bridge.js'

/**
 * A stand-in for `window.PiChatShell`: hands out `tokens` in turn from
 * `claim`, and records every other call with its arguments.
 *
 * @param {Array<string | null>} tokens
 */
const fakeShell = (tokens) => {
  /** @type {Array<[string, unknown[]]>} */
  const calls = []
  let claims = 0
  const shell = {
    claim: () => {
      claims += 1
      return tokens.shift() ?? null
    },
    /** @param {unknown[]} args */
    haptic: (...args) => void calls.push(['haptic', args]),
    /** @param {unknown[]} args */
    micStart: (...args) => {
      calls.push(['micStart', args])
      return null
    },
    /** @param {unknown[]} args */
    touch: (...args) => void calls.push(['touch', args]),
  }
  return { shell, calls, claims: () => claims }
}

describe('the shell bridge', () => {
  it('passes the claimed token ahead of every call’s own arguments', () => {
    const { shell, calls } = fakeShell(['t1'])
    const bridge = bridgeOf(shell)
    bridge?.haptic?.('select')
    bridge?.touch?.('down', 3, 4)
    assert.deepEqual(calls, [
      ['haptic', ['t1', 'select']],
      ['touch', ['t1', 'down', 3, 4]],
    ])
  })

  it('claims once, as the page boots, and keeps the token', () => {
    const { shell, claims } = fakeShell(['t1', 't2'])
    const bridge = bridgeOf(shell)
    assert.equal(claims(), 1)
    bridge?.haptic?.('select')
    bridge?.haptic?.('select')
    assert.equal(claims(), 1)
  })

  it('claims again when the boot claim came back empty, until one is granted', () => {
    const { shell, calls } = fakeShell([null, 't2'])
    const bridge = bridgeOf(shell)
    bridge?.haptic?.('select')
    bridge?.haptic?.('confirm')
    assert.deepEqual(calls, [
      ['haptic', ['t2', 'select']],
      ['haptic', ['t2', 'confirm']],
    ])
  })

  it('hands back what the shell answers', () => {
    const { shell } = fakeShell(['t1'])
    assert.equal(bridgeOf(shell)?.micStart?.(), null)
  })

  it('offers only the methods the shell has', () => {
    const bridge = bridgeOf(fakeShell(['t1']).shell)
    assert.equal(typeof bridge?.haptic, 'function')
    assert.equal(bridge?.copy, undefined)
    assert.equal(bridge?.benchDone, undefined)
  })

  it('says whether it holds the token, claiming it if it can, so frames open only after the app has it', () => {
    const late = bridgeOf(fakeShell([null, null, 't3']).shell)
    assert.equal(late?.held(), false)
    assert.equal(late?.held(), true)
    const lost = bridgeOf(fakeShell([null]).shell)
    assert.equal(lost?.held(), false)
  })

  it('is absent in a browser tab and in an app that predates the capability', () => {
    assert.equal(bridgeOf(undefined), undefined)
    assert.equal(bridgeOf({ haptic: () => {} }), undefined)
  })
})
