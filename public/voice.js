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
