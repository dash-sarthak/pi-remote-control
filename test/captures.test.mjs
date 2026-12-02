import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { createCaptureBroker } from '../src/captures.mjs'

/**
 * A stand-in for the app's open stream: records what the broker writes and
 * can be closed like a dropped connection.
 */
const fakeApp = () => {
  const emitter = new EventEmitter()
  /** @type {string[]} */
  const written = []
  const res = {
    status: 0,
    /** @param {number} status */
    writeHead(status) {
      res.status = status
      return res
    },
    /** @param {string} chunk */
    write(chunk) {
      written.push(chunk)
      return true
    },
    /**
     * @param {string} event
     * @param {() => void} listener
     */
    on(event, listener) {
      emitter.on(event, listener)
      return res
    },
    close: () => emitter.emit('close'),
    /** @returns {Array<{ id: string, fixture: string | null }>} the capture requests sent */
    requests: () =>
      written
        .filter((chunk) => chunk.startsWith('event: capture'))
        .map((chunk) => JSON.parse(chunk.split('data: ')[1] ?? '{}')),
  }
  return res
}

const PNG = Buffer.from('png bytes')

describe('the capture broker', () => {
  it('refuses at once when the app is not open', async () => {
    const broker = createCaptureBroker()
    await assert.rejects(broker.request({ fixture: null }), /not open/)
  })

  it('asks the open app for a capture and resolves with the png it posts back', async () => {
    const broker = createCaptureBroker()
    const app = fakeApp()
    broker.connect(/** @type {any} */ (app))
    assert.equal(app.status, 200)
    const captured = broker.request({ fixture: 'models' })
    const [request] = app.requests()
    assert.equal(request?.fixture, 'models')
    assert.equal(broker.deliver(request?.id ?? '', PNG), true)
    assert.deepEqual(await captured, PNG)
  })

  it('asks only the newest connection, since an older one may be a frozen page', async () => {
    const broker = createCaptureBroker()
    const old = fakeApp()
    const current = fakeApp()
    broker.connect(/** @type {any} */ (old))
    broker.connect(/** @type {any} */ (current))
    const captured = broker.request({ fixture: null })
    assert.deepEqual(old.requests(), [])
    broker.deliver(current.requests()[0]?.id ?? '', PNG)
    await captured
  })

  it('forgets an app whose connection closed', async () => {
    const broker = createCaptureBroker()
    const app = fakeApp()
    broker.connect(/** @type {any} */ (app))
    app.close()
    await assert.rejects(broker.request({ fixture: null }), /not open/)
  })

  it("fails with the app's own error", async () => {
    const broker = createCaptureBroker()
    const app = fakeApp()
    broker.connect(/** @type {any} */ (app))
    const captured = broker.request({ fixture: null })
    assert.equal(broker.fail(app.requests()[0]?.id ?? '', 'copy failed'), true)
    await assert.rejects(captured, /copy failed/)
  })

  it('gives up when the app never answers', async () => {
    const broker = createCaptureBroker({ timeoutMs: 10 })
    broker.connect(/** @type {any} */ (fakeApp()))
    await assert.rejects(broker.request({ fixture: null }), /did not answer/)
  })

  it('gives up when the tool call is aborted, and ignores a late answer', async () => {
    const broker = createCaptureBroker()
    const app = fakeApp()
    broker.connect(/** @type {any} */ (app))
    const controller = new AbortController()
    const captured = broker.request({ fixture: null }, controller.signal)
    controller.abort()
    await assert.rejects(captured, /aborted/)
    assert.equal(broker.deliver(app.requests()[0]?.id ?? '', PNG), false)
  })

  it('ignores answers to requests it never made', () => {
    const broker = createCaptureBroker()
    assert.equal(broker.deliver('nope', PNG), false)
    assert.equal(broker.fail('nope', 'x'), false)
  })
})
