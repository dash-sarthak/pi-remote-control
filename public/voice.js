/**
 * Voice input in the composer: what the mic button does when tapped,
 * the whisper setup's shape on the state, and how a transcript lands in
 * the draft. Pure — recording and fetching live in app.js and api.js.
 *
 * @typedef {'unknown' | 'missing' | 'ready'} VoiceStatus
 * @typedef {'idle' | 'recording' | 'transcribing'} VoicePhase
 * @typedef {{
 *   status: VoiceStatus,
 *   settingUp: boolean,
 *   log: string[],
 *   open: boolean,
 *   phase: VoicePhase,
 *   error: string | null,
 * }} VoiceState
 *   `open`: the setup sheet is on screen; `error`: the last transcription
 *   failure, shown until the next tap
 */

/**
 * @returns {VoiceState}
 */
export const idleVoice = () => ({
  status: 'unknown',
  settingUp: false,
  log: [],
  open: false,
  phase: 'idle',
  error: null,
})

/**
 * Fold a `GET /api/voice` reply into the voice state.
 *
 * @param {VoiceState} voice
 * @param {{ cli: boolean, model: boolean, ready: boolean, settingUp: boolean, log: string[] }} reply
 * @returns {VoiceState}
 */
export const voiceFromStatus = (voice, reply) => ({
  ...voice,
  status: reply.ready ? 'ready' : 'missing',
  settingUp: reply.settingUp,
  log: reply.log,
})

/**
 * What tapping the mic button should do.
 *
 * @param {VoiceState} voice
 * @returns {'open-setup' | 'start' | 'stop' | null}
 *   null: the tap is ignored (a transcript is on its way)
 */
export const micTap = (voice) => {
  if (voice.status !== 'ready') return 'open-setup'
  if (voice.phase === 'recording') return 'stop'
  if (voice.phase === 'transcribing') return null
  return 'start'
}

/**
 * A transcript inserted into the draft at the cursor, replacing any
 * selection: one space from the text before it, one trailing space so
 * dictation can continue. The cursor lands after the trailing space.
 *
 * @param {string} draft the composer's text
 * @param {number} start selection start
 * @param {number} end selection end
 * @param {string} transcript what whisper heard
 * @returns {{ draft: string, cursor: number }}
 */
export const withTranscript = (draft, start, end, transcript) => {
  const before = draft.slice(0, start)
  const after = draft.slice(end).replace(/^\s+/, '')
  const joint = before === '' || /\s$/.test(before) ? before : `${before} `
  const inserted = `${joint}${transcript.trim()} `
  return { draft: inserted + after, cursor: inserted.length }
}

/**
 * What a failed mic access says on the note. The DOMException's name
 * decides, because the causes need different help: a denial is Android
 * settings' to fix, a missing device is hardware, and a device that would
 * not open is held or blocked — the permission is fine there, and saying
 * "check its permission" sends the user chasing it in circles.
 *
 * @param {unknown} failure why the shell's mic refused: the code Java
 *   answers {@code micStart} with, or anything else for generic
 * @returns {string} one line for the composer's voice note
 */
export const voiceError = (failure) => {
  if (failure === 'denied') {
    return 'the microphone is denied — allow PiChat in Android settings'
  }
  if (failure === 'busy') {
    return 'the microphone is busy or blocked — close apps that may hold it, or restart the phone'
  }
  return 'the microphone is unavailable'
}

/** The letters the tidy reads, written out: this node's small ICU build has no script properties. */
const LATIN = /[\u0041-\u005A\u0061-\u007A\u00C0-\u024F]/g
const CYRILLIC = /[\u0400-\u04FF]/g

/**
 * A word's alphabet, as its letters' make-up: latin, cyrillic, a mix of
 * the two, or none (digits, punctuation, no letters at all).
 *
 * @param {string} word a token from the transcript
 * @returns {'latin' | 'cyrillic' | 'mixed' | 'none'}
 */
const scriptOf = (word) => {
  const latin = (word.match(LATIN) ?? []).length
  const cyrillic = (word.match(CYRILLIC) ?? []).length
  if (latin === 0) return cyrillic === 0 ? 'none' : 'cyrillic'
  return cyrillic === 0 ? 'latin' : 'mixed'
}

