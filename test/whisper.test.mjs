import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  createVoicePort,
  createVoiceSetup,
  parakeetWords,
  recordingMs,
  planChunks,
  squeezeSilence,
  transcribeChunkFile,
  setupSteps,
  transcribeCommand,
  transcribeFile,
  transcriptText,
  wavWindow,
  whisperPaths,
  whisperStatus,
} from '../src/whisper.mjs'

const paths = whisperPaths('/home/user')

/**
 * A runner that records the steps it was asked to run and answers each
 * command from `answers` (falling back to success).
 *
 * @param {Record<string, { code: number, output: string, stdout?: string, stderr?: string }>} [answers] keyed by command name
 */
const fakeRunner = (answers = {}) => {
  /** @type {Array<{ command: string, args: string[] }>} */
  const ran = []
  const run = (/** @type {import('../src/whisper.mjs').WhisperStep} */ step) => {
    ran.push({ command: step.command, args: step.args })
    const answer = answers[step.command] ?? { code: 0, output: '' }
    return Promise.resolve({ ...answer, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' })
  }
  return { ran, run }
}

describe('the whisper install', () => {
  it('lives in whisper.cpp under the home directory', () => {
    assert.equal(paths.dir, '/home/user/whisper.cpp')
    assert.equal(paths.cli, '/home/user/whisper.cpp/build/bin/parakeet-cli')
    assert.equal(paths.serve, '/home/user/whisper.cpp/build/bin/parakeet-serve')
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

  it('compiles the persistent transcriber from this repo, after the build', () => {
    const steps = setupSteps(paths, {
      tools: ['git', 'clang', 'cmake', 'make'],
      cloned: true,
      serveSrc: '/home/user/projects/pichat/tools/parakeet-serve.cpp',
    })
    const compile = steps.find((step) => step.command === 'clang++')
    assert.match(compile?.args.join(' ') ?? '', /parakeet-serve\.cpp/)
    assert.match(compile?.args.join(' ') ?? '', /-o build\/bin\/parakeet-serve/)
    const build = steps.findIndex((step) => step.args.includes('--target'))
    const compileAt = steps.findIndex((step) => step.command === 'clang++')
    const model = steps.findIndex((step) => step.command === 'curl')
    assert.ok(build < compileAt && compileAt < model, 'compile sits between build and model')
  })

  it('skips the transcriber service when no source is offered', () => {
    const steps = setupSteps(paths, { tools: ['git', 'clang', 'cmake', 'make'], cloned: true })
    assert.equal(
      steps.some((step) => step.command === 'clang++'),
      false,
    )
  })

  it('names every step for the progress log', () => {
    const steps = setupSteps(paths, { tools: [], cloned: false })
    for (const step of steps) assert.equal(typeof step.label, 'string')
    assert.ok(steps.length >= 4, 'tools, clone, configure, build, model')
  })
})

describe('a transcription', () => {
  it('wraps raw pcm into a wav the transcriber reads', () => {
    const pcm = Buffer.alloc(32000, 7) // one second, mono 16-bit at 16 kHz
    const wav = wavWindow(pcm, 0)
    assert.equal(wav.slice(0, 4).toString('ascii'), 'RIFF')
    assert.equal(wav.slice(8, 12).toString('ascii'), 'WAVE')
    assert.equal(wav.readUInt32LE(24), 16000, 'sample rate')
    assert.equal(wav.readUInt16LE(22), 1, 'mono')
    assert.equal(wav.readUInt16LE(34), 16, 'sixteen-bit samples')
    assert.equal(wav.length, 44 + pcm.length)
    assert.equal(wav.readUInt32LE(40), pcm.length, 'the data chunk size')
  })

  it('windows the pcm from where the pass asked, in milliseconds', () => {
    const pcm = Buffer.alloc(64000, 7) // two seconds
    const wav = wavWindow(pcm, 1000)
    assert.equal(wav.length, 44 + 32000, 'the window drops the first second')
    assert.equal(wav.readUInt32LE(40), 32000, 'the data chunk size follows')
  })

  it('asks parakeet-cli for the model, timings, and the recording', () => {
    const step = transcribeCommand(paths, '/tmp/out.wav')
    assert.equal(step.command, paths.cli)
    assert.deepEqual(step.args, ['-m', paths.model, '-ps', '-f', '/tmp/out.wav'])
  })

  it('reads word timings from the transcriber stderr tokens', () => {
    const stderr = [
      'Segments (1):',
      'Segment 0: [0 -> 1101] "And so, my Americans."',
      '  [ 0] id= 1976 frame=  3 dur_idx= 4 dur_val= 4 p=0.9995 plog=-0.0005 t0=  24 t1=  56 word_start=true "▁And"',
      '  [ 1] id=  547 frame=  7 dur_idx= 4 dur_val= 4 p=0.9999 plog=-0.0001 t0=  56 t1=  88 word_start=true "▁so"',
      '  [ 2] id= 7877 frame= 11 dur_idx= 2 dur_val= 2 p=0.8526 plog=-0.1595 t0=  88 t1=  88 word_start=false ","',
      '  [ 3] id= 1103 frame= 13 dur_idx= 3 dur_val= 3 p=0.9996 plog=-0.0004 t0= 104 t1= 128 word_start=true "▁my"',
      '  [ 4] id=  3213 frame= 22 dur_idx= 4 dur_val= 4 p=0.9999 plog=-0.0001 t0= 176 t1= 208 word_start=true "▁Amer"',
      '  [ 5] id=   404 frame= 26 dur_idx= 4 dur_val= 4 p=1.0000 plog=-0.0000 t0= 208 t1= 240 word_start=false "ic"',
      '  [ 6] id=   667 frame= 30 dur_idx= 4 dur_val= 4 p=1.0000 plog=-0.0000 t0= 240 t1= 272 word_start=false "ans"',
    ].join('\n')
    assert.deepEqual(parakeetWords(stderr), [
      { word: 'And', endMs: 560 },
      { word: 'so,', endMs: 880 },
      { word: 'my', endMs: 1280 },
      { word: 'Americans', endMs: 2720 },
    ])
  })

  it('comes back with no timings when the transcriber printed none', () => {
    assert.deepEqual(parakeetWords('parakeet_decode: starting decode with n_frames=138'), [])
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

/**
 * Raw pcm for a spec: `speech` a loud square wave, `hush` room noise —
 * the levels a phone mic reports for talking and for a quiet room.
 *
 * @param {Array<['speech' | 'hush', number]>} parts kinds and lengths in milliseconds
 * @returns {Buffer}
 */
const pcmOf = (parts) =>
  Buffer.concat(
    parts.map(([kind, ms]) => {
      const samples = ms * 16
      const buffer = Buffer.alloc(samples * 2)
      const amplitude = kind === 'speech' ? 6000 : 120
      for (let at = 0; at < samples; at++) {
        buffer.writeInt16LE(at % 2 === 0 ? amplitude : -amplitude, at * 2)
      }
      return buffer
    }),
  )

describe('chunking the recording for decode', () => {
  it('groups spans into chunks no longer than the target', () => {
    const chunks = planChunks(
      [
        { fromMs: 0, toMs: 10000 },
        { fromMs: 12000, toMs: 22000 },
        { fromMs: 24000, toMs: 28000 },
      ],
      30000,
    )
    assert.deepEqual(chunks, [{ fromMs: 0, toMs: 28000 }])
  })

  it('opens a new chunk at a pause rather than crossing it', () => {
    const chunks = planChunks(
      [
        { fromMs: 0, toMs: 20000 },
        { fromMs: 25000, toMs: 45000 },
      ],
      30000,
    )
    assert.deepEqual(chunks, [
      { fromMs: 0, toMs: 20000 },
      { fromMs: 25000, toMs: 45000 },
    ])
  })

  it('splits a span longer than the target at even marks', () => {
    const chunks = planChunks([{ fromMs: 0, toMs: 75000 }], 30000)
    assert.deepEqual(chunks, [
      { fromMs: 0, toMs: 30000 },
      { fromMs: 30000, toMs: 60000 },
      { fromMs: 60000, toMs: 75000 },
    ])
  })

  it('plans nothing when nothing was kept', () => {
    assert.deepEqual(planChunks([], 30000), [])
  })
})

describe('capping the silence in a window', () => {
  it('leaves speech with only short pauses as it is', () => {
    const pcm = pcmOf([
      ['speech', 1000],
      ['hush', 300],
      ['speech', 1000],
    ])
    const squeezed = squeezeSilence(pcm)
    assert.equal(squeezed.pcm.length, pcm.length)
    assert.deepEqual(squeezed.kept, [{ fromMs: 0, toMs: 2300 }])
  })

  it('caps a very long pause at two seconds, so the model never hears unbroken silence', () => {
    const squeezed = squeezeSilence(
      pcmOf([
        ['speech', 1000],
        ['hush', 15000],
        ['speech', 1000],
      ]),
    )
    assert.deepEqual(squeezed.kept, [
      { fromMs: 0, toMs: 2000 },
      { fromMs: 15000, toMs: 17000 },
    ])
    assert.equal(squeezed.pcm.length, 4000 * 32)
  })

  it('keeps a sentence-sized pause at its true length, so the model can hear how big it was', () => {
    const pcm = pcmOf([
      ['speech', 1000],
      ['hush', 900],
      ['speech', 1000],
    ])
    const squeezed = squeezeSilence(pcm)
    assert.deepEqual(squeezed.kept, [{ fromMs: 0, toMs: 2900 }])
    assert.equal(squeezed.pcm.length, pcm.length)
  })

  it('trims a long silence at either end of the window', () => {
    const squeezed = squeezeSilence(
      pcmOf([
        ['hush', 3000],
        ['speech', 1000],
        ['hush', 4000],
      ]),
    )
    assert.deepEqual(squeezed.kept, [{ fromMs: 2800, toMs: 4200 }])
  })

  it('keeps nothing when the window is all room noise', () => {
    const squeezed = squeezeSilence(pcmOf([['hush', 8000]]))
    assert.deepEqual(squeezed.kept, [])
    assert.equal(squeezed.pcm.length, 0)
  })

  it('maps a time in the squeezed audio back to the window it came from', () => {
    const kept = [
      { fromMs: 0, toMs: 1200 },
      { fromMs: 15800, toMs: 17000 },
    ]
    assert.equal(recordingMs(kept, 600), 600)
    assert.equal(recordingMs(kept, 1500), 16100)
    assert.equal(recordingMs(kept, 2500), 17100, 'a time just past the end extends the last span')
  })
})

describe('decoding the recording in chunks', () => {
  const dir = join(tmpdir(), 'pichat-whisper-chunks')

  const recording = (/** @type {Array<['speech' | 'hush', number]>} */ parts) => {
    const pcmPath = join(dir, 'recording.pcm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(pcmPath, pcmOf(parts))
    return pcmPath
  }

  it('answers chunk zero with its text and the chunk total', async () => {
    const pcmPath = recording([
      ['speech', 10000],
      ['hush', 1500],
      ['speech', 10000],
    ])
    const found = await transcribeChunkFile(
      {
        paths,
        runner: fakeRunner().run,
        dir,
        pcm: pcmPath,
        serve: () => Promise.resolve('{"text":"hello there","words":[]}'),
      },
      0,
    )
    assert.deepEqual(found, { text: 'hello there', chunks: 1 })
  })

  it('decodes a later chunk over just its own audio', async () => {
    const pcmPath = recording([
      ['speech', 20000],
      ['hush', 12000],
      ['speech', 20000],
    ])
    /** @type {number | null} */
    let servedBytes = null
    const found = await transcribeChunkFile(
      {
        paths,
        runner: fakeRunner().run,
        dir,
        pcm: pcmPath,
        serve: (wav) => {
          servedBytes = readFileSync(wav).length
          return Promise.resolve('{"text":"the rest","words":[]}')
        },
      },
      1,
    )
    assert.deepEqual(found, { text: 'the rest', chunks: 2 })
    assert.equal(servedBytes, 44 + 21000 * 32)
  })

  it('answers nothing when the recording is all room noise', async () => {
    const pcmPath = recording([['hush', 5000]])
    const found = await transcribeChunkFile(
      {
        paths,
        runner: fakeRunner().run,
        dir,
        pcm: pcmPath,
        serve: () => Promise.resolve('{"text":"x","words":[]}'),
      },
      0,
    )
    assert.deepEqual(found, { text: '', chunks: 0 })
  })

  it('answers an error for a chunk past the end', async () => {
    const pcmPath = recording([['speech', 3000]])
    const found = await transcribeChunkFile(
      {
        paths,
        runner: fakeRunner().run,
        dir,
        pcm: pcmPath,
        serve: () => Promise.resolve('{"text":"x","words":[]}'),
      },
      4,
    )
    assert.equal('error' in found, true)
  })
})

describe('transcribing a recording', () => {
  const dir = join(tmpdir(), 'pichat-whisper-spec')
  const tokens = [
    '  [ 0] id= 1976 frame=  3 dur_idx= 4 dur_val= 4 p=1.0000 plog=-0.0 t0=   0 t1=  60 word_start=true "▁hello"',
    '  [ 1] id=  547 frame=  7 dur_idx= 4 dur_val= 4 p=1.0000 plog=-0.0 t0=  60 t1= 110 word_start=true "▁there"',
  ].join('\n')

  it('transcribes the held recording, cleaning up its temp files', async () => {
    const pcmPath = join(dir, 'recording.pcm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(pcmPath, Buffer.alloc(32000, 7))
    const { ran, run } = fakeRunner({
      [paths.cli]: { code: 0, output: '', stdout: '\n hello there\n', stderr: tokens },
    })
    const found = await transcribeFile({ paths, runner: run, dir, pcm: pcmPath, serve: null }, 0)
    assert.deepEqual(found, {
      text: 'hello there',
      words: [
        { word: 'hello', endMs: 600 },
        { word: 'there', endMs: 1100 },
      ],
    })
    assert.deepEqual(
      ran.map((step) => step.command),
      [paths.cli],
      'no ffmpeg — the pcm is already the wav the transcriber wants',
    )
    assert.deepEqual(readdirSync(dir), ['recording.pcm'], 'nothing left behind')
  })

  it("transcribes from stdout alone: the transcriber's logs stay out of the text", async () => {
    const pcmPath = join(dir, 'recording.pcm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(pcmPath, Buffer.alloc(3200, 7))
    const logs = ['parakeet_decode: starting decode with n_frames=138'].join('\n')
    const { run } = fakeRunner({
      [paths.cli]: { code: 0, output: logs, stdout: ' just the words ' },
    })
    const found = await transcribeFile({ paths, runner: run, dir, pcm: pcmPath, serve: null }, 0)
    assert.equal('error' in found ? found.error : found.text, 'just the words')
  })

  it('hands the window to the persistent transcriber when it is up', async () => {
    const pcmPath = join(dir, 'recording.pcm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(pcmPath, Buffer.alloc(32000, 7))
    /** @type {string[]} */
    const asked = []
    const serve = (/** @type {string} */ wav) => {
      asked.push(wav)
      return Promise.resolve('{"text":"warm words","words":[]}')
    }
    const { ran, run } = fakeRunner({
      [paths.cli]: { code: 0, output: '', stdout: 'cli words' },
    })
    const found = await transcribeFile({ paths, runner: run, dir, pcm: pcmPath, serve }, 500)
    assert.deepEqual(found, { text: 'warm words', words: [] })
    assert.equal(asked.length, 1)
    assert.equal(ran.length, 0, 'the cli never spawns while the service is up')
    const asked0 = asked[0]
    if (asked0 !== undefined) {
      rmSync(join(dir, /** @type {string} */ (asked0.split('/').at(-1))), { force: true })
    }
  })

  it('skips the model when the window is all room noise', async () => {
    const pcmPath = join(dir, 'recording.pcm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(pcmPath, pcmOf([['hush', 6000]]))
    const { ran, run } = fakeRunner()
    const found = await transcribeFile({ paths, runner: run, dir, pcm: pcmPath, serve: null }, 0)
    assert.deepEqual(found, { text: '', words: [] })
    assert.equal(ran.length, 0)
  })

  it('times the words in the window as recorded, pauses and all', async () => {
    const pcmPath = join(dir, 'recording.pcm')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      pcmPath,
      pcmOf([
        ['speech', 1000],
        ['hush', 15000],
        ['speech', 1000],
      ]),
    )
    const serve = () =>
      Promise.resolve(
        '{"text":"one two","words":[{"word":"one","endMs":900},{"word":"two","endMs":2100}]}',
      )
    const found = await transcribeFile(
      { paths, runner: fakeRunner().run, dir, pcm: pcmPath, serve },
      0,
    )
    assert.deepEqual(found, {
      text: 'one two',
      words: [
        { word: 'one', endMs: 900 },
        { word: 'two', endMs: 15100 },
      ],
    })
  })

  it('answers with the error when no recording was kept', async () => {
    const found = await transcribeFile(
      { paths, runner: fakeRunner().run, dir, pcm: join(dir, 'missing.pcm'), serve: null },
      0,
    )
    assert.match('error' in found ? found.error : '', /no recording/i)
  })
})

describe('the persistent transcriber', () => {
  it('answers a transcription, and one process serves pass after pass', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-serve-spec'))
    const bin = join(home, 'whisper.cpp', 'build', 'bin')
    mkdirSync(bin, { recursive: true })
    const marker = join(home, 'boots')
    writeFileSync(
      join(bin, 'parakeet-serve'),
      `#!/bin/sh\necho boot >> ${marker}\nwhile read line; do echo '{"text":"warm words","words":[{"word":"warm","endMs":400}]}'; done\n`,
      { mode: 0o755 },
    )
    const { ran, run } = fakeRunner({
      [join(home, 'whisper.cpp', 'build', 'bin', 'parakeet-cli')]: {
        code: 0,
        output: '',
        stdout: 'cli words',
      },
    })
    const port = createVoicePort({ home, runner: run, tmp: home })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    const first = await port.transcribeChunk(0)
    const second = await port.transcribeChunk(0)
    port.stop()
    assert.equal('error' in first ? first.error : first.text, 'warm words')
    assert.equal('error' in second ? second.error : second.text, 'warm words')
    assert.equal(readFileSync(marker, 'utf8'), 'boot\n', 'one process, two answers')
    assert.deepEqual(
      ran.map((step) => step.command),
      [],
      'no cli spawn while the service is up',
    )
    rmSync(home, { recursive: true, force: true })
  })

  it('falls back to one transcriber spawn per pass when no service is built', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-noserve-spec'))
    const cli = join(home, 'whisper.cpp', 'build', 'bin', 'parakeet-cli')
    const { ran, run } = fakeRunner({
      [cli]: { code: 0, output: '', stdout: 'cli words' },
    })
    const port = createVoicePort({ home, runner: run, tmp: home })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    const found = await port.transcribeChunk(0)
    port.stop()
    assert.equal('error' in found ? found.error : found.text, 'cli words')
    assert.deepEqual(
      ran.map((step) => step.command),
      [cli],
    )
    rmSync(home, { recursive: true, force: true })
  })
})

describe('a persistent transcriber that cannot start', () => {
  it('falls back to the cli instead of taking the server down', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-badserve-spec'))
    const bin = join(home, 'whisper.cpp', 'build', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'parakeet-serve'), 'not a program', { mode: 0o644 })
    const cli = join(bin, 'parakeet-cli')
    const { ran, run } = fakeRunner({ [cli]: { code: 0, output: '', stdout: 'cli words' } })
    const port = createVoicePort({ home, runner: run, tmp: home })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    const found = await port.transcribeChunk(0)
    port.stop()
    assert.equal('error' in found ? found.error : found.text, 'cli words')
    assert.deepEqual(
      ran.map((step) => step.command),
      [cli],
    )
    rmSync(home, { recursive: true, force: true })
  })
})

describe('retiring the transcriber when it goes idle', () => {
  /** A phone whose transcriber marks every boot, for retirement specs. */
  const bootedHome = () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-retire-spec'))
    const bin = join(home, 'whisper.cpp', 'build', 'bin')
    mkdirSync(bin, { recursive: true })
    const marker = join(home, 'boots')
    writeFileSync(
      join(bin, 'parakeet-serve'),
      `#!/bin/sh\necho boot >> ${marker}\nwhile read line; do echo '{"text":"warm words","words":[]}'; done\n`,
      { mode: 0o755 },
    )
    return { home, marker }
  }

  it('boots a fresh process when a request comes out of retirement', async () => {
    const { home, marker } = bootedHome()
    const port = createVoicePort({ home, runner: fakeRunner().run, tmp: home, idleMs: 50 })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    await port.transcribeChunk(0)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await port.transcribeChunk(0)
    port.stop()
    assert.equal(
      readFileSync(marker, 'utf8'),
      'boot\nboot\n',
      'the retired transcriber boots again',
    )
    rmSync(home, { recursive: true, force: true })
  })

  it('keeps one process across back-to-back chunks', async () => {
    const { home, marker } = bootedHome()
    const port = createVoicePort({ home, runner: fakeRunner().run, tmp: home, idleMs: 500 })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    await port.transcribeChunk(0)
    await port.transcribeChunk(0)
    port.stop()
    assert.equal(readFileSync(marker, 'utf8'), 'boot\n', 'no re-boot while the chunks keep coming')
    rmSync(home, { recursive: true, force: true })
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

  it('keeps the recording the shell streams in, appending until a new one starts', async () => {
    const port = createVoicePort({ home, tmp: real.dir })
    await port.appendAudio(Buffer.from([1, 2, 3]), true)
    await port.appendAudio(Buffer.from([4, 5]), false)
    const pcm = join(real.dir, 'pichat-voice', 'recording.pcm')
    assert.deepEqual(readFileSync(pcm), Buffer.from([1, 2, 3, 4, 5]))
    await port.appendAudio(Buffer.from([9]), true)
    assert.deepEqual(readFileSync(pcm), Buffer.from([9]), 'a start truncates')
    rmSync(real.dir, { recursive: true, force: true })
  })
})
