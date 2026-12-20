import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  barHeight,
  peakLevel,
  voiceHaptic,
  decodeProgress,
  guessChunks,
  tapeBars,
  idleVoice,
  micTap,
  loudness,
  speechTimedOut,
  soundsLikeSpeech,
  splitSentences,
  spokenQuotes,
  tidyTranscript,
  voiceError,
  voiceFromStatus,
  withTranscript,
} from '../assets/voice.js'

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

describe('what a dictation feels like', () => {
  it('clicks firmly when the mic opens and again when it closes, tapped or timed out', () => {
    assert.equal(voiceHaptic('start'), 'sentence')
    assert.equal(voiceHaptic('stop'), 'sentence')
  })

  it('confirms when words land in the draft, and stays still when none came', () => {
    assert.equal(voiceHaptic('landed'), 'confirm')
    assert.equal(voiceHaptic('nothing'), null)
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

describe('the recording tape', () => {
  it('draws silence as a round dot, as tall as a bar is wide, and full voice 24px tall', () => {
    assert.equal(barHeight(0), 3)
    assert.equal(barHeight(1), 24)
    assert.equal(barHeight(7), 24)
    assert.equal(barHeight(-1), 3)
  })

  it('keeps the loudest moment heard since the last bar, so no sound slips between bars', () => {
    assert.equal(peakLevel([0.1, 0.7, 0.2]), 0.7)
    assert.equal(peakLevel([]), 0)
  })

  it('spreads a short recording across every bar', () => {
    assert.deepEqual(tapeBars([0.2, 0.8], 4), [0.2, 0.2, 0.8, 0.8])
  })

  it('keeps the loudest moment of each stretch of a long recording', () => {
    assert.deepEqual(tapeBars([0.1, 0.9, 0.3, 0.2, 0, 0.6], 3), [0.9, 0.3, 0.6])
  })

  it('lies silent when nothing was heard', () => {
    assert.deepEqual(tapeBars([], 3), [0, 0, 0])
  })
})

describe('how far the transcript has come', () => {
  const minute = { recordedMs: 60_000, chunks: 2 }

  it('starts empty', () => {
    assert.equal(decodeProgress({ ...minute, answered: 0, sinceAnswerMs: 0 }), 0)
  })

  it('keeps moving while a chunk decodes, however long it takes', () => {
    const at = (/** @type {number} */ ms) =>
      decodeProgress({ ...minute, answered: 0, sinceAnswerMs: ms })
    assert.ok(at(1000) > at(0))
    assert.ok(at(60_000) > at(30_000))
    assert.ok(at(600_000) > at(300_000))
  })

  it('never claims a chunk before its answer came', () => {
    assert.ok(decodeProgress({ ...minute, answered: 0, sinceAnswerMs: 3_600_000 }) < 0.5)
    assert.ok(decodeProgress({ ...minute, answered: 1, sinceAnswerMs: 3_600_000 }) < 1)
  })

  it('stands at a chunk boundary the moment its answer lands', () => {
    assert.equal(decodeProgress({ ...minute, answered: 1, sinceAnswerMs: 0 }), 0.5)
  })

  it('fills a longer recording more slowly', () => {
    const short = decodeProgress({
      recordedMs: 10_000,
      chunks: 1,
      answered: 0,
      sinceAnswerMs: 2000,
    })
    const long = decodeProgress({ recordedMs: 28_000, chunks: 1, answered: 0, sinceAnswerMs: 2000 })
    assert.ok(long < short)
  })

  it('is whole once every chunk answered', () => {
    assert.equal(decodeProgress({ ...minute, answered: 2, sinceAnswerMs: 0 }), 1)
  })

  it('guesses the chunk count from the length until the first answer says', () => {
    assert.equal(guessChunks(0), 1)
    assert.equal(guessChunks(29_000), 1)
    assert.equal(guessChunks(75_000), 3)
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

describe('spoken quotes', () => {
  it('wraps what is between quote and end quote, markers gone', () => {
    assert.deepEqual(spokenQuotes('he said quote nobody buys that end quote and left'), {
      text: 'he said "nobody buys that" and left',
      open: false,
    })
  })

  it('accepts unquote as the closer', () => {
    assert.deepEqual(spokenQuotes('quote one unquote two'), { text: '"one" two', open: false })
  })

  it('wraps a span across punctuation riding on the markers', () => {
    assert.deepEqual(spokenQuotes('quote, well, end quote.'), { text: '"well,"', open: false })
  })

  it('holds an open quote open when no closer ever came', () => {
    assert.deepEqual(spokenQuotes('she began quote once upon a time'), {
      text: 'she began "once upon a time',
      open: true,
    })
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

describe('the silence that ends a recording', () => {
  it('speech of any real loudness keeps the recording alive', () => {
    assert.equal(soundsLikeSpeech(loudness(0.03)), true)
    assert.equal(soundsLikeSpeech(loudness(0.1)), true)
  })

  it('room noise does not, whatever the clock', () => {
    assert.equal(soundsLikeSpeech(loudness(0)), false)
    assert.equal(soundsLikeSpeech(loudness(0.002)), false)
  })
})

describe('splitting decoded text into sentences', () => {
  it('holds a sentence back until it ends with a mark', () => {
    assert.deepEqual(splitSentences('still talking'), { done: [], rest: 'still talking' })
    assert.deepEqual(splitSentences('one came. two went'), {
      done: ['one came.'],
      rest: 'two went',
    })
  })

  it('keeps the ending mark and any closing quote with the sentence', () => {
    assert.deepEqual(splitSentences('he said "go." then'), {
      done: ['he said "go."'],
      rest: 'then',
    })
  })

  it('accepts exclamation and question marks too', () => {
    assert.deepEqual(splitSentences('run! hide? ok'), { done: ['run!', 'hide?'], rest: 'ok' })
  })

  it('hands the tail back whole when no mark ever came', () => {
    assert.deepEqual(splitSentences('no marks at all'), { done: [], rest: 'no marks at all' })
  })
})

describe('words in a script the dictation is not speaking', () => {
  it('drops the words the model answered in another alphabet', () => {
    assert.equal(tidyTranscript("C's Си Лейк the rest"), "C's the rest")
  })

  it('keeps a transcript written entirely in another alphabet', () => {
    assert.equal(tidyTranscript('привет мир'), 'привет мир')
  })

  it('keeps words without letters, whatever the script around them', () => {
    assert.equal(tidyTranscript('Hi! 5 there'), 'Hi! 5 there')
  })
})
