/**
 * An uploaded video's words, heard on the phone: the video's sound read
 * out as a wav, the house speech model (`whisper.mjs`'s Parakeet) listening
 * to it with word timings, and the words grouped into caption cues — the
 * transcript every video tool reads, for a video that has no captions of
 * its own. It takes about a third of the video's length in CPU.
 *
 * @typedef {{ word: string, startMs: number, endMs: number }} TimedWord
 * @typedef {{ startMs: number, endMs: number, text: string }} Cue
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runFfmpeg } from './ffmpeg.mjs'
import { runWhisperStep, transcribeCommand } from './whisper.mjs'

/** A pause this long ends a cue. */
export const PAUSE_MS = 600

/** A cue grows no longer than this before it is cut at the next word. */
export const CUE_CHARS = 80

/**
 * The words with their start and end, off parakeet-cli's timing lines:
 * `t0` and `t1` in 10 ms frames, a word running from its first piece to
 * the piece before the next `word_start`.
 *
 * @param {string} output the transcriber's stderr
 * @returns {TimedWord[]}
 */
export const timedWords = (output) => {
  /** @type {TimedWord[]} */
  const words = []
  /** @type {{ pieces: string[], startMs: number, endMs: number } | null} */
  let current = null
  for (const line of output.split('\n')) {
    const token = /^[\[(]\s*\d+[\])]\s+id=.*"([^"]*)"$/.exec(line.trim())
    const t0 = /\bt0=\s*(\d+)\b/.exec(line)?.[1]
    const t1 = /\bt1=\s*(\d+)\b/.exec(line)?.[1]
    if (token === null || t0 === undefined || t1 === undefined) continue
    const flush = () => {
      if (current !== null && current.pieces.join('') !== '') {
        words.push({
          word: current.pieces.join(''),
          startMs: current.startMs,
          endMs: current.endMs,
        })
      }
      current = null
    }
    if (line.includes('word_start=true')) flush()
    current = current ?? { pieces: [], startMs: Number(t0) * 10, endMs: 0 }
    current.pieces.push(token[1]?.replaceAll('▁', '') ?? '')
    current.endMs = Number(t1) * 10
  }
  if (current !== null && current.pieces.join('') !== '') {
    words.push({ word: current.pieces.join(''), startMs: current.startMs, endMs: current.endMs })
  }
  return words
}

/**
 * The words as caption cues: a cue ends at a pause longer than PAUSE_MS,
 * or once it has grown past CUE_CHARS and the next word comes.
 *
 * @param {TimedWord[]} words in time order
 * @returns {Cue[]}
 */
export const cuesOf = (words) => {
  /** @type {Cue[]} */
  const cues = []
  for (const word of words) {
    const last = cues.at(-1)
    if (
      last !== undefined &&
      word.startMs - last.endMs <= PAUSE_MS &&
      last.text.length < CUE_CHARS
    ) {
      last.text = `${last.text} ${word.word}`
      last.endMs = Math.max(last.endMs, word.endMs)
      continue
    }
    cues.push({ startMs: word.startMs, endMs: word.endMs, text: word.word })
  }
  return cues
}

/**
 * Hear uploaded videos.
 *
 * @param {{ paths: import('./whisper.mjs').WhisperPaths, dir: string, runner?: import('./whisper.mjs').StepRunner, run?: typeof runFfmpeg }} deps `dir` is scratch space; `runner` runs the transcriber, injectable so specs never load a model
 */
export const createAsr = ({ paths, dir, runner = runWhisperStep, run = runFfmpeg }) => ({
  /**
   * The cues of a video file's speech; a video with no sound has none.
   *
   * @param {string} file the video
   * @returns {Promise<Cue[]>}
   * @throws {Error} when the transcriber fails, saying what it said
   */
  async cues(file) {
    const work = await mkdtemp(join(dir, 'asr-'))
    try {
      const wav = join(work, 'sound.wav')
      const read = await run([
        '-i',
        file,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        wav,
      ])
      if (read.code !== 0) {
        if (/does not contain any stream|no audio|Output file does not/i.test(read.stderr))
          return []
        throw new Error(
          `ffmpeg could not read the sound: ${read.stderr.trim().split('\n').at(-1) ?? ''}`,
        )
      }
      const step = transcribeCommand(paths, wav)
      const heard = await runner(step)
      if (heard.code !== 0) {
        throw new Error(`the transcriber failed: ${heard.stderr.trim().split('\n').at(-1) ?? ''}`)
      }
      return cuesOf(timedWords(heard.stderr))
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  },
})
