import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  idleVoice,
  micTap,
  settledText,
  tidyTranscript,
  voiceError,
  voiceFromStatus,
  withTranscript,
} from '../public/voice.js'

describe('the voice status from the server', () => {
  it('starts unknown, with nothing on the screen', () => {
    const voice = idleVoice()
    assert.equal(voice.status, 'unknown')
    assert.equal(voice.settingUp, false)
    assert.equal(voice.phase, 'idle')
    assert.equal(voice.open, false)
  })

  it('is ready when whisper is, missing otherwise', () => {
    const ready = voiceFromStatus(idleVoice(), {
      cli: true,
      model: true,
      ready: true,
      settingUp: false,
      log: [],
    })
    assert.equal(ready.status, 'ready')
    const missing = voiceFromStatus(idleVoice(), {
      cli: false,
      model: false,
      ready: false,
      settingUp: false,
      log: [],
    })
    assert.equal(missing.status, 'missing')
  })

  it('keeps the setup progress the poll brought', () => {
    const voice = voiceFromStatus(idleVoice(), {
      cli: false,
      model: false,
      ready: false,
      settingUp: true,
      log: ['Downloading whisper.cpp'],
    })
    assert.equal(voice.settingUp, true)
    assert.deepEqual(voice.log, ['Downloading whisper.cpp'])
  })
})

describe('what a mic tap does', () => {
  const ready = { ...idleVoice(), status: /** @type {const} */ ('ready') }

  it('opens the setup sheet until whisper is ready', () => {
    assert.equal(micTap(idleVoice()), 'open-setup')
    assert.equal(micTap({ ...idleVoice(), status: 'missing' }), 'open-setup')
  })

  it('starts recording when ready and idle', () => {
    assert.equal(micTap(ready), 'start')
  })

  it('stops a recording in flight', () => {
    assert.equal(micTap({ ...ready, phase: 'recording' }), 'stop')
  })

  it('does nothing while a transcript is on its way', () => {
    assert.equal(micTap({ ...ready, phase: 'transcribing' }), null)
  })
})

describe('inserting a transcript into the draft', () => {
  it('writes into an empty draft and lands the cursor after it', () => {
    const next = withTranscript('', 0, 0, 'hello world')
    assert.deepEqual(next, { draft: 'hello world ', cursor: 12 })
  })

  it('appends at the end of a draft with a space between', () => {
    const next = withTranscript('fix the bug', 11, 11, 'in the login form')
    assert.equal(next.draft, 'fix the bug in the login form ')
    assert.equal(next.cursor, next.draft.length)
  })

  it('inserts at the cursor, replacing a selection, spaced from both sides', () => {
    const next = withTranscript('please the tests', 7, 10, 'run')
    assert.equal(next.draft, 'please run tests')
  })

  it('adds no double spaces', () => {
    const next = withTranscript('fix the bug ', 12, 12, 'now')
    assert.equal(next.draft, 'fix the bug now ')
  })
})

describe('what a failed mic access says', () => {
  it('a denial points at Android settings, not at nothing', () => {
    assert.match(voiceError({ name: 'NotAllowedError' }), /allow pichat/i)
  })

  it('a missing device says the phone reports no microphone', () => {
    assert.match(voiceError({ name: 'NotFoundError' }), /no microphone/i)
  })

  it('a busy or blocked device says so — the permission is not at fault', () => {
    const note = voiceError({ name: 'NotReadableError' })
    assert.match(note, /busy or blocked/i)
    assert.doesNotMatch(note, /permission/i)
  })

  it('anything unknown stays generic', () => {
    assert.equal(voiceError({ name: 'SomeFutureError' }), 'the microphone is unavailable')
    assert.equal(voiceError(undefined), 'the microphone is unavailable')
  })
})

describe('tidying what whisper heard', () => {
  it('drops the filler words dictation picks up, punctuation and all', () => {
    assert.equal(tidyTranscript('uh okay and um we ship it'), 'and we ship it')
    assert.equal(tidyTranscript('hello — um, world'), 'hello — world')
    assert.equal(tidyTranscript('I had edited it, okay, already'), 'I had edited it, already')
  })

  it('collapses a stuttered word into one', () => {
    assert.equal(tidyTranscript('like like a lot of pausing'), 'like a lot of pausing')
    assert.equal(tidyTranscript('the the The test'), 'the test')
  })

  it('leaves real speech alone', () => {
    assert.equal(tidyTranscript('say hello to my little friend'), 'say hello to my little friend')
    assert.equal(tidyTranscript('hello — world!'), 'hello — world!')
  })

  it('keeps an empty transcript empty', () => {
    assert.equal(tidyTranscript(''), '')
    assert.equal(tidyTranscript('uh'), '')
  })
})

describe('settling the live transcript', () => {
  it('a word the model says twice in a row is settled, shown as the latest pass spelled it', () => {
    assert.equal(settledText('hello', 'hello world', 'hello world this is'), 'hello world')
    assert.equal(settledText('hello', 'Hello world', 'Hello, world again'), 'Hello, world')
  })

  it('a pass that rewords settled text changes nothing on screen', () => {
    assert.equal(settledText('hello world', 'hello world now', 'hello there now'), 'hello world')
  })

  it('a fresh dictation settles its first repeated words', () => {
    assert.equal(settledText('', 'and we', 'and we ship'), 'and we')
  })

  it('an empty pass settles nothing', () => {
    assert.equal(settledText('hello', 'hello world', ''), '')
  })
})
