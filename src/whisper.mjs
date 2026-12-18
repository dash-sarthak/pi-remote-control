/**
 * Voice input: whisper.cpp in Termux turns a recording from the app into
 * text for the composer. This module holds the paths, the setup plan
 * (build tools → clone → build → model) and the two transcription
 * commands as pure data; `main.mjs` wires them to real processes.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

/**
 * @typedef {{ dir: string, cli: string, serve: string, model: string }} WhisperPaths
 *   `serve` the persistent transcriber binary this repo's setup builds
 * @typedef {{ label: string, command: string, args: string[], cwd?: string }} WhisperStep
 *   one setup or transcription command, named for the progress log
 * @typedef {{ code: number, output: string, stdout: string, stderr: string }} StepResult
 *   `output`: everything the step printed, for errors; `stdout`: stdout alone
 *   (the transcribers keep their transcript there, their logs on stderr);
 *   `stderr`: stderr alone (parakeet's `-ps` word timings land there)
 * @typedef {(step: WhisperStep) => Promise<StepResult>} StepRunner
 * @typedef {{ tools(): Promise<string[]>, cloned(): boolean }} WhisperProbe
 *   what the phone already has: the build tools on PATH, the repo on disk
 */

/**
 * The engine and its weights: whisper.cpp's decoder running Parakeet TDT
 * (a transducer — one sweep, not a token-by-token decode), quantized to
 * 8-bit so a phone transcribes several times faster than it speaks.
 */
export const WHISPER_REPO = 'https://github.com/ggml-org/whisper.cpp.git'
export const WHISPER_MODEL = 'ggml-parakeet-tdt-0.6b-v3-q8_0.bin'
export const WHISPER_MODEL_URL = `https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/${WHISPER_MODEL}`

/** Every build tool the setup needs on PATH. */
const BUILD_TOOLS = ['git', 'clang', 'cmake', 'make']

/**
 * Where whisper.cpp lives on this phone.
 *
 * @param {string} home the Termux home directory
 * @returns {WhisperPaths}
 */
export const whisperPaths = (home) => {
  const dir = join(home, 'whisper.cpp')
  return {
    dir,
    cli: join(dir, 'build', 'bin', 'parakeet-cli'),
    serve: join(dir, 'build', 'bin', 'parakeet-serve'),
    model: join(dir, 'models', WHISPER_MODEL),
  }
}

/**
 * Whether the install can transcribe: the built cli and the model file.
 *
 * @param {WhisperPaths} paths
 * @param {(path: string) => boolean} exists probes the filesystem
 * @returns {{ cli: boolean, model: boolean, ready: boolean }}
 */
export const whisperStatus = (paths, exists) => {
  const cli = exists(paths.cli)
  const model = exists(paths.model)
  return { cli, model, ready: cli && model }
}

/**
 * The commands that set whisper.cpp up from where the phone is now:
 * only the build tools that are missing are installed, only an absent
 * repo is cloned; the build and the model download always run (both
 * pick up where they left off).
 *
 * @param {WhisperPaths} paths
 * @param {{ tools: string[], cloned: boolean, serveSrc?: string }} found
 *   tools on PATH, repo on disk, and this repo's transcriber service source
 * @returns {WhisperStep[]}
 */
export const setupSteps = (paths, { tools, cloned, serveSrc }) => {
  /** @type {WhisperStep[]} */
  const steps = []
  const missing = BUILD_TOOLS.filter((tool) => !tools.includes(tool))
  if (missing.length > 0) {
    steps.push({
      label: 'Installing the build tools',
      command: 'pkg',
      args: ['install', '-y', ...BUILD_TOOLS],
    })
  }
  if (!cloned) {
    steps.push({
      label: 'Downloading whisper.cpp',
      command: 'git',
      args: ['clone', '--depth', '1', WHISPER_REPO, paths.dir],
    })
  }
  const compileServe =
    serveSrc === undefined
      ? []
      : [
          {
            label: 'Building the transcriber service',
            command: 'clang++',
            args: [
              '-O2',
              '-std=c++17',
              '-I',
              'include',
              '-I',
              'examples',
              '-I',
              'ggml/include',
              serveSrc,
              'build/examples/libcommon.a',
              '-L',
              'build/bin',
              '-lparakeet',
              '-lwhisper',
              '-lggml',
              '-lggml-base',
              '-lggml-cpu',
              '-Wl,-rpath,$ORIGIN',
              '-lavformat',
              '-lavcodec',
              '-lswresample',
              '-lavutil',
              '-o',
              'build/bin/parakeet-serve',
            ],
            cwd: paths.dir,
          },
        ]
  steps.push(
    {
      label: 'Configuring the build',
      command: 'cmake',
      args: ['-B', 'build', '-DCMAKE_BUILD_TYPE=Release'],
      cwd: paths.dir,
    },
    {
      label: 'Building parakeet-cli',
      command: 'cmake',
      args: ['--build', 'build', '--target', 'parakeet-cli', '-j', '8'],
      cwd: paths.dir,
    },
    ...compileServe,
    {
      label: 'Downloading the Parakeet model',
      command: 'curl',
      args: ['-fL', '-o', paths.model, WHISPER_MODEL_URL],
      cwd: paths.dir,
    },
  )
  return steps
}

