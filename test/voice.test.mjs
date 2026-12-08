import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commitWords,
  idleVoice,
  micTap,
  pushLevel,
  tidyTranscript,
  tidyWords,
  voiceError,
  voiceFromStatus,
  windowFromMs,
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
    assert.match(voiceError('denied'), /allow pichat/i)
  })

  it('a busy or blocked device says so — the permission is not at fault', () => {
    const note = voiceError('busy')
    assert.match(note, /busy or blocked/i)
    assert.doesNotMatch(note, /permission/i)
  })

  it('anything unknown stays generic', () => {
    assert.equal(voiceError('anything'), 'the microphone is unavailable')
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
  /** @param {string} word @param {number} endMs */
  const w = (word, endMs) => ({ word, endMs })

  it('commits words past the committed point, minus the still-shifting tail', () => {
    assert.deepEqual(
      commitWords('', 0, [w('the', 600), w('test', 1100), w('passes', 1800), w('now', 2400)]),
      { text: 'the test passes', endMs: 1800 },
    )
  })

  it('drops the overlap the window decoded again', () => {
    assert.deepEqual(
      commitWords('the test', 900, [
        w('test', 400),
        w('passes', 1100),
        w('now', 1700),
        w('too', 2300),
      ]),
      { text: 'the test passes now', endMs: 1700 },
    )
  })

  it('commits nothing when everything new is still in the tail', () => {
    assert.deepEqual(commitWords('the test', 900, [w('one', 1200)]), {
      text: 'the test',
      endMs: 900,
    })
  })

  it('tidies timed words the way it tidies a transcript', () => {
    const heard = [w('uh', 300), w('like', 700), w('like', 1000), w('this', 1500), w('works', 2000)]
    assert.deepEqual(tidyWords(heard), [w('like', 700), w('this', 1500), w('works', 2000)])
  })

  it('places the window just before the commit point, for context', () => {
    assert.equal(windowFromMs(9000, 40000), 7800)
    assert.equal(windowFromMs(900, 40000), 0)
  })

  it('keeps a long recordings window bounded, whatever the commit point', () => {
    assert.equal(windowFromMs(400000, 410000), 395000)
    assert.equal(windowFromMs(400000, 403000), 388000)
  })
})

describe('the composer waveform', () => {
  it('appends the newest level and keeps the window at the bar count', () => {
    let levels = pushLevel([], 0.5, 4)
    levels = pushLevel(levels, 0.2, 4)
    levels = pushLevel(levels, 0.8, 4)
    levels = pushLevel(levels, 0.1, 4)
    assert.deepEqual(levels, [0.5, 0.2, 0.8, 0.1])
    assert.deepEqual(pushLevel(levels, 0.9, 4), [0.2, 0.8, 0.1, 0.9])
  })

  it('clamps levels into 0..1 so a loud spike cannot overshoot the bars', () => {
    assert.deepEqual(pushLevel([], 7, 3), [1])
    assert.deepEqual(pushLevel([], -3, 3), [0])
  })
})