/**
 * The alphabet the dictation is speaking, by its letters' majority across
 * the whole transcript — word counts misjudge it when the stray words are
 * long, and the point is which alphabet dominates the page.
 *
 * @param {string[]} words a transcript's tokens
 * @returns {'latin' | 'cyrillic' | 'none'} none when neither leads
 */
const dominantScript = (words) => {
  let latin = 0
  let cyrillic = 0
  for (const word of words) {
    const script = scriptOf(word)
    if (script === 'latin') latin += (word.match(LATIN) ?? []).length
    if (script === 'cyrillic') cyrillic += (word.match(CYRILLIC) ?? []).length
  }
  if (latin === cyrillic) return 'none'
  return latin > cyrillic ? 'latin' : 'cyrillic'
}

/**
 * Whether a word belongs in a transcript of the given alphabet: anything
 * passes except a word written wholly in the other alphabet — the
 * multilingual model answering in a language nobody spoke, which reads
 * as garbage on the page. `none` anchors nothing, so every word stays.
 *
 * @param {string} word a token from the transcript
 * @param {'latin' | 'cyrillic' | 'none'} dominant the transcript's alphabet
 * @returns {boolean}
 */
const inScript = (word, dominant) =>
  scriptOf(word) !== (dominant === 'latin' ? 'cyrillic' : dominant === 'cyrillic' ? 'latin' : '\n')

/**
 * What a filler looks like when dictation picks it up: standalone uh, um,
 * er, ah, mm/hm variants, and the spoken okay. Punctuation rides on the
 * token, so it is stripped for the test — and dropped with the word.
 *
 * @param {string} word a token from the transcript
 */
const isFiller = (word) =>
  /^(u+h+|um+|er+|erm+|a+h+|hm+|hmm+|mhm+|mm-hmm|uh-huh|okay)$/.test(bare(word))

/**
 * The same word, lowercased and stripped of trailing punctuation, so two
 * tokens compare equal whether or not they carry punctuation.
 *
 * @param {string} word a token from the transcript
 * @returns {string}
 */
