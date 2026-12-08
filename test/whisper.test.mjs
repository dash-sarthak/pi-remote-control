import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  convertCommand,
  createVoicePort,
  createVoiceSetup,
  setupSteps,
  transcribeBuffer,
  transcriptText,
  transcribeCommand,
  whisperPaths,
  whisperStatus,
} from '../src/whisper.mjs'

const paths = whisperPaths('/home/user')

/**
 * A runner that records the steps it was asked to run and answers each
 * command from `answers` (falling back to success).
 *
 * @param {Record<string, { code: number, output: string, stdout?: string }>} [answers] keyed by command name
 */
const fakeRunner = (answers = {}) => {
  /** @type {Array<{ command: string, args: string[] }>} */
  const ran = []
  const run = (/** @type {import('../src/whisper.mjs').WhisperStep} */ step) => {
    ran.push({ command: step.command, args: step.args })
    const answer = answers[step.command] ?? { code: 0, output: '' }
    return Promise.resolve({ ...answer, stdout: answer.stdout ?? '' })
  }
  return { ran, run }
}

describe('the whisper install', () => {
  it('lives in whisper.cpp under the home directory', () => {
    assert.equal(paths.dir, '/home/user/whisper.cpp')
    assert.equal(paths.cli, '/home/user/whisper.cpp/build/bin/parakeet-cli')
    assert.equal(paths.model, '/home/user/whisper.cpp/models/ggml-parakeet-tdt-0.6b-v3-q8_0.bin')
  })

  it('is ready only when both the cli and the model are on disk', () => {
    const nothing = whisperStatus(paths, () => false)
    assert.deepEqual(nothing, { cli: false, model: false, ready: false })
    const onlyCli = whisperStatus(paths, (path) => path === paths.cli)
    assert.deepEqual(onlyCli, { cli: true, model: false, ready: false })
    const both = whisperStatus(paths, () => true)
    assert.deepEqual(both, { cli: true, model: true, ready: true })
  })
})

describe('the setup plan', () => {
  it('installs the build tools only when some are missing', () => {
    const [first] = setupSteps(paths, { tools: ['clang', 'cmake'], cloned: false })
    assert.equal(first?.command, 'pkg')
    assert.deepEqual(first?.args, ['install', '-y', 'git', 'clang', 'cmake', 'make'])
    const steps = setupSteps(paths, { tools: ['git', 'clang', 'cmake', 'make'], cloned: false })
    assert.notEqual(steps[0]?.command, 'pkg', 'all tools present: no pkg step')
  })

  it('clones only when the repo is not there yet', () => {
    const fresh = setupSteps(paths, { tools: ['git', 'clang', 'cmake', 'make'], cloned: false })
    const clone = fresh.find((step) => step.command === 'git')
    assert.deepEqual(clone?.args.slice(0, 2), ['clone', '--depth'])
    assert.equal(clone?.args.at(-1), paths.dir)
    const again = setupSteps(paths, { tools: ['git', 'clang', 'cmake', 'make'], cloned: true })
    assert.equal(
      again.find((step) => step.command === 'git'),
      undefined,
    )
  })

  it('always configures and builds just parakeet-cli', () => {
    const steps = setupSteps(paths, { tools: ['git', 'clang', 'cmake', 'make'], cloned: true })
    const configure = steps.find((step) => step.args[0] === '-B')
    assert.equal(configure?.command, 'cmake')
    assert.deepEqual(configure?.cwd, paths.dir)
    const build = steps.find((step) => step.args.includes('--target'))
    const at = build?.args.indexOf('--target') ?? -1
    assert.deepEqual(build?.args.slice(at, at + 2), ['--target', 'parakeet-cli'])
  })

  it('finishes by downloading the parakeet model from hugging face', () => {
    const steps = setupSteps(paths, { tools: ['git', 'clang', 'cmake', 'make'], cloned: true })
    const last = steps.at(-1)
    assert.equal(last?.command, 'curl')
    assert.deepEqual(last?.args, [
      '-fL',
      '-o',
      paths.model,
      'https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-q8_0.bin',
    ])
  })

  it('names every step for the progress log', () => {
    const steps = setupSteps(paths, { tools: [], cloned: false })
    for (const step of steps) assert.equal(typeof step.label, 'string')
    assert.ok(steps.length >= 4, 'tools, clone, configure, build, model')
  })
})

describe('a transcription', () => {
  it('converts any recording to the 16 kHz mono wav whisper wants', () => {
    const step = convertCommand('/tmp/in.webm', '/tmp/out.wav')
    assert.equal(step.command, 'ffmpeg')
    assert.deepEqual(step.args, [
      '-y',
      '-loglevel',
      'error',
      '-i',
      '/tmp/in.webm',
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      '/tmp/out.wav',
    ])
  })

  it('asks parakeet-cli for the model and the recording', () => {
    const step = transcribeCommand(paths, '/tmp/out.wav')
    assert.equal(step.command, paths.cli)
    assert.deepEqual(step.args, ['-m', paths.model, '-f', '/tmp/out.wav'])
  })

  it('reads the transcript as one line, dropping blanks and logs', () => {
    const output = [
      '',
      'whisper_print_timings:   total time =  2396.45 ms',
      '  dictate the next message  ',
      'and send it',
      '',
    ].join('\n')
    assert.equal(transcriptText(output), 'dictate the next message and send it')
  })

  it('comes back empty when whisper heard nothing', () => {
    assert.equal(transcriptText('\n [BLANK_AUDIO] \n'), '')
    assert.equal(transcriptText(''), '')
  })
})

