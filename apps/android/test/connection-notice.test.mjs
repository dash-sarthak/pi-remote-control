import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createConnectionNotice,
  NOTICE_DELAY_MS,
  RECONNECTING,
  VERSION_MISMATCH,
} from '../assets/connection-notice.js'

/** A notice wired to a hand-run clock, recording what it shows. */
const harness = () => {
  /** @type {Array<string | null>} */
  const shown = []
  /** @type {Array<{ at: number, run: () => void, cancelled: boolean }>} */
  const timers = []
  let now = 0
  const update = createConnectionNotice({
    show: (text) => shown.push(text),
    hide: () => shown.push(null),
    setTimer: (run, ms) => {
      const timer = { at: now + ms, run, cancelled: false }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => {
      timer.cancelled = true
    },
  })
  const advance = (/** @type {number} */ ms) => {
    now += ms
    for (const timer of timers) {
      if (!timer.cancelled && timer.at <= now) {
        timer.cancelled = true
        timer.run()
      }
    }
  }
  return { update, advance, shown }
}

describe('Given the connection to the laptop', () => {
  it('when it opens at once, then no notice is ever shown', () => {
    const { update, advance, shown } = harness()
    update({ status: 'connecting', attempt: 1 })
    advance(100)
    update({ status: 'open' })
    advance(NOTICE_DELAY_MS * 2)
    assert.deepEqual(shown, [null])
  })

  it('when it stays down past the grace delay, then it says it is reconnecting, and clears once open', () => {
    const { update, advance, shown } = harness()
    update({ status: 'open' })
    update({ status: 'waiting', attempt: 1, retryInMs: 500 })
    advance(NOTICE_DELAY_MS - 1)
    assert.deepEqual(shown, [null])
    update({ status: 'connecting', attempt: 2 })
    advance(1)
    assert.deepEqual(shown, [null, RECONNECTING])
    update({ status: 'open' })
    assert.deepEqual(shown, [null, RECONNECTING, null])
  })

  it('when the bridge speaks another protocol version, then it says so at once', () => {
    const { update, shown } = harness()
    update({ status: 'incompatible', bridgeVersion: 2 })
    assert.deepEqual(shown, [VERSION_MISMATCH])
  })

  it('when it is closed on purpose, then no notice is shown', () => {
    const { update, advance, shown } = harness()
    update({ status: 'closed' })
    advance(NOTICE_DELAY_MS * 2)
    assert.deepEqual(shown, [null])
  })
})
