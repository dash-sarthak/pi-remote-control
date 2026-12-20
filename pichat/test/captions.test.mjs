import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  chaptersOf,
  clock,
  cuesOfJson3,
  cuesOfVtt,
  paragraphs,
  parseClock,
  parseRange,
  pickTrack,
} from '../src/captions.mjs'

/** Samples of YouTube's json3 caption format, as its player serves them. */
const MANUAL_JSON3 = {
  wireMagic: 'pb3',
  events: [
    { tStartMs: 0, dDurationMs: 211879, id: 1, wpWinPosId: 1, wsWinStyleId: 1 },
    { tStartMs: 1360, dDurationMs: 1680, segs: [{ utf8: '[♪♪♪]' }] },
    {
      tStartMs: 18640,
      dDurationMs: 3240,
      segs: [{ utf8: "♪ We're <i>no</i> strangers" }, { utf8: ' to love ♪', tOffsetMs: 1500 }],
    },
    { tStartMs: 22640, dDurationMs: 4320, segs: [{ utf8: '♪ You know the rules\nand so do I ♪' }] },
  ],
}

/** Auto-generated captions: word timings in every event, window breaks between. */
const AUTO_JSON3 = {
  wireMagic: 'pb3',
  events: [
    { tStartMs: 320, dDurationMs: 14260, wWinId: 1, segs: [{ utf8: '[Music]' }] },
    { tStartMs: 18790, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
    {
      tStartMs: 18800,
      dDurationMs: 7160,
      wWinId: 1,
      segs: [
        { utf8: "We're", acAsrConf: 0 },
        { utf8: ' no', tOffsetMs: 239, acAsrConf: 0 },
        { utf8: ' strangers', tOffsetMs: 559, acAsrConf: 0 },
        { utf8: ' to', tOffsetMs: 1040, acAsrConf: 0 },
      ],
    },
    { tStartMs: 21790, dDurationMs: 4170, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
    {
      tStartMs: 21800,
      dDurationMs: 7319,
      wWinId: 1,
      segs: [
        { utf8: 'love.', acAsrConf: 0 },
        { utf8: ' You', tOffsetMs: 1000, acAsrConf: 0 },
      ],
    },
  ],
}

const VTT = `WEBVTT
Kind: captions
Language: en

NOTE made by hand

Style
::cue {
  color: white
}

1
00:00:01.000 --> 00:00:03.500 align:start position:0%
<v Roger>hello <00:00:02.000>world</v>

00:00:04.250 --> 00:00:06.000
second &amp; last
line
`

const SRT = `1
00:00:01,000 --> 00:00:03,500
<b>hello</b> world

2
00:00:04,250 --> 00:00:06,000
second &amp; last
line
`

/** @param {string} code @param {'manual' | 'auto'} kind @param {Partial<{ name: string, default: boolean }>} [extra] */
const track = (code, kind, extra = {}) => ({
  code,
  kind,
  name: extra.name ?? code,
  url: `https://example.test/${code}`,
  ext: 'json3',
  ...(extra.default ? { default: true } : {}),
})

describe('caption formats', () => {
  it("reads timed lines from YouTube's json3, skipping the window breaks", () => {
    assert.deepEqual(cuesOfJson3(MANUAL_JSON3), [
      { startMs: 1360, endMs: 3040, text: '[♪♪♪]' },
      { startMs: 18640, endMs: 21880, text: "♪ We're no strangers to love ♪" },
      { startMs: 22640, endMs: 26960, text: '♪ You know the rules and so do I ♪' },
    ])
    assert.deepEqual(cuesOfJson3(AUTO_JSON3), [
      { startMs: 320, endMs: 14580, text: '[Music]' },
      { startMs: 18800, endMs: 25960, text: "We're no strangers to" },
      { startMs: 21800, endMs: 29119, text: 'love. You' },
    ])
  })

  it('ends a line with its last timed word when it states no duration', () => {
    assert.deepEqual(
      cuesOfJson3({
        events: [{ tStartMs: 1000, segs: [{ utf8: 'one' }, { utf8: ' two', tOffsetMs: 700 }] }],
      }),
      [{ startMs: 1000, endMs: 2200, text: 'one two' }],
    )
  })

  it('gives nothing for a malformed or empty json3 document', () => {
    assert.deepEqual(cuesOfJson3(null), [])
    assert.deepEqual(cuesOfJson3({ events: 'none' }), [])
    assert.deepEqual(
      cuesOfJson3({ events: [{ tStartMs: 5 }, null, { segs: [{ utf8: ' ' }] }] }),
      [],
    )
  })

  it('reads WebVTT and SubRip files, without their tags and entities', () => {
    const expected = [
      { startMs: 1000, endMs: 3500, text: 'hello world' },
      { startMs: 4250, endMs: 6000, text: 'second & last line' },
    ]
    assert.deepEqual(cuesOfVtt(VTT), expected)
    assert.deepEqual(cuesOfVtt(SRT), expected)
    assert.deepEqual(cuesOfVtt('not a caption file at all'), [])
  })
})

describe('transcript paragraphs', () => {
  /** @param {number} startMs @param {string} text */
  const said = (startMs, text) => ({ startMs, endMs: startMs + 3900, text })

  it('gathers cues into paragraphs that each open with their first cue time', () => {
    const long = `${'word '.repeat(40).trim()}.`
    const cues = [said(0, long), said(4000, long), said(8000, long), said(12_000, long)]
    assert.deepEqual(paragraphs(cues), [
      { startMs: 0, text: `${long} ${long}` },
      { startMs: 8000, text: `${long} ${long}` },
    ])
  })

  it('cuts a paragraph where no sentence ever ends once it grows too long', () => {
    const runOn = Array.from({ length: 200 }, (_, i) => ({
      startMs: i * 1000,
      endMs: 1500,
      text: 'and then',
    }))
    const made = paragraphs(runOn)
    assert.ok(made.length >= 3)
    for (const paragraph of made) assert.ok(paragraph.text.length <= 700)
    assert.equal(
      made.map((paragraph) => paragraph.text).join(' '),
      runOn.map((c) => c.text).join(' '),
    )
  })

  it('keeps the times of each paragraph in order and drops nothing', () => {
    const short = `${'word '.repeat(12).trim()}.`
    const cues = Array.from({ length: 40 }, (_, i) => said(i * 3000, short))
    const made = paragraphs(cues)
    const starts = made.map((paragraph) => paragraph.startMs)
    assert.equal(starts.at(0), 0)
    assert.deepEqual(
      starts,
      [...starts].sort((a, b) => a - b),
    )
    assert.equal(new Set(starts).size, starts.length)
    assert.equal(
      made.map((paragraph) => paragraph.text).join(' '),
      cues.map((c) => c.text).join(' '),
    )
  })
})

describe('clock times', () => {
  it('writes m:ss under an hour and h:mm:ss from an hour', () => {
    assert.equal(clock(0), '0:00')
    assert.equal(clock(61_900), '1:01')
    assert.equal(clock(3_723_000), '1:02:03')
  })

  it('parses clock times, and refuses what is not one', () => {
    assert.equal(parseClock('1:02:03'), 3_723_000)
    assert.equal(parseClock('15:30.5'), 930_500)
    assert.equal(parseClock('90'), 90_000)
    assert.equal(parseClock('1:70'), null)
    assert.equal(parseClock('soon'), null)
  })

  it('parses a from-to range, open at either end', () => {
    assert.deepEqual(parseRange('45:00-1:10:00', 9_000_000), {
      fromMs: 2_700_000,
      toMs: 4_200_000,
    })
    assert.deepEqual(parseRange('30:00-', 9_000_000), { fromMs: 1_800_000, toMs: 9_000_000 })
    assert.deepEqual(parseRange('-10:00', 9_000_000), { fromMs: 0, toMs: 600_000 })
    assert.equal(parseRange('10:00-5:00', 9_000_000), null)
    assert.equal(parseRange('soon', 9_000_000), null)
  })
})

describe('chapters listed in a description', () => {
  it('finds chapters that open with their time or end with it', () => {
    const description = [
      'A talk.',
      '',
      '0:00 Intro',
      '1:30 How it works - part 1',
      '',
      'Chapter two 10:00',
      '1:00:00 Outro',
      '',
      'No chapter here: see 3:14 and 5:00',
    ].join('\n')
    assert.deepEqual(chaptersOf(description), [
      { startMs: 0, title: 'Intro' },
      { startMs: 90_000, title: 'How it works - part 1' },
      { startMs: 600_000, title: 'Chapter two' },
      { startMs: 3_600_000, title: 'Outro' },
    ])
  })

  it('needs at least three chapters and one that starts the video', () => {
    assert.deepEqual(chaptersOf('0:00 a\n1:00 b'), [])
    assert.deepEqual(chaptersOf('2:00 a\n3:00 b\n4:00 c'), [])
    assert.deepEqual(chaptersOf('Call 1800-200-300 today'), [])
  })
})

describe('choosing a caption track', () => {
  const tracks = [
    track('ar', 'manual'),
    track('en', 'manual', { name: 'English' }),
    track('en', 'auto', { name: 'English (auto-generated)', default: true }),
    track('pt-BR', 'manual'),
    track('hi', 'auto'),
  ]

  it('prefers English made by hand, then the video’s own track, when no language is asked for', () => {
    assert.deepEqual(pickTrack(tracks, undefined), { track: tracks[1], asked: false })
    const hindi = [track('hi', 'auto', { default: true }), track('mr', 'auto')]
    assert.deepEqual(pickTrack(hindi, undefined), { track: hindi[0], asked: false })
    const unflagged = [track('ja', 'auto'), track('ko', 'manual')]
    assert.deepEqual(pickTrack(unflagged, undefined), { track: unflagged[1], asked: false })
    assert.deepEqual(pickTrack([track('ja', 'auto')], undefined), {
      track: unflagged.length ? track('ja', 'auto') : null,
      asked: false,
    })
  })

  it('answers the asked language exactly, then in its language family', () => {
    assert.deepEqual(pickTrack(tracks, 'pt'), { track: tracks[3], asked: true })
    assert.deepEqual(pickTrack(tracks, 'EN-us'), { track: tracks[1], asked: true })
    assert.deepEqual(pickTrack(tracks, 'en'), { track: tracks[1], asked: true })
  })

  it('falls back to the default choice, saying the language was not there', () => {
    assert.deepEqual(pickTrack(tracks, 'de'), { track: tracks[1], asked: false })
  })

  it('has no track to offer when there are none', () => {
    assert.deepEqual(pickTrack([], 'en'), { track: null, asked: false })
  })
})
