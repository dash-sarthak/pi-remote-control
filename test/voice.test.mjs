import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commitWords,
  finalCommit,
  idleVoice,
  micTap,
  charGapMs,
  easeLevel,
  waveHeights,
  heardPastCommit,
  heardSoFar,
  idlePassDelayMs,
  loudness,
  passDue,
  pendingWords,
  sharedLead,
  speechTimedOut,
  tidyTranscript,
  tidyWords,
  trailingFloor,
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

describe('tidying what the transcriber heard', () => {
  /** @param {string} word @param {number} endMs */
  const w = (word, endMs) => ({ word, endMs })

  it('drops the filler words dictation picks up, punctuation and all', () => {
    assert.deepEqual(
      tidyWords([
        w('uh', 300),
        w('okay,', 600),
        w('and', 900),
        w('um', 1200),
        w('we', 1500),
        w('ship', 1800),
        w('it!', 2100),
      ]),
      [w('and', 900), w('we', 1500), w('ship', 1800), w('it!', 2100)],
    )
    assert.deepEqual(tidyWords([w('hello', 300), w('—', 400), w('um,', 600), w('world', 1000)]), [
      w('hello', 300),
      w('—', 400),
      w('world', 1000),
    ])
    assert.deepEqual(
      tidyWords([
        w('I', 300),
        w('had', 400),
        w('edited', 700),
        w('it,', 1000),
        w('okay,', 1200),
        w('already', 1600),
      ]),
      [w('I', 300), w('had', 400), w('edited', 700), w('it,', 1000), w('already', 1600)],
    )
  })

  it('collapses a stuttered word into one', () => {
    assert.deepEqual(
      tidyWords([
        w('like', 300),
        w('like', 500),
        w('a', 800),
        w('lot', 1100),
        w('of', 1400),
        w('pausing', 1800),
      ]),
      [w('like', 300), w('a', 800), w('lot', 1100), w('of', 1400), w('pausing', 1800)],
    )
    assert.deepEqual(tidyWords([w('the', 300), w('the', 400), w('The', 700), w('test', 1100)]), [
      w('the', 300),
      w('test', 1100),
    ])
  })

  it('leaves real speech alone', () => {
    const speech = [
      w('say', 300),
      w('hello', 600),
      w('to', 900),
      w('my', 1200),
      w('little', 1500),
      w('friend', 1900),
    ]
    assert.deepEqual(tidyWords(speech), speech)
    assert.deepEqual(tidyWords([w('hello', 300), w('—', 400), w('world!', 800)]), [
      w('hello', 300),
      w('—', 400),
      w('world!', 800),
    ])
  })

  it('keeps an empty transcript empty', () => {
    assert.deepEqual(tidyWords([]), [])
    assert.deepEqual(tidyWords([w('uh', 300)]), [])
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
      commitWords(
        'the test',
        900,
        [w('test', 400), w('passes', 1100), w('now', 1700), w('too', 2300)],
        [w('test', 400)],
      ),
      { text: 'the test passes now', endMs: 1700 },
    )
  })

  it('a paused last word settles when the previous pass heard it at the same time', () => {
    assert.deepEqual(
      commitWords(
        'hello',
        500,
        [w('hello', 600), w('world', 1200)],
        [w('hello', 600), w('world', 1200)],
      ),
      { text: 'hello world', endMs: 1200 },
    )
  })

  it('a word the previous pass heard elsewhere stays back', () => {
    assert.deepEqual(
      commitWords('hello', 500, [w('hello', 600), w('world?', 1200)], [w('hello', 1200)]),
      { text: 'hello', endMs: 500 },
    )
  })

  it('the final pass keeps every word past the commit point — nothing is held', () => {
    assert.deepEqual(finalCommit('the test', 900, [w('test', 400), w('passes', 1100)]), {
      text: 'the test passes',
      endMs: 1100,
    })
  })

  it('the final pass adds nothing new when the window is all overlap', () => {
    assert.deepEqual(finalCommit('the test', 900, [w('test', 400)]), {
      text: 'the test',
      endMs: 900,
    })
  })

  it('never appends a word the committed text already ends with', () => {
    assert.deepEqual(
      commitWords('the is', 900, [w('is', 1150), w('fine', 1600), w('now', 2100)], [w('is', 1150)]),
      { text: 'the is fine', endMs: 1600 },
    )
  })

  it('drops a repeated run of committed words whose times drifted past the band', () => {
    assert.deepEqual(
      commitWords('a steady flow', 3000, [
        w('steady', 3200),
        w('flow', 3500),
        w('of', 4000),
        w('more', 4500),
      ]),
      { text: 'a steady flow of', endMs: 4000 },
    )
  })

  it('the final pass never repeats the committed tail it decoded again', () => {
    assert.deepEqual(
      finalCommit('a steady flow of animation', 5000, [
        w('flow', 5150),
        w('of', 5300),
        w('animation', 5800),
      ]),
      { text: 'a steady flow of animation', endMs: 5000 },
    )
  })

  it('the final pass keeps the new words after a repeated tail', () => {
    assert.deepEqual(finalCommit('flow of', 5000, [w('of', 5200), w('animation', 5800)]), {
      text: 'flow of animation',
      endMs: 5800,
    })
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
    assert.equal(windowFromMs(9000, 40000), 8300)
    assert.equal(windowFromMs(900, 40000), 200)
  })

  it('keeps a long recordings window bounded, whatever the commit point', () => {
    assert.equal(windowFromMs(400000, 410000), 395000)
    assert.equal(windowFromMs(400000, 403000), 388000)
  })
})