/**
 * The raw pcm the shell streams in — mono, 16-bit, 16 kHz — wrapped into
 * a canonical 44-byte-header wav, starting at `fromMs`. 16-bit mono at
 * 16 kHz is exactly 32 bytes of pcm per millisecond.
 *
 * @param {Buffer} pcm the recording the shell streamed in
 * @param {number} fromMs window start in milliseconds
 * @returns {Buffer} the wav, window included
 */
export const wavWindow = (pcm, fromMs) => {
  const body = pcm.subarray(Math.max(0, Math.floor(fromMs)) * 32)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + body.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(body.length, 40)
  return Buffer.concat([header, body])
}

/** The frame the silence detector judges, in milliseconds (640 bytes of pcm). */
const FRAME_MS = 20

/** A pause at least this long is silence the trimmer acts on; a shorter one is part of speech. */
const LONG_PAUSE_MS = 600

/** An interior pause at or under this keeps its true length — its size is punctuation's signal. */
const PAUSE_CAP_MS = 2000

/** How much of a longer interior pause stays on each side when it is capped. */
const PAUSE_BREATH_MS = 1000

/** How much of a long silence at either window edge stays inside the kept audio. */
const EDGE_BREATH_MS = 200

/**
 * The loudness below which a frame is silence: three times the window's
 * quiet floor (its 20th-percentile frame), so the room's own noise sets
 * it — bounded so a silent room still needs real sound to count, and a
 * noisy one still lets speech through.
 *
 * @param {number[]} levels each frame's root mean square, 0..1
 * @returns {number}
 */
const silenceBelow = (levels) => {
  const sorted = [...levels].sort((a, b) => a - b)
  const floor = sorted[Math.floor(sorted.length * 0.2)] ?? 0
  return Math.max(0.01, Math.min(0.03, floor * 3))
}

/**
 * One frame's root mean square against full scale.
 *
 * @param {Buffer} frame sixteen-bit mono pcm
 * @returns {number}
 */
const frameLevel = (frame) => {
  let sum = 0
  const samples = Math.floor(frame.length / 2)
  for (let at = 0; at < samples; at++) {
    const sample = frame.readInt16LE(at * 2) / 32768
    sum += sample * sample
  }
  return samples === 0 ? 0 : Math.sqrt(sum / samples)
}

/**
 * A window's pcm with its dead air bounded: interior pauses keep their
 * true length up to the cap — how long a pause was is what tells the
 * model comma from period — a longer one is capped so the model never
 * hears unbroken silence (Parakeet fed seconds of room noise invents
 * speech in it), and a long silence at either window edge is trimmed to
 * a breath, the edges being arbitrary cuts. The kept spans, in the
 * window's own milliseconds, map the capped audio's times back.
 *
 * @param {Buffer} pcm the window, mono sixteen-bit at 16 kHz
 * @returns {{ pcm: Buffer, kept: Array<{ fromMs: number, toMs: number }> }}
 *   `kept` is empty when the window holds no sound at all
 */
