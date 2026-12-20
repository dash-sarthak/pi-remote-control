import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { existsSync } from 'node:fs'
import { FONT, jpegOf, runFfmpeg, stampArgs } from '../src/ffmpeg.mjs'

const IN = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0']
const OUT = ['-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1']

/** A plain red JPEG of the given size, as ffmpeg writes it. */
const red = (/** @type {string} */ size) =>
  runFfmpeg(['-f', 'lavfi', '-i', `color=c=red:s=${size}`, '-frames:v', '1', ...OUT]).then(
    (run) => run.stdout,
  )

describe('running ffmpeg', () => {
  it('hands it bytes on stdin and takes bytes back', async () => {
    const run = await runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=8x8',
      '-frames:v',
      '1',
      ...OUT,
    ])
    assert.equal(run.code, 0)
    assert.equal(run.stdout.subarray(0, 2).toString('hex'), 'ffd8')
    assert.equal(run.stdout.subarray(-2).toString('hex'), 'ffd9')
    assert.match(run.stderr, /frame=/)
  })

  it('reports a failure with what ffmpeg said, instead of throwing', async () => {
    const run = await runFfmpeg(['-f', 'lavfi', '-i', 'nosuchsource'])
    assert.notEqual(run.code, 0)
    assert.match(run.stderr, /nosuchsource|Unrecognized|Invalid|No such/)
  })
})

describe('stamping a sheet', () => {
  it('has the bold font Termux ships', () => {
    assert.ok(existsSync(FONT))
  })

  it('draws every label in its place and writes a JPEG back', () => {
    const args = stampArgs(
      [
        { x: 4, y: 4, text: '0:00' },
        { x: 164, y: 4, text: '0:04' },
      ],
      { fontSize: 16, fontFile: '/fonts/Bold.ttf' },
    )
    assert.deepEqual(args.slice(0, 6), IN)
    assert.equal(args[6], '-vf')
    assert.equal(
      args[7],
      "drawtext=fontfile='/fonts/Bold.ttf':text='0\\:00':x=4:y=4:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.6," +
        "drawtext=fontfile='/fonts/Bold.ttf':text='0\\:04':x=164:y=4:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.6",
    )
    assert.deepEqual(args.slice(8), OUT)
  })

  it('leaves a sheet with nothing to draw untouched', () => {
    assert.deepEqual(stampArgs([], { fontSize: 16 }), [...IN, ...OUT])
  })

  it('stamps a real sheet, and the result is still a JPEG', async () => {
    const sheet = await red('320x90')
    const stamped = await jpegOf(stampArgs([{ x: 4, y: 4, text: '1:23' }], { fontSize: 16 }), sheet)
    assert.equal(stamped.subarray(0, 2).toString('hex'), 'ffd8')
    assert.equal(stamped.subarray(-2).toString('hex'), 'ffd9')
    assert.ok(stamped.length > sheet.length)
  })

  it('fails with what ffmpeg said when the bytes are not an image', async () => {
    await assert.rejects(
      jpegOf(stampArgs([{ x: 0, y: 0, text: 'x' }], { fontSize: 16 }), Buffer.from('nope')),
      /ffmpeg/,
    )
  })
})