const bare = (word) => word.replace(/[.,!?;:'"»…]+$/, '').toLowerCase()

/**
 * Tidy what whisper heard: spoken fillers go, a stuttered word becomes one,
 * real speech passes untouched. whisper is verbatim by design — pauses and
 * hesitations come through as words — so dictation cleans up after it here.
 *
 * @param {string} text a transcript from whisper
 * @returns {string} the same words, without the hesitation
 */
export const tidyTranscript = (text) => {
  /** @type {string[]} */
  const kept = []
  const tokens = /** @type {string[]} */ (text.split(/\s+/))
  const dominant = dominantScript(tokens)
  for (const word of tokens) {
    if (!inScript(word, dominant)) continue
    const last = kept[kept.length - 1]
    if (isFiller(bare(word))) continue
    if (last !== undefined && bare(word) === bare(last)) continue
    kept.push(word)
  }
  return kept.join(' ').trim()
}

/**
 * One transcribed word, timed from the start of the window it was
 * decoded from.
 *
 * @typedef {{ word: string, endMs: number }} WordTiming
 */

/**
 * Tidy a pass's timed words the way dictation reads them: spoken fillers
 * go, a stuttered word becomes one, words in another alphabet than the
 * transcript's own go (the multilingual model flickering languages), real
 * speech passes untouched, and the times ride along. whisper and parakeet
 * are verbatim by design — pauses and hesitations come through as words —
 * so dictation cleans up here.
 *
 * @param {WordTiming[]} words one pass's words, in speaking order
 * @returns {WordTiming[]}
 */
export const tidyWords = (words) => {
  const dominant = dominantScript(words.map((timed) => timed.word))
  /** @type {WordTiming[]} */
  const kept = []
  for (const timed of words) {
    if (!inScript(timed.word, dominant)) continue
    const last = kept[kept.length - 1]
    if (isFiller(bare(timed.word))) continue
    if (last !== undefined && bare(timed.word) === bare(last.word)) continue
    kept.push(timed)
  }
  return kept
}

/**
 * Grow the committed text with what a pass settled on. Everything before
 * the committed point is overlap the window decoded again — dropped; the
 * last words of a pass are still shifting — held back; what remains is
 * new and stable. Times are absolute, in the recording's own timeline.
 *
 * @param {string} committed what the draft already shows
 * @param {number} committedEndMs when the last committed word's sound ends
 * @param {WordTiming[]} heard the pass's words, timed absolutely
 * @param {WordTiming[]} previous the previous pass's words, timed absolutely
 * @returns {{ text: string, endMs: number }}
 */
export const commitWords = (committed, committedEndMs, heard, previous = []) => {
  const vouches = (/** @type {WordTiming} */ timed) =>
    previous.some(
      (was) => bare(was.word) === bare(timed.word) && Math.abs(was.endMs - timed.endMs) <= 80,
    )
  /** @type {WordTiming[]} */
  const fresh = []
  for (let at = 0; at < heard.length; at++) {
    const timed = /** @type {WordTiming} */ (heard[at])
    if (timed.endMs <= committedEndMs + OVERLAP_BAND_MS) continue
    if (vouches(timed) || at + 1 < heard.length) fresh.push(timed)
  }
  return appended(committed, committedEndMs, withoutRepeat(committed, fresh))
}

/**
 * What the final pass adds once the recording is over: everything past
 * the commit point is fixed audio now — no confirmations, nothing held
 * back — so stopping costs one short window, never a whole re-listen.
 *
 * @param {string} committed what the draft already shows
 * @param {number} committedEndMs when the last committed word's sound ends
 * @param {WordTiming[]} heard the final window's words, timed absolutely
 * @returns {{ text: string, endMs: number }}
 */
export const finalCommit = (committed, committedEndMs, heard) => {
  const fresh = heard.filter((timed) => timed.endMs > committedEndMs + OVERLAP_BAND_MS)
  return appended(committed, committedEndMs, withoutRepeat(committed, fresh))
}

/**
 * Everything dictation has heard so far, as the words to show: the
 * committed text and, straight after it, the pass's words past the commit
 * point — the still-shifting tail included, since a later pass may revise
 * it but the screen should not wait for that.
 *
 * @param {string} committed the settled text
 * @param {number} committedEndMs when the last committed word's sound ends
 * @param {WordTiming[]} heard the latest pass's words, timed absolutely
 * @returns {string[]}
 */
export const heardSoFar = (committed, committedEndMs, heard) =>
  finalCommit(committed, committedEndMs, heard).text.split(' ').filter(Boolean)

/**
 * How many leading words two versions of the shown transcript share —
 * the words a revision leaves standing on the page.
 *
 * @param {string[]} shown the words on the page
 * @param {string[]} next the words to show now
 * @returns {number}
 */
export const sharedLead = (shown, next) => {
  let at = 0
  while (at < shown.length && at < next.length && shown[at] === next[at]) at++
  return at
}

/**
 * The rhythm live passes keep while the mic listens.
 */
const PASS_EVERY_MS = 500

/** A pause this long ends the recording by itself: the mic is down, the passes stop. */
const SILENT_STOP_MS = 5000

/**
 * Whether a recording still running has been quiet long enough to stop:
 * five seconds without a new word end it, so a think-pause never leaves
 * a mic running and a pass loop burning battery. Words decide, not
 * loudness — ambient noise crosses any loudness bar in a busy room, but
 * it does not become words, and a whisper across the room still does.
 * `lastSpeechMs` rides the same clock as `nowMs` (the app uses
 * wall-clock), and starts at the tap — a mic opened to silence stops
 * itself too.
 *
 * @param {number} lastSpeechMs when the transcript last grew
 * @param {number} nowMs now
 * @returns {boolean}
 */
export const speechTimedOut = (lastSpeechMs, nowMs) => nowMs - lastSpeechMs >= SILENT_STOP_MS

/**
 * Whether a pass heard anything not already committed: words whose sound
 * ends past the commit point, the unsettled tail included. During slow
 * speech the word in progress lives here, so it keeps the recording
 * alive however long a single word takes; after speech stops, the tail
 * drains within a pass — the held word commits and the overlap re-hears
 * sit behind the commit point — and the silence clock starts. Ambient
 * noise mints no timed words here.
 *
 * @param {number} committedEndMs when the last committed word's sound ends
 * @param {WordTiming[]} heard one pass's tidied words, timed absolutely
 * @returns {boolean}
 */
export const heardPastCommit = (committedEndMs, heard) =>
  heard.some((timed) => timed.endMs > committedEndMs + OVERLAP_BAND_MS)

/**
 * How much a wordless, quiet stretch stretches the pass rhythm: each
 * gated-out pass multiplies the wait, so a noisy room never decodes noise
 * at the full rate — and any word or level jump snaps back to half-speed
 * rhythm at once.
 */
const PASS_IDLE_STRETCH = 1.6

/** The stretched rhythm never waits longer than this, so a whisper below the gate is heard within one stretch. */
const PASS_MAX_IDLE_MS = 2000

/**
 * The wait before the next pass after a wordless one: the stretch grows
 * by `PASS_IDLE_STRETCH` per quiet pass, capped at two seconds.
 *
 * @param {number} streak consecutive passes that heard no words and saw no jump
 * @returns {number} milliseconds
 */
export const idlePassDelayMs = (streak) =>
  Math.min(PASS_MAX_IDLE_MS, Math.round(PASS_EVERY_MS * Math.pow(PASS_IDLE_STRETCH, streak)))

/** How far above the room's own floor a sound must leap to count as someone talking. */
const JUMP_FACTOR = 3

/**
 * The room's own quiet floor, as the quiet tenth of the trailing mic
 * samples: speech leaps off it, noise rides it. Zero with no samples —
 * meaning nothing is known about the room yet, and the caller stays at
 * the full rhythm.
 *
 * @param {number[]} rms trailing mic root-mean-square samples, oldest first
 * @returns {number}
 */
export const trailingFloor = (rms) => {
  if (rms.length === 0) return 0
  const sorted = [...rms].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length * 0.1)] ?? 0
}