describe('the composer waveform', () => {
  it('lies flat as a row of dots in silence', () => {
    assert.ok(waveHeights(0, 12, 1000).every((height) => height === 3))
  })

  it('stands taller in the middle than at the edges when there is sound', () => {
    const heights = waveHeights(1, 12, 1000)
    const middle = heights.slice(4, 8).reduce((sum, h) => sum + h, 0) / 4
    const edges = [...heights.slice(0, 2), ...heights.slice(10)].reduce((sum, h) => sum + h, 0) / 4
    assert.ok(middle > edges)
  })

  it('never draws a bar past the waveform height', () => {
    assert.ok(waveHeights(1, 48, 777).every((height) => height <= 24))
  })

  it('shimmers in place as time passes, bars staying where they are', () => {
    assert.equal(waveHeights(0.6, 12, 1000).length, 12)
    assert.notDeepEqual(waveHeights(0.6, 12, 1000), waveHeights(0.6, 12, 1180))
    assert.deepEqual(waveHeights(0.6, 12, 1000), waveHeights(0.6, 12, 1000))
  })

  it('rises with a sound at once and settles back slowly', () => {
    assert.ok(easeLevel(0, 1) >= 0.7)
    assert.ok(easeLevel(1, 0) >= 0.7)
  })

  it('clamps levels into 0..1 so a loud spike cannot overshoot the bars', () => {
    assert.equal(easeLevel(1, 7), 1)
    assert.equal(easeLevel(0, -3), 0)
  })
})

describe('how loud the mic sounds to the waveform', () => {
  it('stays flat in silence and under room noise', () => {
    assert.equal(loudness(0), 0)
    assert.equal(loudness(0.002), 0)
  })

  it('lifts the bars well off the floor for ordinary speech', () => {
    assert.ok(loudness(0.03) >= 0.45)
  })

  it('tops out on loud speech without overshooting', () => {
    assert.equal(loudness(0.3), 1)
    assert.equal(loudness(1), 1)
  })
})

describe('the pace the dictated characters appear at', () => {
  it('types a few waiting characters slowly enough to see each land', () => {
    assert.equal(charGapMs(8), 28)
  })

  it('catches up on a long backlog, never faster than a frame-ish beat', () => {
    assert.ok(charGapMs(60) < 28)
    assert.equal(charGapMs(500), 8)
  })
})

describe('the words dictation shows while it listens', () => {
  /** @param {string} word @param {number} endMs */
  const w = (word, endMs) => ({ word, endMs })

  it('shows the still-shifting last word at once, after the committed ones', () => {
    assert.deepEqual(heardSoFar('the test', 900, [w('test', 400), w('passes', 1100)]), [
      'the',
      'test',
      'passes',
    ])
  })

  it('shows nothing before the first word is heard', () => {
    assert.deepEqual(heardSoFar('', 0, []), [])
  })

  it('counts the words a revision leaves standing, so only the rest are redrawn', () => {
    assert.equal(sharedLead(['the', 'anim'], ['the', 'animation', 'flows']), 1)
    assert.equal(sharedLead(['the', 'test'], ['the', 'test', 'passes']), 2)
    assert.equal(sharedLead([], ['the']), 0)
  })
})

