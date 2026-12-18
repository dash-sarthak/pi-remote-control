import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  createZipformerPort,
  serveBuildArgs,
  serveEnv,
  zipformerPaths,
  zipformerSetupSteps,
  zipformerStatus,
} from '../src/zipformer.mjs'

const paths = zipformerPaths('/home/user')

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

/**
 * Lays down every file a finished install has, empty.
 *
 * @param {ReturnType<typeof zipformerPaths>} at
 */
const install = (at) => {
  for (const file of [...at.models, at.serve, join(at.lib, 'libsherpa-onnx-c-api.so')]) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '')
  }
}

describe('the zipformer install', () => {
  it('lives in sherpa-onnx under the home directory, as tools/fetch-sherpa.sh lays it out', () => {
    assert.equal(paths.dir, '/home/user/sherpa-onnx')
    assert.equal(paths.lib, '/home/user/sherpa-onnx/lib')
    assert.equal(paths.include, '/home/user/sherpa-onnx/include')
    assert.equal(paths.model, '/home/user/sherpa-onnx/models/streaming-zipformer-en-2023-06-26')
    assert.equal(paths.serve, '/home/user/sherpa-onnx/bin/zipformer-serve')
    assert.deepEqual(
      paths.models.map((file) => file.slice(paths.model.length + 1)),
      ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
    )
  })

  it('is ready only when the transcriber is built and the libraries and all four model files are there', () => {
    assert.deepEqual(
      zipformerStatus(paths, () => false),
      {
        cli: false,
        model: false,
        ready: false,
      },
    )
    const noServe = zipformerStatus(paths, (path) => path !== paths.serve)
    assert.deepEqual(noServe, { cli: false, model: true, ready: false })
    const noTokens = zipformerStatus(paths, (path) => !path.endsWith('tokens.txt'))
    assert.deepEqual(noTokens, { cli: true, model: false, ready: false })
    const noLibs = zipformerStatus(paths, (path) => !path.startsWith(paths.lib))
    assert.equal(noLibs.ready, false)
    assert.deepEqual(
      zipformerStatus(paths, () => true),
      { cli: true, model: true, ready: true },
    )
  })
})

describe('the zipformer setup plan', () => {
  const found = { tools: ['clang', 'curl'], fetchScript: '/repo/tools/fetch-sherpa.sh' }

  it('installs the build tools only when some are missing', () => {
    const [first] = zipformerSetupSteps(paths, { ...found, tools: ['curl'] })
    assert.deepEqual(first, {
      label: 'Installing the build tools',
      command: 'pkg',
      args: ['install', '-y', 'clang', 'curl'],
    })
    const steps = zipformerSetupSteps(paths, found)
    assert.ok(steps.every((step) => step.command !== 'pkg'))
  })

  it('downloads through the pinned fetch script into the install, then builds the transcriber', () => {
    const steps = zipformerSetupSteps(paths, {
      ...found,
      serveSrc: '/repo/tools/zipformer-serve.cpp',
    })
    assert.deepEqual(
      steps.map((step) => step.label),
      ['Downloading sherpa-onnx and the zipformer model', 'Building the transcriber service'],
    )
    assert.deepEqual(steps[0], {
      label: 'Downloading sherpa-onnx and the zipformer model',
      command: 'bash',
      args: ['/repo/tools/fetch-sherpa.sh', paths.dir],
    })
    assert.equal(steps[1]?.command, 'clang++')
    assert.deepEqual(steps[1]?.args, serveBuildArgs(paths, '/repo/tools/zipformer-serve.cpp'))
  })

  it('only downloads when there is no transcriber source to build', () => {
    assert.deepEqual(
      zipformerSetupSteps(paths, found).map((step) => step.command),
      ['bash'],
    )
  })
})