/**
 * Whether a pass is worth decoding now: the last pass heard words, the
 * room is still unknown, or the mic jumped above its trailing floor
 * since — speech, even a whisper close by, leaps off the room's floor,
 * and noise riding that floor does not. Otherwise the rhythm stretches.
 *
 * @param {boolean} heard whether the last decoded pass heard words
 * @param {number[]} recentRms mic samples since that pass, oldest first
 * @param {number} floorRms the room's trailing floor, 0 when unknown
 * @returns {boolean}
 */
export const passDue = (heard, recentRms, floorRms) =>
  heard || floorRms <= 0 || recentRms.some((rms) => rms >= floorRms * JUMP_FACTOR)

/**
 * The same word's time wobbles a little from pass to pass; anything that
 * ends inside this band of the commit point is the committed text again.
 */
const OVERLAP_BAND_MS = 120

/** The longest run of committed words a window's overlap can decode again. */
const LONGEST_REPEAT = 4

/**
 * Drop the head of the fresh words that repeats the committed tail — a
 * window's overlap decodes the last committed words again, and their times
 * can drift past the band, so the words themselves decide.
 *
 * @param {string} committed the settled text
 * @param {WordTiming[]} fresh the words timed past the commit point
 * @returns {WordTiming[]}
 */
const withoutRepeat = (committed, fresh) => {
  const tail = committed.split(' ').filter(Boolean).map(bare)
  for (let run = Math.min(LONGEST_REPEAT, tail.length, fresh.length); run > 0; run--) {
    const repeats = fresh
      .slice(0, run)
      .every((timed, at) => bare(timed.word) === tail[tail.length - run + at])
    if (repeats) return fresh.slice(run)
  }
  return fresh
}

/**
 * The committed text grown by the fresh words, the commit point moved to
 * the last one's end.
 *
 * @param {string} committed
 * @param {number} committedEndMs
 * @param {WordTiming[]} fresh
 * @returns {{ text: string, endMs: number }}
 */
const appended = (committed, committedEndMs, fresh) => {
  const last = fresh[fresh.length - 1]
  if (last === undefined) return { text: committed, endMs: committedEndMs }
  const added = fresh.map((timed) => timed.word).join(' ')
  return { text: committed === '' ? added : `${committed} ${added}`, endMs: last.endMs }
}

/** Context each pass re-hears before the commit point, so windows start between words. */
const OVERLAP_MS = 700

/** The longest window a pass decodes, bounding its cost on long dictations. */
const WINDOW_MS = 15000

/**
 * Where a pass's window starts, in recording milliseconds: just before
 * the commit point for context — but never further back than a bounded
 * window from the recording's edge, so a pass never re-hears a whole
 * long dictation.
 *
 * @param {number} committedEndMs when the last committed word's sound ends
 * @param {number} durationMs how long the recording is so far
 * @returns {number} the window's start in milliseconds
 */