describe('the setup run', () => {
  const probe = {
    tools: () => Promise.resolve(['git', 'clang', 'cmake', 'make']),
    cloned: () => false,
  }

  it('runs the planned steps in order, logging each by name', async () => {
    const { ran, run } = fakeRunner()
    const setup = createVoiceSetup({ paths, runner: run, probe })
    const done = await setup.start()
    assert.equal(done.ok, true)
    assert.deepEqual(
      ran.map((step) => step.command),
      ['git', 'cmake', 'cmake', 'curl'],
    )
    assert.deepEqual(setup.log(), [
      'Downloading whisper.cpp',
      'Configuring the build',
      'Building parakeet-cli',
      'Downloading the Parakeet model',
      'Voice input is ready.',
    ])
  })

  it('stops at the first step that fails and says so', async () => {
    const { run } = fakeRunner({ git: { code: 1, output: 'fatal: no network' } })
    const setup = createVoiceSetup({ paths, runner: run, probe })
    const done = await setup.start()
    assert.equal(done.ok, false)
    assert.match(done.error ?? '', /Downloading whisper\.cpp/)
    assert.match(setup.log().at(-1) ?? '', /failed/i)
  })

  it('runs only once at a time: a second start joins the first', async () => {
    let release = /** @type {() => void} */ (() => {})
    const gate = new Promise((resolve) => {
      release = () => resolve({ code: 0, output: '' })
    })
    const setup = createVoiceSetup({ paths, runner: () => gate, probe })
    const first = setup.start()
    const second = setup.start()
    assert.equal(setup.running(), true)
    release()
    assert.equal((await first).ok, true)
    assert.equal((await second).ok, true, 'same run, same outcome')
    assert.equal(setup.running(), false)
  })

  it('can be run again after a failure', async () => {
    const { run } = fakeRunner({ git: { code: 1, output: 'boom' } })
    const setup = createVoiceSetup({ paths, runner: run, probe })
    assert.equal((await setup.start()).ok, false)
    assert.equal(setup.running(), false, 'free to try again')
  })
})

describe('transcribing a recording', () => {
  const dir = join(tmpdir(), 'pichat-whisper-spec')

  it('converts, transcribes, and cleans up its temp files', async () => {
    const { ran, run } = fakeRunner({
      [paths.cli]: { code: 0, output: '', stdout: '\n hello there\n' },
    })
    const found = await transcribeBuffer({ paths, runner: run, dir }, Buffer.from('RIFF….webm'))
    assert.deepEqual(found, { text: 'hello there' })
    assert.deepEqual(
      ran.map((step) => step.command),
      ['ffmpeg', paths.cli],
    )
    assert.deepEqual(readdirSync(dir), [], 'nothing left behind')
  })

  it("transcribes from stdout alone: whisper's logs stay out of the text", async () => {
    const logs = [
      'whisper_init_from_file_with_params_no_state: loading model',
      'system_info: n_threads = 4 / 8',
      "main: processing 'recording.wav' (176000 samples, 11.0 sec)",
    ].join('\n')
    const { run } = fakeRunner({
      [paths.cli]: { code: 0, output: logs, stdout: ' just the words ' },
    })
    const found = await transcribeBuffer({ paths, runner: run, dir }, Buffer.from('audio'))
    assert.deepEqual(found, { text: 'just the words' })
  })

  it('answers with the error when the conversion fails', async () => {
    const { run } = fakeRunner({ ffmpeg: { code: 1, output: 'Invalid data' } })
    const found = await transcribeBuffer({ paths, runner: run, dir }, Buffer.from('junk'))
    assert.match('error' in found ? found.error : '', /could not read the recording/i)
    assert.deepEqual(readdirSync(dir), [], 'nothing left behind')
  })
})

describe('the voice port', () => {
  const home = join(tmpdir(), 'pichat-voice-home')
  const real = whisperPaths(home)

  it('reads its status from the filesystem every time', async () => {
    const port = createVoicePort({ home })
    assert.deepEqual(port.status(), { cli: false, model: false, ready: false })
    mkdirSync(join(real.dir, 'build', 'bin'), { recursive: true })
    mkdirSync(join(real.dir, 'models'), { recursive: true })
    writeFileSync(real.cli, '')
    writeFileSync(real.model, '')
    assert.deepEqual(port.status(), { cli: true, model: true, ready: true })
    rmSync(real.dir, { recursive: true, force: true })
  })
})
