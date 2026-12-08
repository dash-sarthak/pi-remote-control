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

/** How many leading words the two transcripts say the same. */
const agreedWords = (/** @type {string} */ a, /** @type {string} */ b) => {
  const aWords = /** @type {string[]} */ (a.split(/\s+/))
  const bWords = /** @type {string[]} */ (b.split(/\s+/))
  let at = 0
  while (at < aWords.length && at < bWords.length) {
    const left = /** @type {string} */ (aWords[at])
    const right = /** @type {string} */ (bWords[at])
    if (bare(left) !== bare(right)) break
    at += 1
  }
  return at
}

/**
 * What the live transcript may show: only words the model has settled on.
 * A word settles when the model says it the same way twice in a row, and
 * what is already on screen never changes — a pass that rewords settled
 * text is held back until the model agrees with itself again. Settled
 * words render as the latest pass spelled them, so punctuation keeps up.
 *
 * @param {string} committed what the draft already shows
 * @param {string} previous the previous pass's transcript
 * @param {string} heard the pass just transcribed
 * @returns {string} the committed text, extended only by settled words
 */
export const settledText = (committed, previous, heard) => {
  if (heard.trim() === '') return ''
  const committedLen = agreedWords(committed, heard)
  const committedWords = /** @type {string[]} */ (committed.split(/\s+/)).filter(Boolean)
  if (committedLen < committedWords.length) return committed
  const settled = Math.max(committedLen, agreedWords(previous, heard))
  return heard.split(/\s+/).filter(/** @type {string[]} */ Boolean).slice(0, settled).join(' ')
}
