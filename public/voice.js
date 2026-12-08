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
 * @param {unknown} error the rejection from getUserMedia
 * @returns {string} one line for the composer's voice note
 */
export const voiceError = (error) => {
  const name = /** @type {{name?: unknown}} */ (error)?.name
  if (name === 'NotAllowedError') {
    return 'the microphone is denied — allow PiChat in Android settings'
  }
  if (name === 'NotFoundError') {
    return 'the phone reports no microphone'
  }
  if (name === 'NotReadableError') {
    return 'the microphone is busy or blocked — close apps that may hold it, or restart the phone'
  }
  return 'the microphone is unavailable'
}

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
  for (const word of tokens) {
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

/** How many trailing words of a pass stay back: the newest words shift until more audio lands. */
const TAIL_GUARD = 2

/**
 * Tidy a pass's timed words the way tidyTranscript tidies its text:
 * fillers go, a stuttered word becomes one, times ride along.
 *
 * @param {WordTiming[]} words one pass's words, in speaking order
 * @returns {WordTiming[]}
 */
export const tidyWords = (words) => {
  /** @type {WordTiming[]} */
  const kept = []
  for (const timed of words) {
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
 * @returns {{ text: string, endMs: number }}
 */
export const commitWords = (committed, committedEndMs, heard) => {
  const stable = heard.slice(0, Math.max(0, heard.length - TAIL_GUARD))
  const fresh = stable.filter((timed) => timed.endMs > committedEndMs)
  const last = fresh[fresh.length - 1]
  if (last === undefined) return { text: committed, endMs: committedEndMs }
  const added = fresh.map((timed) => timed.word).join(' ')
  return { text: committed === '' ? added : `${committed} ${added}`, endMs: last.endMs }
}

/** Context each pass re-hears before the commit point, so windows start between words. */
const OVERLAP_MS = 2500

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