export const squeezeSilence = (pcm) => {
  const frameBytes = FRAME_MS * 32
  const totalMs = Math.floor(pcm.length / 32)
  const levels = []
  for (let at = 0; at < pcm.length; at += frameBytes) {
    levels.push(frameLevel(pcm.subarray(at, at + frameBytes)))
  }
  const below = silenceBelow(levels)
  const voiced = levels.map((level) => level >= below)
  if (!voiced.includes(true)) return { pcm: Buffer.alloc(0), kept: [] }
  /** @type {Array<{ fromMs: number, toMs: number }>} */
  const dropped = []
  let runStart = -1
  for (let at = 0; at <= voiced.length; at++) {
    const silent = at < voiced.length && voiced[at] === false
    if (silent && runStart === -1) runStart = at
    if (silent || runStart === -1) continue
    const fromMs = runStart * FRAME_MS
    const toMs = Math.min(totalMs, at * FRAME_MS)
    runStart = -1
    if (toMs - fromMs < LONG_PAUSE_MS) continue
    if (fromMs === 0) {
      dropped.push({ fromMs: 0, toMs: toMs - EDGE_BREATH_MS })
      continue
    }
    if (toMs === totalMs) {
      dropped.push({ fromMs: fromMs + EDGE_BREATH_MS, toMs: totalMs })
      continue
    }
    if (toMs - fromMs > PAUSE_CAP_MS) {
      dropped.push({ fromMs: fromMs + PAUSE_BREATH_MS, toMs: toMs - PAUSE_BREATH_MS })
    }
  }
  /** @type {Array<{ fromMs: number, toMs: number }>} */
  const kept = []
  let cursor = 0
  for (const gap of dropped) {
    if (gap.fromMs > cursor) kept.push({ fromMs: cursor, toMs: gap.fromMs })
    cursor = gap.toMs
  }
  if (cursor < totalMs) kept.push({ fromMs: cursor, toMs: totalMs })
  return {
    pcm: Buffer.concat(kept.map((span) => pcm.subarray(span.fromMs * 32, span.toMs * 32))),
    kept,
  }
}

/**
 * A time in the squeezed audio, mapped back to the window it was cut
 * from; a time past the end (the model's last token can overrun the
 * audio a little) runs on from the last kept span.
 *
 * @param {Array<{ fromMs: number, toMs: number }>} kept the spans squeezeSilence kept
 * @param {number} ms the time in the squeezed audio
 * @returns {number} the time in the window, in milliseconds
 */
export const recordingMs = (kept, ms) => {
  let before = 0
  for (const span of kept) {
    const length = span.toMs - span.fromMs
    if (ms <= before + length) return span.fromMs + (ms - before)
    before += length
  }
  const last = kept.at(-1)
  return last === undefined ? ms : last.toMs + (ms - before)
}

/** The audio one decode chunk covers, so the first text is never far behind the stop. */
const CHUNK_TARGET_MS = 30000

/**
 * Group the squeeze's kept spans into the chunks a stop decodes one by
 * one: boundaries land on pauses and no chunk crosses one, and a span of
 * unbroken speech longer than the target is split at even marks so a
 * long monologue still starts arriving fast.
 *
 * @param {Array<{ fromMs: number, toMs: number }>} kept the spans squeezeSilence kept
 * @param {number} [targetMs] the audio a chunk may cover
 * @returns {Array<{ fromMs: number, toMs: number }>} the chunks, in order
 */
export const planChunks = (kept, targetMs = CHUNK_TARGET_MS) => {
  /** @type {Array<{ fromMs: number, toMs: number }>} */
  const chunks = []
  /** @type {{ fromMs: number, toMs: number } | null} */
  let open = null
  for (const span of kept) {
    if (span.toMs - span.fromMs > targetMs) {
      if (open !== null) chunks.push(open)
      let at = span.fromMs
      while (span.toMs - at > targetMs) {
        chunks.push({ fromMs: at, toMs: at + targetMs })
        at += targetMs
      }
      chunks.push({ fromMs: at, toMs: span.toMs })
      open = null
      continue
    }
    if (open !== null && span.toMs - open.fromMs > targetMs) {
      chunks.push(open)
      open = null
    }
    open = open === null ? { ...span } : { fromMs: open.fromMs, toMs: span.toMs }
  }
  if (open !== null) chunks.push(open)
  return chunks
}

/**
 * The parakeet-cli command transcribing a wav to plain text. `-ps` prints
 * the word timings to stderr, which live dictation needs to know which
 * words are settled.
 *
 * @param {WhisperPaths} paths
 * @param {string} wav
 * @returns {WhisperStep}
 */
export const transcribeCommand = (paths, wav) => ({
  label: 'Transcribing',
  command: paths.cli,
  args: ['-m', paths.model, '-ps', '-f', wav],
})

