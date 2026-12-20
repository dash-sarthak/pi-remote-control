import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { openLocalStore } from '../assets/local-store.js'

/** A fresh IndexedDB, as a newly installed app has. */
const freshDevice = () => new IDBFactory()

describe('Given the phone’s IndexedDB', () => {
  it('when values are put, then they read back as put, and a missing key reads as undefined', async () => {
    const store = await openLocalStore(freshDevice())
    await store.put('chat:a', {
      version: 1,
      value: { id: 'a', messages: [{ role: 'user', text: 'hi' }] },
    })
    assert.deepEqual(await store.get('chat:a'), {
      version: 1,
      value: { id: 'a', messages: [{ role: 'user', text: 'hi' }] },
    })
    assert.equal(await store.get('chat:missing'), undefined)
  })

  it('when the app starts again, then what it put is still there', async () => {
    const device = freshDevice()
    const first = await openLocalStore(device)
    await first.put('meta:recents', { version: 1, value: [] })
    first.close()
    const again = await openLocalStore(device)
    assert.deepEqual(await again.get('meta:recents'), { version: 1, value: [] })
  })

  it('when keys are listed by prefix, then only the keys with that prefix come back', async () => {
    const store = await openLocalStore(freshDevice())
    await store.put('chat:a', 1)
    await store.put('chat:b', 2)
    await store.put('text:a', 3)
    assert.deepEqual((await store.keys('chat:')).sort(), ['chat:a', 'chat:b'])
  })

  it('when a key is deleted, then it reads as undefined, and deleting it again is no error', async () => {
    const store = await openLocalStore(freshDevice())
    await store.put('chat:a', 1)
    await store.delete('chat:a')
    await store.delete('chat:a')
    assert.equal(await store.get('chat:a'), undefined)
  })

  it('when it is cleared, then nothing is left', async () => {
    const store = await openLocalStore(freshDevice())
    await store.put('chat:a', 1)
    await store.put('meta:recents', 2)
    await store.clear()
    assert.deepEqual(await store.keys(''), [])
  })
})