describe('the words still waiting to settle', () => {
  it('shows the settled words not yet typed, then the unsettled tail', () => {
    assert.deepEqual(pendingWords(['a', 'b', 'c'], 1, ['d']), ['b', 'c', 'd'])
  })

  it('is empty once everything heard is typed and settled', () => {
    assert.deepEqual(pendingWords(['a', 'b'], 2, []), [])
  })
})

describe('the stretched rhythm of quiet passes', () => {
  it('keeps the half second rhythm while speech is landing', () => {
    assert.equal(idlePassDelayMs(0), 500)
  })

  it('stretches after passes that heard nothing', () => {
    assert.equal(idlePassDelayMs(1), 800)
    assert.equal(idlePassDelayMs(2), 1280)
  })

  it('never waits longer than two seconds, so a whisper below the gate is heard within one stretch', () => {
    assert.equal(idlePassDelayMs(3), 2000)
    assert.equal(idlePassDelayMs(9), 2000)
  })
})

describe("the room's own quiet floor", () => {
  it('is nothing before the room has been sampled', () => {
    assert.equal(trailingFloor([]), 0)
  })

  it('is the quiet tenth of the trailing mic samples', () => {
    const samples = [0.08, 0.004, 0.15, 0.004, 0.12, 0.005, 0.3, 0.004, 0.2, 0.1]
    assert.equal(trailingFloor(samples), 0.004)
  })
})

describe('whether a pass is worth decoding', () => {
  it('decodes when the last pass heard words', () => {
    assert.equal(passDue(true, [], 0), true)
  })

  it('decodes when the mic jumped above the room floor since the last one', () => {
    assert.equal(passDue(false, [0.13], 0.004), true)
  })

  it('waits when the samples ride the room floor', () => {
    assert.equal(passDue(false, [0.004, 0.006, 0.005], 0.004), false)
  })

  it('stays at full rhythm before it knows the room', () => {
    assert.equal(passDue(false, [0.13], 0), true)
    assert.equal(passDue(false, [], 0), true)
  })
})

describe('the recording left without words', () => {
  it('stops itself after five seconds without a new word', () => {
    assert.equal(speechTimedOut(1000, 5999), false)
    assert.equal(speechTimedOut(1000, 6000), true)
  })

  it('counts from the last word, not from the start', () => {
    assert.equal(speechTimedOut(5000, 9999), false)
    assert.equal(speechTimedOut(5000, 10000), true)
  })
})

describe('words in a script the dictation is not speaking', () => {
  /** @param {string} word @param {number} endMs */
  const w = (word, endMs) => ({ word, endMs })

  it('drops the words the model answered in another alphabet', () => {
    assert.deepEqual(
      tidyWords([w("C's", 300), w('Си', 500), w('Лейк', 700), w('the', 1000), w('rest', 1400)]),
      [w("C's", 300), w('the', 1000), w('rest', 1400)],
    )
  })

  it('keeps a transcript written entirely in another alphabet', () => {
    const russian = [w('привет', 300), w('мир', 700)]
    assert.deepEqual(tidyWords(russian), russian)
  })

  it('keeps words without letters, whatever the script around them', () => {
    assert.deepEqual(tidyWords([w('Hi!', 300), w('5', 500), w('there', 900)]), [
      w('Hi!', 300),
      w('5', 500),
      w('there', 900),
    ])
  })

  it('tidies the plain transcript the same way', () => {
    assert.equal(tidyTranscript("C's Си Лейк the rest"), "C's the rest")
    assert.equal(tidyTranscript('привет мир'), 'привет мир')
  })
})

describe('the words a pass heard past the commit point', () => {
  /** @param {string} word @param {number} endMs */
  const w = (word, endMs) => ({ word, endMs })

  it('keeps the recording alive while an unsettled word is still sounding', () => {
    assert.equal(heardPastCommit(900, [w('slow', 1400)]), true)
    assert.equal(heardPastCommit(0, [w('whisper', 300)]), true)
  })

  it('lets the silence clock run once every word has committed', () => {
    assert.equal(heardPastCommit(1500, [w('slow', 1400)]), false)
    assert.equal(heardPastCommit(900, []), false)
  })

  it('ignores the overlap re-heard just around the commit point', () => {
    assert.equal(heardPastCommit(1000, [w('the', 1080), w('word', 1120)]), false)
    assert.equal(heardPastCommit(1000, [w('the', 1080), w('word', 1121)]), true)
  })
})