/**
 * One transcribed word, timed from the start of what was decoded.
 *
 * @typedef {{ word: string, endMs: number }} WordTiming
 */

/**
 * The word timings in parakeet-cli's `-ps` output: one stderr line per
 * token, its speechpiece `▁` marking word starts, its `t1` the frame the
 * token ends on (10 ms frames). A word spans a `word_start` run and ends
 * when its last token ends.
 *
 * @param {string} output the transcriber's stderr
 * @returns {WordTiming[]}
 */
export const parakeetWords = (output) => {
  /** @type {WordTiming[]} */
  const words = []
  /** @type {string[]} */
  const pieces = []
  let endMs = 0
  const flush = () => {
    if (pieces.length > 0) words.push({ word: pieces.join(''), endMs })
    pieces.length = 0
  }
  for (const line of output.split('\n')) {
    const token = /^[\[(]\s*\d+[\])]\s+id=.*"([^"]*)"$/.exec(line.trim())
    if (token === null) continue
    const t1 = /\bt1=\s*(\d+)\b/.exec(line)?.[1]
    if (t1 === undefined) continue
    if (line.includes('word_start=true')) flush()
    pieces.push(/** @type {string} */ (token[1]).replaceAll('▁', ''))
    endMs = Number(t1) * 10
  }
  flush()
  return words
}

/**
 * The transcript in whisper-cli's output: its text lines joined into
 * one, without the blank lines and the timings log. A blank-audio
 * marker means nothing was heard.
 *
 * @param {string} output whisper-cli's stdout and stderr
 * @returns {string}
 */
export const transcriptText = (output) => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('whisper_'))
  if (lines.every((line) => /^\[.*\]$/.test(line))) return ''
  return lines.filter((line) => !/^\[.*\]$/.test(line)).join(' ')
}

/** Output kept from one step's run, from its end. */
const KEPT_OUTPUT = 64 * 1024

/**
 * Run one step, collecting its output. Never rejects: a failure to
 * start is a non-zero result.
 *
 * @type {StepRunner}
 */
export const runWhisperStep = (step) =>
  new Promise((resolve) => {
    const child = spawn(step.command, step.args, {
      cwd: step.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    /** @param {Buffer} chunk */
    const keepOut = (chunk) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-KEPT_OUTPUT)
    }
    /** @param {Buffer} chunk */
    const keepErr = (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-KEPT_OUTPUT)
    }
    child.stdout.on('data', keepOut)
    child.stderr.on('data', keepErr)
    child.on('error', (error) =>
      resolve({ code: 1, output: error.message, stdout: '', stderr: '' }),
    )
    child.on('close', (code) =>
      resolve({ code: code ?? 1, output: `${stdout}${stderr}`, stdout, stderr }),
    )
  })

/**
 * The setup the app runs when the user taps Set up: the planned steps
 * in order, with a progress log the screen polls. Only one run at a
 * time; a start while running joins it. After a failure the next start
 * replans from what is on disk then.
 *
 * @param {{ plan: () => Promise<WhisperStep[]>, runner?: StepRunner }} deps
 *   `plan` the steps from where the phone is now, asked afresh each start
 */
export const createSetupRun = ({ plan, runner = runWhisperStep }) => {
  /** @type {string[]} */
  let lines = []
  /** @type {Promise<{ ok: boolean, error?: string }> | null} */
  let current = null
  const begin = async () => {
    lines = []
    const steps = await plan()
    for (const step of steps) {
      lines.push(step.label)
      const done = await runner(step)
      if (done.code !== 0) {
        lines.push(`${step.label} failed.`)
        return { ok: false, error: `${step.label} failed: ${done.output.split('\n').at(-1) ?? ''}` }
      }
    }
    lines.push('Voice input is ready.')
    return { ok: true }
  }
  return {
    /**
     * @returns {Promise<{ ok: boolean, error?: string }>}
     */
    start: () => {
      current ??= begin().finally(() => {
        current = null
      })
      return current
    },
    /**
     * @returns {string[]} the progress lines so far
     */
    log: () => [...lines],
    /**
     * @returns {boolean}
     */
    running: () => current !== null,
  }
}

/**
 * whisper.cpp's setup run: its plan from the build tools on PATH and
 * whether the repo is cloned yet.
 *
 * @param {{ paths: WhisperPaths, runner?: StepRunner, probe: WhisperProbe, serveSrc?: string }} deps
 *   `serveSrc` compiles this repo's persistent transcriber into the build
 */
