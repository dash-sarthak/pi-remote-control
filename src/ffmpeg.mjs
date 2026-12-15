/**
 * ffmpeg as pi-serve runs it: one process at a time, bytes in on stdin,
 * bytes back on stdout, killed on abort or timeout, never throwing for a
 * non-zero exit — the caller reads `stderr`. The argument lists here are
 * the ones the video work needs, kept apart from the process so they can
 * be read and checked.
 *
 * @typedef {{ code: number, stdout: Buffer, stderr: string }} Run
 * @typedef {(jpeg: Buffer, labels: Array<{ x: number, y: number, text: string }>, style: { fontSize: number }) => Promise<Buffer>} Stamper
 */

import { spawn } from 'node:child_process'

/** The bold font Termux ships, which drawtext stamps with. */
export const FONT = `${process.env.PREFIX ?? '/usr'}/share/fonts/TTF/DejaVuSans-Bold.ttf`

/** One ffmpeg may take this long; a long video's shot detection is the slowest job. */
export const FFMPEG_TIMEOUT_MS = 10 * 60_000

/** A JPEG read from stdin, or written to stdout. */
const JPEG_IN = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0']
const JPEG_OUT = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1']

/**
 * Run ffmpeg to the end.
 *
 * @param {string[]} args
 * @param {{ stdin?: Buffer, signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<Run>}
 */
export const runFfmpeg = (args, options = {}) => runTool('ffmpeg', args, options)

/**
 * Run ffprobe to the end, answering its JSON.
 *
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number, json: any, stderr: string }>}
 */
export const runFfprobe = async (args, options = {}) => {
  const run = await runTool('ffprobe', ['-v', 'error', '-print_format', 'json', ...args], options)
  let json = null
  try {
    json = JSON.parse(run.stdout.toString('utf8'))
  } catch {
    json = null
  }
  return { code: run.code, json, stderr: run.stderr }
}

/**
 * Run a media tool to the end.
 *
 * @param {string} command `ffmpeg` or `ffprobe`
 * @param {string[]} args
 * @param {{ stdin?: Buffer, signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<Run>}
 */
const runTool = (command, args, { stdin, signal, timeoutMs = FFMPEG_TIMEOUT_MS } = {}) =>
  new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */
    let child
    try {
      child = spawn(command, ['-hide_banner', '-loglevel', 'info', ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({
        code: -1,
        stdout: Buffer.alloc(0),
        stderr: `${command} could not start: ${String(error)}`,
      })
      return
    }
    /** @type {Buffer[]} */
    const out = []
    let stderr = ''
    let timedOut = false
    let failed = false
    let done = false
    const kill = () => child.kill('SIGKILL')
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    signal?.addEventListener('abort', kill, { once: true })
    if (signal?.aborted === true) kill()
    child.stdin.on('error', () => undefined)
    child.stdin.end(stdin)
    child.stdout.on('data', (/** @type {Buffer} */ chunk) => out.push(chunk))
    child.stderr.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
      stderr += chunk
    })
    child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      failed = true
      stderr +=
        error.code === 'ENOENT'
          ? `${command} is not installed\n`
          : `${command} could not run: ${error.message}\n`
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      resolve({
        code: failed ? -1 : (code ?? -1),
        stdout: Buffer.concat(out),
        stderr: timedOut ? `${command} did not finish in ${Math.round(timeoutMs / 1000)}s` : stderr,
      })
    })
  })

/** A stamping ffmpeg as the tool needs it: one JPEG in, the same JPEG with every label drawn. */
export const stamp = async (
  /** @type {Buffer} */ jpeg,
  /** @type {Array<{ x: number, y: number, text: string }>} */ labels,
  /** @type {{ fontSize: number, fontFile?: string }} */ style,
) => jpegOf(stampArgs(labels, style), jpeg)

/**
 * The arguments that read one JPEG sheet on stdin and write it back on
 * stdout with every label drawn where it says: white bold text on a
 * translucent black box.
 *
 * @param {Array<{ x: number, y: number, text: string }>} labels
 * @param {{ fontSize: number, fontFile?: string }} style
 * @returns {string[]}
 */
export const stampArgs = (labels, { fontSize, fontFile = FONT }) => {
  if (labels.length === 0) return [...JPEG_IN, ...JPEG_OUT]
  const font = `fontfile='${fontFile.replaceAll("'", "'\\''")}'`
  const stamps = labels.map(
    (label) =>
      `${font}:text='${escaped(label.text)}':x=${label.x}:y=${label.y}` +
      `:fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.6`,
  )
  return [...JPEG_IN, '-vf', stamps.map((stamp) => `drawtext=${stamp}`).join(','), ...JPEG_OUT]
}

/**
 * A stamp's text as a filter option value: the separators a filter
 * description reads (`:`, `,`, `'`) are escaped, even inside the quotes
 * the value sits in — ffmpeg's parser splits on them first.
 *
 * @param {string} text
 * @returns {string}
 */
const escaped = (text) =>
  text.replaceAll('\\', '\\\\').replaceAll(':', '\\:').replaceAll(',', '\\,').replaceAll("'", '')

/**
 * Run ffmpeg on a JPEG and take the JPEG it writes; a run that fails
 * throws with what ffmpeg said.
 *
 * @param {string[]} args
 * @param {Buffer} jpeg
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<Buffer>}
 * @throws {Error} when ffmpeg exits non-zero or writes nothing
 */
export const jpegOf = async (args, jpeg, options = {}) => {
  const run = await runFfmpeg(args, { ...options, stdin: jpeg })
  if (run.code !== 0 || run.stdout.length === 0) {
    throw new Error(`ffmpeg could not stamp the sheet: ${lastLine(run.stderr)}`)
  }
  return run.stdout
}

/**
 * @param {string} text
 * @returns {string} the last line that says anything
 */
export const lastLine = (text) =>
  text
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '')
    .at(-1) ?? ''
