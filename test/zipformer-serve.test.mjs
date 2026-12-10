import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { createInterface } from 'node:readline'

import { wavWindow } from '../src/whisper.mjs'

/**
 * The real transcriber, built from tools/zipformer-serve.cpp against the
 * sherpa-onnx install tools/fetch-sherpa.sh lays down, driven over its line
 * protocol with the 11 s sample whisper.cpp ships. Both live only on the
 * phone; without them the suite says what to run instead of passing. It
 * runs with LD_LIBRARY_PATH on sherpa's lib/, as pi-serve must spawn it:
 * Termux's clang puts $PREFIX/lib first in every runpath, and Termux's own
 * onnxruntime there (another version) would shadow the bundled one.
 */
const sherpa = join(homedir(), 'sherpa-onnx')
const model = join(sherpa, 'models', 'streaming-zipformer-en-2023-06-26')
const jfk = join(homedir(), 'whisper.cpp', 'samples', 'jfk.wav')
const source = new URL('../tools/zipformer-serve.cpp', import.meta.url).pathname
const missing = [join(sherpa, 'lib', 'libsherpa-onnx-c-api.so'), join(model, 'tokens.txt'), jfk]
  .filter((path) => !existsSync(path))
  .join(', ')
const skip = missing === '' ? false : `needs ${missing} — run tools/fetch-sherpa.sh`

/**
 * Compiles the transcriber into build/ unless a build newer than its source
 * is already there.
 *
 * @returns {Promise<string>} the binary's path
 */
const build = async () => {
  const dir = new URL('../build/zipformer-serve-test/', import.meta.url).pathname
  const binary = join(dir, 'zipformer-serve')
  if (existsSync(binary) && statSync(binary).mtimeMs > statSync(source).mtimeMs) return binary
  await mkdir(dir, { recursive: true })
  await new Promise((resolve, reject) => {
    execFile(
      'clang++',
      [
        '-O2',
        '-std=c++17',
        '-Wall',
        '-Werror',
        '-I',
        join(sherpa, 'include'),
        source,
        '-L',
        join(sherpa, 'lib'),
        '-lsherpa-onnx-c-api',
        '-lonnxruntime',
        '-o',
        binary,
      ],
      (error, _stdout, stderr) => (error ? reject(new Error(stderr)) : resolve(undefined)),
    )
  })
  return binary
}

/**
 * @typedef {{ text?: string, words?: { word: string, endMs: number }[], error?: string }} Reply
 */

describe('the zipformer transcriber', { skip }, () => {
  /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */
  let serve
  /** @type {AsyncIterator<string>} */
  let lines
  /** @type {string} */
  let work

  /**
   * Sends one stdin line and reads the one reply line it earns.
   *
   * @param {string} line a wav path
   * @returns {Promise<Reply>}
   */
  const ask = async (line) => {
    serve.stdin.write(`${line}\n`)
    const next = await lines.next()
    assert.ok(!next.done, 'the transcriber must answer, not exit')
    return JSON.parse(next.value)
  }

  before(async () => {
    work = await mkdtemp(join(tmpdir(), 'zipformer-serve-'))
    serve = spawn(await build(), ['-m', model], {
      env: { ...process.env, LD_LIBRARY_PATH: join(sherpa, 'lib') },
    })
    lines = createInterface({ input: serve.stdout })[Symbol.asyncIterator]()
  })

  after(async () => {
    if (serve.exitCode === null && serve.signalCode === null) {
      const closed = new Promise((resolve) => serve.on('close', resolve))
      serve.stdin.end()
      await closed
    }
    await rm(work, { recursive: true, force: true })
  })

  it('answers a wav path with the text and its timed words, as parakeet-serve does', async () => {
    const reply = await ask(jfk)
    assert.match(reply.text ?? '', /ASK NOT WHAT/)
    assert.ok((reply.words ?? []).length >= 15)
    for (const { word, endMs } of reply.words ?? []) {
      assert.match(word, /^\S+$/, 'a word carries no spaces or word marks')
      assert.ok(Number.isInteger(endMs))
    }
  })

  it('joins the pieces of one word back into the word', async () => {
    const words = ((await ask(jfk)).words ?? []).map(({ word }) => word)
    assert.ok(words.includes('AMERICANS'), words.join(' '))
    assert.ok(words.includes('COUNTRY'), words.join(' '))
  })

  it('times each word in milliseconds from the start of the wav, in order', async () => {
    const words = (await ask(jfk)).words ?? []
    const ends = words.map(({ endMs }) => endMs)
    assert.deepEqual(
      ends,
      [...ends].sort((a, b) => a - b),
    )
    assert.ok((ends[0] ?? 0) > 0 && (ends.at(-1) ?? Infinity) <= 11_000)
    const americans = words.find(({ word }) => word === 'AMERICANS')?.endMs ?? 0
    assert.ok(americans > 2_000 && americans < 5_000, `AMERICANS ends at ${americans} ms`)
  })

  it('starts every window afresh, so the same wav earns the same reply', async () => {
    assert.deepEqual(await ask(jfk), await ask(jfk))
  })

  it('answers a wav with no samples with no words', async () => {
    const silent = join(work, 'empty.wav')
    await writeFile(silent, wavWindow(Buffer.alloc(0), 0))
    assert.deepEqual(await ask(silent), { text: '', words: [] })
  })

  it('answers an unreadable path with an error and keeps serving', async () => {
    const reply = await ask(join(work, 'not-there.wav'))
    assert.equal(typeof reply.error, 'string')
    assert.match((await ask(jfk)).text ?? '', /COUNTRY/)
  })

  it('ignores a blank line instead of answering it', async () => {
    serve.stdin.write('\n')
    assert.match((await ask(jfk)).text ?? '', /COUNTRY/)
  })
})