export const createVoiceSetup = ({ paths, runner = runWhisperStep, probe, serveSrc }) =>
  createSetupRun({
    runner,
    plan: async () =>
      setupSteps(paths, { tools: await probe.tools(), cloned: probe.cloned(), serveSrc }),
  })

/**
 * Turn one uploaded recording into text: saved to a fresh temp dir,
 * converted to wav, transcribed, then removed whatever happened.
 *
 * @param {{ paths: WhisperPaths, runner?: StepRunner, dir: string }} deps
 *   `dir` the parent for the temp dir (created when missing)
 * @param {Buffer} audio the recording as posted
 * @returns {Promise<{ text: string } | { error: string }>}
 */
/**
 * Transcribe one window of the recording the shell streamed in: `from`
 * names where the window starts, in milliseconds, so a live pass decodes
 * only what is not committed yet and stays cheap however long the
 * dictation runs. The words come back timed from the window's start.
 *
 * @param {{ paths: WhisperPaths, runner?: StepRunner, dir: string, pcm: string, serve?: ((wav: string) => Promise<string>) | null }} deps
 *   `pcm` the recording file the shell's chunks landed in; `serve`, when
 *   given, transcribes through the persistent transcriber — a failing
 *   serve falls back to one cli spawn
 * @param {number} from window start in milliseconds; 0 transcribes it all
 * @returns {Promise<{ text: string, words: WordTiming[] } | { error: string }>}
 */
