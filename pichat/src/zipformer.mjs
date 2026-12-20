/**
 * Voice input on the streaming zipformer (sherpa-onnx): a transducer a sixth
 * of Parakeet's CPU per pass and a fifth of its memory, so a dictation no
 * longer pins the phone at its thermal limit. This module holds the paths,
 * the setup plan (build tools → pinned download → transcriber build) and the
 * voice port over them; whisper.mjs supplies the shared machinery — the
 * window, the persistent session, the setup run — and Parakeet stays the
 * fallback when the zipformer cannot answer.
 */

import { existsSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createServeSession,
  createSetupRun,
  runWhisperStep,
  toolsOnPath,
  transcribeFile,
  whisperPaths,
} from './whisper.mjs'

/** @typedef {import('./whisper.mjs').WhisperStep} WhisperStep */
/** @typedef {import('./whisper.mjs').StepRunner} StepRunner */
/** @typedef {import('./whisper.mjs').WordTiming} WordTiming */

/**
 * @typedef {{
 *   dir: string, lib: string, include: string, model: string,
 *   models: string[], serve: string,
 * }} ZipformerPaths
 *   `models` the four files the transcriber loads, `serve` the transcriber
 *   this repo's setup builds
 */

/** The model tools/fetch-sherpa.sh downloads, by its upstream name. */
export const ZIPFORMER_MODEL = 'streaming-zipformer-en-2023-06-26'

/** Every tool the setup needs on PATH: curl for the download, clang for the build. */
const BUILD_TOOLS = ['clang', 'curl']

/**
 * Where tools/fetch-sherpa.sh puts sherpa-onnx and the model on this phone.
 *
 * @param {string} home the Termux home directory
 * @returns {ZipformerPaths}
 */
export const zipformerPaths = (home) => {
  const dir = join(home, 'sherpa-onnx')
  const model = join(dir, 'models', ZIPFORMER_MODEL)
  return {
    dir,
    lib: join(dir, 'lib'),
    include: join(dir, 'include'),
    model,
    models: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].map(
      (file) => join(model, file),
    ),
    serve: join(dir, 'bin', 'zipformer-serve'),
  }
}

/**
 * Whether the install can transcribe — in the voice port's shape: `cli` the
 * built transcriber, `model` the libraries and all four model files.
 *
 * @param {ZipformerPaths} paths
 * @param {(path: string) => boolean} exists probes the filesystem
 * @returns {{ cli: boolean, model: boolean, ready: boolean }}
 */
export const zipformerStatus = (paths, exists) => {
  const cli = exists(paths.serve)
  const model =
    exists(join(paths.lib, 'libsherpa-onnx-c-api.so')) && paths.models.every((file) => exists(file))
  return { cli, model, ready: cli && model }
}

/**
 * The clang++ arguments that build tools/zipformer-serve.cpp against the
 * install. onnxruntime is linked by name too, so the binary itself pins the
 * library the sherpa build was made against; no rpath, since Termux's clang
 * puts its own lib dir first regardless — `serveEnv` settles which loads.
 *
 * @param {ZipformerPaths} paths
 * @param {string} src the transcriber's source
 * @param {string} [out] where the binary goes; the install's bin unless given
 * @returns {string[]}
 */
export const serveBuildArgs = (paths, src, out = paths.serve) => [
  '-O2',
  '-std=c++17',
  '-Wall',
  '-Werror',
  '-I',
  paths.include,
  src,
  '-L',
  paths.lib,
  '-lsherpa-onnx-c-api',
  '-lonnxruntime',
  '-o',
  out,
]

/**
 * The environment the transcriber runs in: sherpa's lib dir on
 * LD_LIBRARY_PATH, ahead of the runpath, so Termux's own onnxruntime (another
 * version) cannot shadow the bundled one.
 *
 * @param {ZipformerPaths} paths
 * @param {NodeJS.ProcessEnv} env the environment to extend
 * @returns {NodeJS.ProcessEnv}
 */
export const serveEnv = (paths, env) => ({ ...env, LD_LIBRARY_PATH: paths.lib })

/**
 * The commands that set the zipformer up from where the phone is now: the
 * build tools only when some are missing; the download always (the script
 * verifies what is there and fetches only what is not); then the build.
 *
 * @param {ZipformerPaths} paths
 * @param {{ tools: string[], fetchScript: string, serveSrc?: string }} found
 *   tools on PATH, the pinned fetch script, and this repo's transcriber source
 * @returns {WhisperStep[]}
 */
export const zipformerSetupSteps = (paths, { tools, fetchScript, serveSrc }) => {
  /** @type {WhisperStep[]} */
  const steps = []
  if (BUILD_TOOLS.some((tool) => !tools.includes(tool))) {
    steps.push({
      label: 'Installing the build tools',
      command: 'pkg',
      args: ['install', '-y', ...BUILD_TOOLS],
    })
  }
  steps.push({
    label: 'Downloading sherpa-onnx and the zipformer model',
    command: 'bash',
    args: [fetchScript, paths.dir],
  })
  if (serveSrc !== undefined) {
    steps.push({
      label: 'Building the transcriber service',
      command: 'clang++',
      args: serveBuildArgs(paths, serveSrc),
    })
  }
  return steps
}

/**
 * The voice port on the zipformer: its install, its setup flow, its
 * persistent transcriber, and transcription over them — the same face as
 * whisper.mjs's `createVoicePort`. A pass the zipformer cannot answer falls
 * back to one parakeet-cli spawn, when whisper.cpp is installed.
 *
 * @param {{
 *   home: string,
 *   fetchScript: string,
 *   serveSrc?: string,
 *   runner?: StepRunner,
 *   env?: NodeJS.ProcessEnv,
 *   tmp?: string,
 * }} deps
 *   `home` the Termux home; `fetchScript` tools/fetch-sherpa.sh; `serveSrc`
 *   the transcriber source, so the setup builds it; `runner` stands in for
 *   processes in tests; `tmp` the parent of the recording and scratch
 * @returns {{ paths: ZipformerPaths, setup: ReturnType<typeof createSetupRun>,
 *   status(): { cli: boolean, model: boolean, ready: boolean },
 *   stop(): void,
 *   appendAudio(chunk: Buffer, start: boolean): Promise<void>,
 *   transcribe(from?: number): Promise<{ text: string, words: WordTiming[] } | { error: string }>,
 * }}
 */
export const createZipformerPort = ({
  home,
  fetchScript,
  serveSrc,
  runner = runWhisperStep,
  env = process.env,
  tmp = tmpdir(),
}) => {
  const paths = zipformerPaths(home)
  const voiceDir = join(tmp, 'pichat-voice')
  const pcmPath = join(voiceDir, 'recording.pcm')
  const setup = createSetupRun({
    runner,
    plan: () =>
      Promise.resolve(
        zipformerSetupSteps(paths, { tools: toolsOnPath(env, BUILD_TOOLS), fetchScript, serveSrc }),
      ),
  })
  const serve = createServeSession({
    serve: paths.serve,
    args: ['-m', paths.model],
    env: serveEnv(paths, env),
  })
  return {
    paths,
    setup,
    /**
     * @returns {{ cli: boolean, model: boolean, ready: boolean }}
     */
    status: () => zipformerStatus(paths, existsSync),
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
     * @param {number} from
     */
    transcribe: (from = 0) =>
      transcribeFile(
        { paths: whisperPaths(home), runner, dir: voiceDir, pcm: pcmPath, serve: serve.request },
        from,
      ),
  }
}
