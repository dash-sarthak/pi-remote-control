import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { NODUMP_ADDON, sealProcess } from '../src/nodump.mjs'

/**
 * Start a node child that optionally seals itself, reports its pid on
 * stdout, and stays up until killed.
 *
 * @param {boolean} seal
 * @returns {Promise<{ pid: number, stop: () => void }>}
 */
const child = (seal) =>
  new Promise((resolve, reject) => {
    const script = [
      seal
        ? `(await import(${JSON.stringify(new URL('../src/nodump.mjs', import.meta.url).href)})).sealProcess()`
        : '',
      'process.stdout.write(String(process.pid) + "\\n")',
      'setInterval(() => {}, 1000)',
    ].join(';')
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    proc.on('error', reject)
    proc.stdout.once('data', (chunk) =>
      resolve({ pid: Number(String(chunk).trim()), stop: () => proc.kill() }),
    )
  })

describe('the sealed pi-serve process', () => {
  it('lets a same-user sibling read an unsealed process’s environment', async () => {
    const { pid, stop } = await child(false)
    try {
      await readFile(`/proc/${pid}/environ`)
    } finally {
      stop()
    }
  })

  it('keeps a same-user sibling out of its memory and environment once sealed', async () => {
    const { pid, stop } = await child(true)
    try {
      for (const file of ['environ', 'mem', 'maps']) {
        await assert.rejects(readFile(`/proc/${pid}/${file}`), file)
      }
    } finally {
      stop()
    }
  })

  it('refuses to go on, naming the build step, when the addon is missing', () => {
    assert.throws(() => sealProcess('/nowhere/nodump.node'), /just native/)
  })

  it('is built where the server looks for it', () => {
    assert.match(NODUMP_ADDON, /build\/native\/nodump\.node$/)
  })
})