describe('the zipformer transcriber build', () => {
  const args = serveBuildArgs(paths, '/repo/tools/zipformer-serve.cpp')

  it('compiles against the install with every warning an error, into the install', () => {
    assert.deepEqual(args.slice(0, 4), ['-O2', '-std=c++17', '-Wall', '-Werror'])
    assert.ok(args.includes('/repo/tools/zipformer-serve.cpp'))
    assert.equal(args[args.indexOf('-I') + 1], paths.include)
    assert.equal(args[args.indexOf('-L') + 1], paths.lib)
    assert.equal(args.at(-1), paths.serve)
    assert.equal(args.at(-2), '-o')
  })

  it('links onnxruntime itself too, so the binary pins the library the sherpa build expects', () => {
    assert.ok(args.includes('-lsherpa-onnx-c-api'))
    assert.ok(args.includes('-lonnxruntime'))
  })

  it('builds somewhere else when asked', () => {
    assert.equal(serveBuildArgs(paths, '/src.cpp', '/tmp/out').at(-1), '/tmp/out')
  })
})

describe('the zipformer transcriber environment', () => {
  it("puts sherpa's libraries first, ahead of Termux's own onnxruntime, and keeps the rest", () => {
    const env = serveEnv(paths, { PATH: '/usr/bin', HOME: '/home/user' })
    assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/user', LD_LIBRARY_PATH: paths.lib })
  })
})

describe('the zipformer voice port', () => {
  it('reads its status from the filesystem every time', () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-zipformer-status'))
    const port = createZipformerPort({ home, fetchScript: '/f.sh' })
    assert.equal(port.status().ready, false)
    install(zipformerPaths(home))
    assert.deepEqual(port.status(), { cli: true, model: true, ready: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('sets up by its own plan, logging each step by name', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-zipformer-setup'))
    const { ran, run } = fakeRunner()
    const port = createZipformerPort({
      home,
      fetchScript: '/repo/tools/fetch-sherpa.sh',
      serveSrc: '/repo/tools/zipformer-serve.cpp',
      runner: run,
      env: { PATH: '' },
    })
    assert.equal((await port.setup.start()).ok, true)
    assert.deepEqual(
      ran.map((step) => step.command),
      ['pkg', 'bash', 'clang++'],
    )
    assert.equal(port.setup.log().at(-1), 'Voice input is ready.')
    rmSync(home, { recursive: true, force: true })
  })

  it("answers through one zipformer process, started on the model with sherpa's libraries", async () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-zipformer-serve'))
    const at = zipformerPaths(home)
    install(at)
    const marker = join(home, 'boots')
    writeFileSync(
      at.serve,
      `#!/bin/sh\necho "$1 $2 $LD_LIBRARY_PATH" >> ${marker}\n` +
        `while read line; do echo '{"text":"FAST WORDS","words":[{"word":"FAST","endMs":400}]}'; done\n`,
    )
    chmodSync(at.serve, 0o755)
    const { ran, run } = fakeRunner()
    const port = createZipformerPort({ home, fetchScript: '/f.sh', runner: run, tmp: home })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    const first = await port.transcribe(0)
    const second = await port.transcribe(500)
    port.stop()
    assert.equal('error' in first ? first.error : first.text, 'FAST WORDS')
    assert.deepEqual('error' in second ? [] : second.words, [{ word: 'FAST', endMs: 400 }])
    assert.equal(
      readFileSync(marker, 'utf8'),
      `-m ${at.model} ${at.lib}\n`,
      'one process, two answers',
    )
    assert.deepEqual(ran, [], 'no parakeet spawn while the zipformer answers')
    rmSync(home, { recursive: true, force: true })
  })

  it('falls back to a parakeet-cli spawn when the zipformer transcriber cannot answer', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pichat-zipformer-fallback'))
    const cli = join(home, 'whisper.cpp', 'build', 'bin', 'parakeet-cli')
    const { ran, run } = fakeRunner({ [cli]: { code: 0, output: '', stdout: 'parakeet words' } })
    const port = createZipformerPort({ home, fetchScript: '/f.sh', runner: run, tmp: home })
    await port.appendAudio(Buffer.alloc(32000, 7), true)
    const found = await port.transcribe(0)
    port.stop()
    assert.equal('error' in found ? found.error : found.text, 'parakeet words')
    assert.deepEqual(
      ran.map((step) => step.command),
      [cli],
    )
    rmSync(home, { recursive: true, force: true })
  })
})
