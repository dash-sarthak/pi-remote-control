import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createHaptics } from '../public/haptics.js'

describe('haptic feedback', () => {
  it("uses the app shell's native haptics when the shell provides them", () => {
    /** @type {string[]} */
    const native = []
    /** @type {number[]} */
    const vibrated = []
    const haptic = createHaptics({
      shell: { haptic: (kind) => native.push(kind) },
      vibrate: (ms) => vibrated.push(ms) > 0,
    })
    haptic('press')
    haptic('confirm')
    assert.deepEqual(native, ['press', 'confirm'])
    assert.deepEqual(vibrated, [])
  })

  it('falls back to a short vibration in a plain browser', () => {
    /** @type {number[]} */
    const vibrated = []
    const haptic = createHaptics({ vibrate: (ms) => vibrated.push(ms) > 0 })
    haptic('press')
    haptic('confirm')
    assert.equal(vibrated.length, 2)
    assert.ok(
      vibrated.every((ms) => ms > 0 && ms <= 20),
      'pulses stay short ticks',
    )
  })

  it('stays silent where neither is available', () => {
    assert.doesNotThrow(() => createHaptics({})('press'))
  })

  it('ticks lightest for a character, then a word, a sentence and a paragraph', () => {
    /** @type {number[]} */
    const vibrated = []
    const haptic = createHaptics({ vibrate: (ms) => vibrated.push(ms) > 0 })
    haptic('char')
    haptic('word')
    haptic('sentence')
    haptic('paragraph')
    const [char = 0, word = 0, sentence = 0, paragraph = 0] = vibrated
    assert.ok(char > 0 && char < word && word < sentence && sentence < paragraph, String(vibrated))
  })
})