export const transcribeFile = async (
  { paths, runner = runWhisperStep, dir, pcm, serve },
  from = 0,
) => {
  let audio
  try {
    audio = await readFile(pcm)
  } catch {
    return { error: 'no recording was kept' }
  }
  if (audio.length === 0) return { error: 'no recording was kept' }
  const squeezed = squeezeSilence(audio.subarray(Math.max(0, Math.floor(from)) * 32))
  if (squeezed.kept.length === 0) return { text: '', words: [] }
  /** @param {WordTiming[]} words */
  const asRecorded = (words) =>
    words.map((timed) => ({ word: timed.word, endMs: recordingMs(squeezed.kept, timed.endMs) }))
  await mkdir(dir, { recursive: true })
  const work = await mkdtemp(join(dir, 'voice-'))
  try {
    const wav = join(work, 'window.wav')
    await writeFile(wav, wavWindow(squeezed.pcm, 0))
    if (serve !== undefined && serve !== null) {
      try {
        const reply = /** @type {{ error?: string, text?: string, words?: WordTiming[] }} */ (
          JSON.parse(await serve(wav))
        )
        if (typeof reply.error === 'string') return { error: reply.error }
        return { text: reply.text ?? '', words: asRecorded(reply.words ?? []) }
      } catch {
        // the persistent transcriber failed — one per-pass spawn answers instead
      }
    }
    const heard = await runner(transcribeCommand(paths, wav))
    if (heard.code !== 0) {
      return { error: `transcription failed: ${heard.output.trim()}` }
    }
    return { text: transcriptText(heard.stdout), words: asRecorded(parakeetWords(heard.stderr)) }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/**
 * Decode chunk `chunk` of the held recording: the squeeze runs over the
 * whole recording once, planChunks names the chunks at pauses, and the
 * answer carries the total, so a caller walks chunk 0…chunks-1. No word
 * timings come back — the paced reveal reads the text alone.
 *
 * @param {{ paths: WhisperPaths, runner?: StepRunner, dir: string, pcm: string, serve?: ((wav: string) => Promise<string>) | null }} deps
 *   `pcm` the recording file the shell's chunks landed in; `serve`, when
 *   given, transcribes through the persistent transcriber — a failing
 *   serve falls back to one cli spawn
 * @param {number} chunk the chunk to decode, in plan order
 * @returns {Promise<{ text: string, chunks: number } | { error: string }>}
 */
export const transcribeChunkFile = async (
  { paths, runner = runWhisperStep, dir, pcm, serve },
  chunk = 0,
) => {
  let audio
  try {
    audio = await readFile(pcm)
  } catch {
    return { error: 'no recording was kept' }
  }
  if (audio.length === 0) return { error: 'no recording was kept' }
  const squeezed = squeezeSilence(audio)
  const plan = planChunks(squeezed.kept)
  if (plan.length === 0) return { text: '', chunks: 0 }
  const bounds = plan[chunk]
  if (bounds === undefined) return { error: 'no such chunk' }
  /** The chunk's spans, clipped to it and retimed from its own start. */
  const local = squeezed.kept
    .map((span) => ({
      fromMs: Math.max(span.fromMs, bounds.fromMs),
      toMs: Math.min(span.toMs, bounds.toMs),
    }))
    .filter((span) => span.toMs > span.fromMs)
  await mkdir(dir, { recursive: true })
  const work = await mkdtemp(join(dir, 'voice-'))
  try {
    const wav = join(work, 'chunk.wav')
    const body = Buffer.concat(
      local.map((span) => audio.subarray(span.fromMs * 32, span.toMs * 32)),
    )
    await writeFile(wav, wavWindow(body, 0))
    let answered = false
    let text = ''
    if (serve !== undefined && serve !== null) {
      try {
        const reply = /** @type {{ error?: string, text?: string, words?: WordTiming[] }} */ (
          JSON.parse(await serve(wav))
        )
        if (typeof reply.error === 'string') return { error: reply.error }
        text = reply.text ?? ''
        answered = true
      } catch {
        // the persistent transcriber failed — one per-pass spawn answers instead
      }
    }
    if (!answered) {
      const heard = await runner(transcribeCommand(paths, wav))
      if (heard.code !== 0) {
        return { error: `transcription failed: ${heard.output.trim()}` }
      }
      text = transcriptText(heard.stdout)
    }
    return { text, chunks: plan.length }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/**
 * Which of `tools` are on this phone's PATH.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {readonly string[]} [tools] whisper.cpp's build tools unless named
 * @returns {string[]}
 */
export const toolsOnPath = (env, tools = BUILD_TOOLS) =>
  tools.filter((tool) =>
    (env.PATH ?? '').split(delimiter).some((dir) => dir !== '' && existsSync(join(dir, tool))),
  )

/**
 * The server's voice port: the real whisper.cpp under `home`, probed on
 * every call so an install the user finishes by hand counts too.
 *
 * @param {{ home: string, env?: NodeJS.ProcessEnv, tmp?: string }} deps
 */
/** How long the loaded transcriber waits after its last answer before it
 * retires — the model is ~700 MB of RAM a phone pays for only while it
 * dictates. */
const SERVE_IDLE_MS = 180000

/**
 * The persistent transcriber session: the serve binary loads the model
 * once and answers one wav path per line, one JSON reply per line. A
 * request queues behind the previous one — the model context is single —
 * a stuck child is killed so a later pass can start a fresh one, and a
 * quiet gap retires the child so the model is not resident all day.
 *
 * @param {{ serve: string, args: string[], env?: NodeJS.ProcessEnv, idleMs?: number }} deps
 *   the serve binary, its arguments, its environment (pi-serve's own
 *   unless given), and how long it stays loaded after its last answer
 * @returns {{ request(path: string): Promise<string>, stop(): void }}
 */
export const createServeSession = ({ serve, args, env = process.env, idleMs = SERVE_IDLE_MS }) => {
  let child = /** @type {import('node:child_process').ChildProcess | null} */ (null)
  let queue = Promise.resolve()
  /** @type {NodeJS.Timeout | null} */
  let retire = null
  /** @type {((line: string) => void) | null} */
  let onLine = null
  /** @type {((error: Error) => void) | null} */
  let onFail = null
  let buffer = ''

  /** Hold the child to its idle limit, freeing the model once quiet settles. */
  const armRetire = () => {
    if (retire !== null) clearTimeout(retire)
    retire = setTimeout(() => {
      retire = null
      child?.kill()
      child = null
    }, idleMs)
  }

  const start = () => {
    if (!existsSync(serve)) return false
    const spawned = spawn(serve, args, { stdio: ['pipe', 'pipe', 'ignore'], env })
    spawned.stdout.setEncoding('utf8')
    spawned.stdout.on('data', (chunk) => {
      buffer += /** @type {string} */ (chunk)
      for (;;) {
        const at = buffer.indexOf('\n')
        if (at === -1) break
        const replyLine = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        const settle = onLine
        onLine = null
        onFail = null
        settle?.(replyLine)
        armRetire()
      }
    })
    spawned.on('exit', () => {
      child = null
      const settle = onLine
      onLine = null
      onFail = null
      settle?.('{"error":"the transcriber stopped"}')
    })
    // a binary that cannot run: the waiting pass fails over to the cli
    // instead of an unhandled error taking pi-serve down
    spawned.on('error', (error) => {
      if (child === spawned) child = null
      const fail = onFail
      onLine = null
      onFail = null
      fail?.(error)
    })
    spawned.stdin.on('error', () => {})
    child = spawned
    return true
  }

  return {
    /**
     * @param {string} wav the decoded window to transcribe
     * @returns {Promise<string>} one JSON reply line
     */
    request: (wav) =>
      new Promise((resolve, reject) => {
        queue = queue.then(async () => {
          if (retire !== null) clearTimeout(retire)
          retire = null
          if (child === null && !start()) {
            reject(new Error('the persistent transcriber is not built'))
            return
          }
          const active = child
          if (active === null || active.stdin === null) {
            reject(new Error('the persistent transcriber stopped'))
            return
          }
          const timer = setTimeout(() => {
            active.kill()
            reject(new Error('the transcriber did not answer'))
          }, 15000)
          onLine = (line) => {
            clearTimeout(timer)
            resolve(line)
          }
          onFail = (error) => {
            clearTimeout(timer)
            reject(error)
          }
          active.stdin.write(`${wav}\n`, (error) => {
            if (error !== undefined && error !== null) {
              clearTimeout(timer)
              reject(error)
            }
          })
        })
      }),

    /** Close the child, if one is up. */
    stop: () => {
      if (retire !== null) clearTimeout(retire)
      retire = null
      child?.kill()
    },
  }
}

/**
 * The voice port on this phone: whisper.cpp's install, its setup flow,
 * its persistent transcriber, and transcription over them.
 *
 * @param {{
 *   home: string,
 *   serveSrc?: string,
 *   runner?: StepRunner,
 *   env?: NodeJS.ProcessEnv,
 *   tmp?: string,
 *   idleMs?: number,
 * }} deps
 *   `home` the Termux home; `serveSrc` this repo's transcriber service
 *   source, so the setup builds it; `runner` stands in for processes in
 *   tests; `tmp` the parent of the recording and transcription scratch;
 *   `idleMs` how long the transcriber stays loaded after its last answer
 * @returns {{ paths: WhisperPaths, setup: ReturnType<typeof createVoiceSetup>,
 *   status(): { cli: boolean, model: boolean, ready: boolean },
 *   stop(): void,
 *   appendAudio(chunk: Buffer, start: boolean): Promise<void>,
 *   transcribeChunk(chunk?: number): Promise<{ text: string, chunks: number } | { error: string }>,
 * }}
 */
export const createVoicePort = ({
  home,
  serveSrc,
  runner = runWhisperStep,
  env = process.env,
  tmp = tmpdir(),
  idleMs,
}) => {
  const paths = whisperPaths(home)
  const voiceDir = join(tmp, 'pichat-voice')
  const pcmPath = join(voiceDir, 'recording.pcm')
  const setup = createVoiceSetup({
    paths,
    serveSrc,
    probe: {
      tools: () => Promise.resolve(toolsOnPath(env)),
      cloned: () => existsSync(paths.dir),
    },
  })
  const serve = createServeSession({ serve: paths.serve, args: ['-m', paths.model], idleMs })
  return {
    paths,
    setup,
    /**
     * @returns {{ cli: boolean, model: boolean, ready: boolean }}
     */
    status: () => whisperStatus(paths, existsSync),
    /**
     * Close the persistent transcriber, if one is up.
     */
    stop: () => serve.stop(),
    /**
     * Keep one chunk of the recording the shell streams in; a start
     * truncates whatever an earlier dictation left.
     *
     * @param {Buffer} chunk the raw pcm the shell just sent
     * @param {boolean} start whether this chunk begins a new recording
     * @returns {Promise<void>}
     */
    appendAudio: async (chunk, start) => {
      await mkdir(voiceDir, { recursive: true })
      if (start) await writeFile(pcmPath, chunk)
      else await appendFile(pcmPath, chunk)
    },
    /**
     * @param {number} chunk
     */
    transcribeChunk: (chunk = 0) =>
      transcribeChunkFile(
        { paths, runner, dir: voiceDir, pcm: pcmPath, serve: serve.request },
        chunk,
      ),
  }
}
