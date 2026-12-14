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
 * What a moment of a dictation feels like in the hand: a firm click as
 * the mic opens and as it closes (the silence stop too — the hand is
 * off the screen then), the system's confirm when words land in the
 * draft, nothing when none came.
 *
 * @param {'start' | 'stop' | 'landed' | 'nothing'} moment
 * @returns {import('./haptics.js').HapticKind | null}
 */
export const voiceHaptic = (moment) => {
  if (moment === 'start' || moment === 'stop') return 'sentence'
  if (moment === 'landed') return 'confirm'
  return null
}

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

/** A pause this long ends the recording by itself: the mic is down, the passes stop. */
const SILENT_STOP_MS = 5000

/** The loudness, on the waveform's 0..1 ear scale, above which the mic
 * counts as hearing someone talk: a floor well above a busy room, well
 * below a quiet voice. */
const SPEECH_LEVEL = 0.15

/**
 * Whether this loudness is someone talking — the signal that keeps a
 * recording alive. With decoding moved to the stop, no one knows the
 * words until the recording ends, so speech is what the level says it
 * is: ordinary speech reads ~0.5 on this scale, room noise reads 0.
 *
 * @param {number} level the mic's loudness, 0..1 as the ear hears it
 * @returns {boolean}
 */
export const soundsLikeSpeech = (level) => level >= SPEECH_LEVEL

/**
 * Whether a recording still running has been quiet long enough to stop:
 * five seconds without sound like speech ends it, so a think-pause never
 * leaves a mic running and burning battery. `lastSpeechMs` rides the
 * same clock as `nowMs` (the app uses wall-clock), and starts at the tap
 * — a mic opened to silence stops itself too.
 *
 * @param {number} lastSpeechMs when speech was last heard
 * @param {number} nowMs now
 * @returns {boolean}
 */
export const speechTimedOut = (lastSpeechMs, nowMs) => nowMs - lastSpeechMs >= SILENT_STOP_MS

/** The waveform's bar heights in silence and at full voice, in pixels. */
const WAVE_FLOOR_PX = 3
const WAVE_PEAK_PX = 24

/**
 * How tall a bar of the tape stands for a loudness, in pixels. A bar's
 * height is set once, when it is laid, so its round caps stay round;
 * it moves by transform alone. Silence is a round dot.
 *
 * @param {number} level the 0..1 loudness
 * @returns {number} `WAVE_FLOOR_PX` to `WAVE_PEAK_PX`
 */
export const barHeight = (level) => {
  const loud = Math.min(1, Math.max(0, level))
  return WAVE_FLOOR_PX + (WAVE_PEAK_PX - WAVE_FLOOR_PX) * loud
}

/**
 * The loudness one bar of the tape stands for: the loudest of the mic's
 * readings since the bar before, so a sound between two bars still shows.
 *
 * @param {number[]} readings the mic's loudness since the last bar
 * @returns {number}
 */
export const peakLevel = (readings) => Math.max(0, ...readings)

/**
 * The whole recording drawn on `count` bars: a short one stretched over
 * all of them, a long one with each bar keeping the loudest moment of
 * its stretch, so no word goes missing from the picture.
 *
 * @param {number[]} levels the loudness the mic gave, oldest first
 * @param {number} count how many bars the tape has
 * @returns {number[]} one loudness per bar, left to right
 */
export const tapeBars = (levels, count) =>
  Array.from({ length: count }, (_, at) => {
    if (levels.length === 0) return 0
    const start = Math.floor((at * levels.length) / count)
    const end = Math.max(start + 1, Math.floor(((at + 1) * levels.length) / count))
    return Math.max(...levels.slice(start, end))
  })

/** The longest stretch of speech pi-serve decodes at once (whisper.mjs `CHUNK_TARGET_MS`). */
const CHUNK_MS = 30000

/** How many times faster than real time Parakeet decodes on this phone. */
const DECODE_SPEED = 5

/** What every chunk costs beyond its audio: the request, the squeeze, the model's start. */
const CHUNK_OVERHEAD_MS = 800

/** How much of its own stretch a chunk may claim before its answer lands. */
const CHUNK_REACH = 0.95

/**
 * How many chunks a recording this long decodes in, until chunk 0's
 * answer says how many it really is.
 *
 * @param {number} recordedMs how long the mic ran
 * @returns {number}
 */
export const guessChunks = (recordedMs) => Math.max(1, Math.ceil(recordedMs / CHUNK_MS))

/**
 * How far the transcript has come, 0..1, for the tape to fill. Each
 * answered chunk is its share of the whole; the chunk in flight creeps
 * toward the end of its share on a curve that slows but never stops, so
 * the tape is always moving and never claims words not decoded yet.
 *
 * @param {{ recordedMs: number, chunks: number, answered: number, sinceAnswerMs: number }} decode
 *   `answered` chunks have landed, the last `sinceAnswerMs` ago (since the
 *   stop for the first)
 * @returns {number}
 */
export const decodeProgress = ({ recordedMs, chunks, answered, sinceAnswerMs }) => {
  if (answered >= chunks) return 1
  const expectedMs = recordedMs / chunks / DECODE_SPEED + CHUNK_OVERHEAD_MS
  const elapsed = Math.max(0, sinceAnswerMs)
  const within = (CHUNK_REACH * elapsed) / (elapsed + expectedMs / 2)
  return (answered + within) / chunks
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

/**
 * Wrap what the spoken markers quote: from a spoken `quote` to its
 * `end quote` (or `unquote`), the words between gain double quotes and
 * the markers go. A marker may carry its own punctuation (`"quote,"`),
 * a quote still open at the end of the text stays open on the page, and
 * a second `quote` while one is open types as a word — no nesting.
 *
 * @param {string} queue the dictated text, markers and all
 * @returns {{ text: string, open: boolean }} `open` whether a quote
 *   never heard its closer
 */
export const spokenQuotes = (queue) => {
  const tokens = queue.split(/\s+/).filter(Boolean)
  let text = ''
  let pending = false
  let attach = false
  for (;;) {
    const word = tokens.shift()
    if (word === undefined) break
    const token = bare(word)
    if (!pending && token === 'quote') {
      pending = true
      text = text === '' ? '"' : `${text} "`
      attach = true
      continue
    }
    if (pending && token === 'unquote') {
      text += '"'
      pending = false
      attach = false
      continue
    }
    if (pending && token === 'end' && tokens[0] !== undefined && bare(tokens[0]) === 'quote') {
      tokens.shift()
      text += '"'
      pending = false
      attach = false
      continue
    }
    text = attach ? text + word : text === '' ? word : `${text} ${word}`
    attach = false
  }
  return { text, open: pending }
}

/**
 * Split decoded text into its finished sentences: everything through a
 * sentence-ending mark is ready to show, and whatever trails without one
 * — a sentence still being spoken, or the transcription's last words —
 * waits for a mark of its own.
 *
 * @param {string} text the decoded text so far
 * @returns {{ done: string[], rest: string }} the finished sentences and
 *   the tail that has not ended yet
 */
export const splitSentences = (text) => {
  /** @type {string[]} */
  const done = []
  const sentence = /[^.!?…]+[.!?…]+["'”’)»]*/g
  let cut = 0
  for (let found = sentence.exec(text); found !== null; found = sentence.exec(text)) {
    const piece = found[0].trim()
    if (piece !== '') done.push(piece)
    cut = found.index + found[0].length
  }
  return { done, rest: text.slice(cut).trim() }
}
