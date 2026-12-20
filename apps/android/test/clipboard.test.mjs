import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createClipboard } from '../assets/clipboard.js'

describe('copying to the clipboard', () => {
  it("uses the app shell's clipboard, which needs no tap first", async () => {
    /** @type {string[]} */
    const copied = []
    const copy = createClipboard({
      shell: { copy: (text) => copied.push(text) },
      writeText: () => Promise.reject(new Error('needs a tap')),
    })
    await copy('picked')
    assert.deepEqual(copied, ['picked'])
  })

  it("falls back to the browser's clipboard outside the app", async () => {
    /** @type {string[]} */
    const written = []
    const copy = createClipboard({ writeText: async (text) => void written.push(text) })
    await copy('picked')
    assert.deepEqual(written, ['picked'])
  })

  it('fails when there is no clipboard at all', async () => {
    await assert.rejects(createClipboard({})('picked'))
  })
})
