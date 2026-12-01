import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import createReadGuard from '../.pi/extensions/read-guard.js'

/** @type {string[]} */
const dirs = []

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

/**
 * A fresh guard wired to a fake pi that captures its handlers.
 */
const wired = () => {
  /** @type {Map<string, (event: any) => Promise<unknown>>} */
  const handlers = new Map()
  createReadGuard({
    /** @type {any} */
    on: (/** @type {string} */ name, /** @type {any} */ handler) => {
      handlers.set(name, handler)
    },
  })
  return handlers
}

/**
 * @param {Map<string, (event: any) => Promise<unknown>>} handlers
 * @param {string} toolCallId
 * @param {string} path
 */
const readDone = async (handlers, toolCallId, path) => {
  await handlers.get('tool_call')?.({ toolName: 'read', toolCallId, input: { path } })
  await handlers.get('tool_execution_end')?.({ toolCallId, toolName: 'read', isError: false })
}

/**
 * @param {Map<string, (event: any) => Promise<unknown>>} handlers
 * @param {string} toolCallId
 * @param {string} path
 */
const editDone = async (handlers, toolCallId, path) => {
  await handlers.get('tool_call')?.({ toolName: 'edit', toolCallId, input: { path } })
  await handlers.get('tool_execution_end')?.({ toolCallId, toolName: 'edit', isError: false })
}

describe('the read guard', () => {
  it('blocks an edit to a file that was never read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'a.md')
    await writeFile(file, 'unread content')
    const handlers = wired()
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e1',
      input: { path: file },
    })
    assert.deepEqual(result, {
      block: true,
      reason: `read-guard: edit blocked — ${file} has not been read in this session. Read it first, then edit.`,
    })
  })

  it('allows an edit after a completed read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'a.md')
    await writeFile(file, 'one')
    const handlers = wired()
    await readDone(handlers, 'r1', file)
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e1',
      input: { path: file },
    })
    assert.equal(result, undefined)
  })

  it('blocks an edit when the file changed after the read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'a.md')
    await writeFile(file, 'one')
    const handlers = wired()
    await readDone(handlers, 'r1', file)
    await writeFile(file, 'two with much longer content')
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e1',
      input: { path: file },
    })
    const reason = /** @type {{ block: boolean, reason: string }} */ (result)?.reason ?? ''
    assert.equal(/** @type {{ block: boolean }} */ (result)?.block, true)
    assert.match(reason, /changed since you last read/)
    assert.match(reason, /Re-read/)
  })

  it('allows consecutive edits without re-reading', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'a.md')
    await writeFile(file, 'one')
    const handlers = wired()
    await readDone(handlers, 'r1', file)
    await editDone(handlers, 'e1', file)
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e2',
      input: { path: file },
    })
    assert.equal(result, undefined)
  })

  it('keeps freshness when a call fails, since a failed call writes nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'a.md')
    await writeFile(file, 'one')
    const handlers = wired()
    await readDone(handlers, 'r1', file)
    await handlers.get('tool_call')?.({ toolName: 'edit', toolCallId: 'e1', input: { path: file } })
    await handlers.get('tool_execution_end')?.({
      toolCallId: 'e1',
      toolName: 'edit',
      isError: true,
    })
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e2',
      input: { path: file },
    })
    assert.equal(result, undefined)
  })

  it('allows a write without a prior read and treats it as fresh', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'new.md')
    await writeFile(file, 'written content')
    const handlers = wired()
    const call = await handlers.get('tool_call')?.({
      toolName: 'write',
      toolCallId: 'w1',
      input: { path: file },
    })
    assert.equal(call, undefined)
    await handlers.get('tool_execution_end')?.({
      toolCallId: 'w1',
      toolName: 'write',
      isError: false,
    })
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e1',
      input: { path: file },
    })
    assert.equal(result, undefined)
  })

  it('blocks an edit to a file that no longer exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'read-guard-'))
    dirs.push(dir)
    const file = join(dir, 'gone.md')
    const handlers = wired()
    await readDone(handlers, 'r1', file)
    await rm(file, { force: true })
    const result = await handlers.get('tool_call')?.({
      toolName: 'edit',
      toolCallId: 'e1',
      input: { path: file },
    })
    assert.equal(/** @type {{ block: boolean }} */ (result)?.block, true)
  })

  it('ignores tools that are not file tools', async () => {
    const handlers = wired()
    const call = await handlers.get('tool_call')?.({
      toolName: 'web_search',
      toolCallId: 'w1',
      input: { query: 'q' },
    })
    assert.equal(call, undefined)
    await handlers.get('tool_execution_end')?.({
      toolCallId: 'w1',
      toolName: 'web_search',
      isError: false,
    })
  })
})