export const windowFromMs = (committedEndMs, durationMs) =>
  Math.max(0, Math.min(committedEndMs - OVERLAP_MS, durationMs - WINDOW_MS))

/** How many bars the composer's waveform draws. */
export const WAVE_BARS = 36

/** The waveform's bar heights in silence and at full voice, in pixels. */
const WAVE_FLOOR_PX = 3
const WAVE_PEAK_PX = 24

/**
 * The fractional part of a sine-scrambled number: a fixed pseudo-random
 * 0..1 per bar, so each bar keeps its own character from frame to frame.
 *
 * @param {number} seed
 * @returns {number}
 */
const scramble = (seed) => {
  const wide = Math.sin(seed) * 43758.5453
  return wide - Math.floor(wide)
}

/**
 * The waveform's bar heights for one moment. Bars stay where they are:
 * the loudness lifts them all, an arch makes the middle stand tallest,
 * and each bar sways on its own slow phase so sound reads as a live
 * shimmer, not a scroll. Silence is a row of dots.
 *
 * @param {number} level the eased 0..1 loudness
 * @param {number} count how many bars the waveform draws
 * @param {number} timeMs a clock in milliseconds, driving the sway
 * @returns {number[]} heights in pixels, left to right
 */
export const waveHeights = (level, count, timeMs) => {
  const loud = Math.min(1, Math.max(0, level))
  return Array.from({ length: count }, (_, at) => {
    const arch = 0.25 + 0.75 * Math.sin((Math.PI * (at + 0.5)) / count)
    const phase = scramble(at * 12.9898) * 2 * Math.PI
    const speed = 0.004 + 0.006 * scramble(at * 78.233)
    const sway = 0.6 + 0.4 * Math.sin(timeMs * speed + phase)
    return WAVE_FLOOR_PX + (WAVE_PEAK_PX - WAVE_FLOOR_PX) * loud * arch * sway
  })
}

/**
 * The mic's loudness eased for drawing, clamped to 0..1: a sound lifts
 * the bars almost at once, and they sink back over a few samples rather
 * than dropping flat between syllables.
 *
 * @param {number} previous the last eased level
 * @param {number} level the mic's latest loudness
 * @returns {number}
 */
export const easeLevel = (previous, level) => {
  const clamped = Math.min(1, Math.max(0, level))
  return previous + (clamped - previous) * (clamped > previous ? 0.8 : 0.25)
}

/** The quietest sound the waveform shows and the loudness that fills it, in dBFS. */
const QUIET_DB = -50
const FULL_DB = -14

/**
 * The mic's loudness as the ear hears it, 0..1: the shell reports the
 * root mean square against full scale, where ordinary speech sits around
 * 0.03 — a linear scale would barely stir the bars, so the level is read
 * in decibels, room noise below the floor reading as silence.
 *
 * @param {number} rms the shell's 0..1 root mean square
 * @returns {number}
 */
export const loudness = (rms) => {
  if (rms <= 0) return 0
  const db = 20 * Math.log10(rms)
  return Math.min(1, Math.max(0, (db - QUIET_DB) / (FULL_DB - QUIET_DB)))
}

/**
 * The words shown translucent while dictation listens: settled words the
 * typing has not reached yet, then the tail still shifting between
 * passes. They change in place, without typing, until they settle.
 *
 * @param {string[]} settled the committed words
 * @param {number} typed how many of them are typed onto the page
 * @param {string[]} tail the unsettled words heard after them
 * @returns {string[]}
 */
export const pendingWords = (settled, typed, tail) => [...settled.slice(typed), ...tail]

/** How long a backlog of waiting characters may take to type itself in. */
const CHAR_BUDGET_MS = 700

/**
 * The gap before the next dictated character starts its fade: slow
 * enough to watch a few characters land one by one, quicker when a
 * backlog has to drain before the next pass.
 *
 * @param {number} waiting how many characters are waiting, at least 1
 * @returns {number} milliseconds
 */
export const charGapMs = (waiting) =>
  Math.round(Math.min(28, Math.max(8, CHAR_BUDGET_MS / Math.max(1, waiting))))
