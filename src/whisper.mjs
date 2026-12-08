/**
 * Voice input: whisper.cpp in Termux turns a recording from the app into
 * text for the composer. This module holds the paths, the setup plan
 * (build tools → clone → build → model) and the two transcription
 * commands as pure data; `main.mjs` wires them to real processes.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
 * The ffmpeg command turning any recording the WebView makes (opus,
 * aac, …) into the 16 kHz mono wav whisper wants.
 *
 * @param {string} input the uploaded recording
 * @param {string} wav the wav to write
 * @returns {WhisperStep}
 */
export const convertCommand = (input, wav, from = 0) => ({
  label: 'Converting the recording',
  command: 'ffmpeg',
  args: [
    '-y',
    '-loglevel',
    'error',
    ...(from > 0 ? ['-ss', from.toFixed(3)] : []),
    '-i',
    input,
    '-ar',
    '16000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    wav,
  ],
})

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
 * @param {{ paths: WhisperPaths, runner?: StepRunner, probe: WhisperProbe, serveSrc?: string }} deps
 *   `serveSrc` compiles this repo's persistent transcriber into the build
 */
export const createVoiceSetup = ({ paths, runner = runWhisperStep, probe, serveSrc }) => {
  /** @type {string[]} */
  let lines = []
  /** @type {Promise<{ ok: boolean, error?: string }> | null} */
  let current = null
  const begin = async () => {
    lines = []
    const steps = setupSteps(paths, {
      tools: await probe.tools(),
      cloned: probe.cloned(),
      serveSrc,
    })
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
 * Turn one uploaded recording into text: saved to a fresh temp dir,
 * converted to wav, transcribed, then removed whatever happened.
 *
 * @param {{ paths: WhisperPaths, runner?: StepRunner, dir: string }} deps
 *   `dir` the parent for the temp dir (created when missing)
 * @param {Buffer} audio the recording as posted
 * @returns {Promise<{ text: string } | { error: string }>}
 */
/**
 * Transcribe a recording, or one window of it: `from` names where the
 * window starts, in seconds, so a live pass decodes only what is not
 * committed yet and stays cheap however long the dictation runs. The
 * words come back timed from the window's start.
 *
 * @param {{ paths: WhisperPaths, runner?: StepRunner, dir: string, serve?: (wav: string) => Promise<string> }} deps
 *   `serve`, when given, transcribes through the persistent transcriber
 *   — a failing serve falls back to one cli spawn
 * @param {Buffer} audio the recording as posted
 * @param {number} from window start in seconds; 0 transcribes it all
 * @returns {Promise<{ text: string, words: WordTiming[] } | { error: string }>}
 */
export const transcribeBuffer = async (
  { paths, runner = runWhisperStep, dir, serve },
  audio,
  from = 0,
) => {
  await mkdir(dir, { recursive: true })
  const work = await mkdtemp(join(dir, 'voice-'))
  try {
    const input = join(work, 'recording')
    const wav = join(work, 'recording.wav')
    await writeFile(input, audio)
    const converted = await runner(convertCommand(input, wav, from))
    if (converted.code !== 0) {
      return { error: `ffmpeg could not read the recording: ${converted.output.trim()}` }
    }
    if (serve !== undefined) {
      try {
        const reply = /** @type {{ error?: string, text?: string, words?: WordTiming[] }} */ (
          JSON.parse(await serve(wav))
        )
        if (typeof reply.error === 'string') return { error: reply.error }
        return { text: reply.text ?? '', words: reply.words ?? [] }
      } catch {
        // the persistent transcriber failed — one per-pass spawn answers instead
      }
    }
    const heard = await runner(transcribeCommand(paths, wav))
    if (heard.code !== 0) {
      return { error: `transcription failed: ${heard.output.trim()}` }
    }
    return { text: transcriptText(heard.stdout), words: parakeetWords(heard.stderr) }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/**
 * The build tools on this phone's PATH.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {string[]}
 */
const toolsOnPath = (env) =>
  BUILD_TOOLS.filter((tool) =>
    (env.PATH ?? '').split(delimiter).some((dir) => dir !== '' && existsSync(join(dir, tool))),
  )

/**
 * The server's voice port: the real whisper.cpp under `home`, probed on
 * every call so an install the user finishes by hand counts too.
 *
 * @param {{ home: string, env?: NodeJS.ProcessEnv, tmp?: string }} deps
 */
/**
 * The persistent transcriber session: the serve binary loads the model
 * once and answers one wav path per line, one JSON reply per line. A
 * request queues behind the previous one — the model context is single —
 * and a stuck child is killed so a later pass can start a fresh one.
 *
 * @param {{ serve: string, model: string }} paths the serve binary and model
 * @returns {{ request(path: string): Promise<string>, stop(): void }}
 */
const createServeSession = ({ serve, model }) => {
  let child = /** @type {import('node:child_process').ChildProcess | null} */ (null)
  let queue = Promise.resolve()
  /** @type {((line: string) => void) | null} */
  let onLine = null
  let buffer = ''

  const start = () => {
    if (!existsSync(serve)) return false
    const spawned = spawn(serve, ['-m', model], { stdio: ['pipe', 'pipe', 'ignore'] })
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
        settle?.(replyLine)
      }
    })
    spawned.on('exit', () => {
      child = null
      const settle = onLine
      onLine = null
      settle?.('{"error":"the transcriber stopped"}')
    })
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
          active.stdin.write(`${wav}\n`, (error) => {
            if (error !== undefined && error !== null) {
              clearTimeout(timer)
              reject(error)
            }
          })
        })
      }),

    /** Close the child, if one is up. */
    stop: () => child?.kill(),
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
 * }} deps
 *   `home` the Termux home; `serveSrc` this repo's transcriber service
 *   source, so the setup builds it; `runner` stands in for processes in
 *   tests; `tmp` the parent of the transcription scratch directory
 * @returns {{ paths: WhisperPaths, setup: ReturnType<typeof createVoiceSetup>,
 *   status(): { cli: boolean, model: boolean, ready: boolean },
 *   stop(): void,
 *   transcribe(audio: Buffer, from?: number): Promise<{ text: string, words: WordTiming[] } | { error: string }>,
 * }}
 */
export const createVoicePort = ({
  home,
  serveSrc,
  runner = runWhisperStep,
  env = process.env,
  tmp = tmpdir(),
}) => {
  const paths = whisperPaths(home)
  const setup = createVoiceSetup({
    paths,
    serveSrc,
    probe: {
      tools: () => Promise.resolve(toolsOnPath(env)),
      cloned: () => existsSync(paths.dir),
    },
  })
  const serve = createServeSession({ serve: paths.serve, model: paths.model })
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
     * @param {Buffer} audio
     * @param {number} from
     */
    transcribe: (audio, from = 0) =>
      transcribeBuffer(
        { paths, runner, dir: join(tmp, 'pichat-voice'), serve: serve.request },
        audio,
        from,
      ),
  }
}
