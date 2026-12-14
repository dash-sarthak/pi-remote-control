import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NEW_CODE_SENT, PAIR_DIGITS, digitsOf, pairNote, sendsNewCode } from '../public/pairing.js'

describe('the pairing screen', () => {
  it('takes six digits', () => {
    assert.equal(PAIR_DIGITS, 6)
  })

  it('keeps only the digits typed or pasted, at most six', () => {
    assert.equal(digitsOf('482 913'), '482913')
    assert.equal(digitsOf('48-29-13-77'), '482913')
    assert.equal(digitsOf('ab4'), '4')
    assert.equal(digitsOf(''), '')
  })

  it('asks for the code from the notifications until something goes wrong', () => {
    assert.deepEqual(pairNote(null), {
      text: 'Type the 6-digit code pi-serve just sent to your notifications.',
      error: false,
    })
  })

  it('says a wrong or expired code is being replaced by a new one', () => {
    assert.deepEqual(pairNote('wrong'), {
      text: 'That code didn’t match. A new one is on its way.',
      error: true,
    })
    assert.deepEqual(pairNote('expired'), {
      text: 'That code expired. A new one is on its way.',
      error: true,
    })
  })

  it('says how to unlock pairing after five wrong codes', () => {
    const note = pairNote('locked')
    assert.equal(note.error, true)
    assert.match(note.text, /just restart/)
  })

  it('says when pi-serve cannot be reached', () => {
    assert.deepEqual(pairNote('offline'), {
      text: 'Can’t reach pi-serve. Is it running?',
      error: true,
    })
  })

  it('confirms a new code was sent when the person asks for one', () => {
    assert.equal(NEW_CODE_SENT, 'A new code is on its way. Check your notifications.')
  })

  it('asks for a new code only after a wrong or expired one', () => {
    assert.equal(sendsNewCode('wrong'), true)
    assert.equal(sendsNewCode('expired'), true)
    assert.equal(sendsNewCode('locked'), false)
    assert.equal(sendsNewCode('wait'), false)
    assert.equal(sendsNewCode('offline'), false)
  })
})
