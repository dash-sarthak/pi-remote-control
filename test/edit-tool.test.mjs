import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEditExtension } from '../src/edit-tool.mjs'
import { anchoredEdits } from '../src/edit-rules.mjs'

/** A minimal stand-in for the TypeBox module. */
const type = {
  /** @param {Record<string, unknown>} properties */
  Object: (properties) => ({ type: 'object', properties }),
  /** @param {Record<string, unknown>} [opts] */
  String: (opts) => ({ type: 'string', ...opts }),
  /** @param {Record<string, unknown>} [opts] */
  Number: (opts) => ({ type: 'number', ...opts }),
  /** @param {Record<string, unknown>} [opts] */
  Boolean: (opts) => ({ type: 'boolean', ...opts }),
  /**
   * @param {unknown} items
   * @param {Record<string, unknown>} [opts]
   */
  Array: (items, opts) => ({ type: 'array', items, ...opts }),
  /** @param {unknown} schema */
  Optional: (schema) => schema,
}

/**
 * A mock pi extension host that records registered tools and event handlers.
 */
const mockPi = () => {
  /** @type {Map<string, any>} */
  const handlers = new Map()
  /** @type {Record<string, any>} */
  const tools = {}
  const pi = {
    /** @param {string} name @param {Function} handler */
    on: (name, handler) => handlers.set(name, handler),
    /** @param {any} definition */
    registerTool: (definition) => {
      tools[definition.name] = definition
    },
  }
  return { handlers, tools, pi }
}

/**
 * The registered extension over a fresh temp directory.
 */
const extWith = (rules = [anchoredEdits()]) => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-tool-'))
  const { handlers, tools, pi } = mockPi()
  createEditExtension({ type, rules })(pi)
  /**
   * @param {{ path: string, edits?: unknown[], create?: string, rewrite?: string }} params
   */
  const run = (params) =>
    /** @type {any} */ (tools.edit).execute('call-1', params, undefined, undefined, { cwd: dir })
  const toolPath = (/** @type {string} */ name) => join(dir, name)
  return { dir, handlers, tools, run, toolPath }
}

describe('the standard edit tool', () => {
  it('creates a file, and refuses to clobber an existing one', async () => {
    const { run, toolPath } = extWith()
    await run({ path: 'new.txt', create: 'hello\n' })
    assert.equal(readFileSync(toolPath('new.txt'), 'utf8'), 'hello\n')
    await assert.rejects(() => run({ path: 'new.txt', create: 'again' }), /already exists/)
  })

  it('rewrites an existing file whole, and refuses a missing one', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'first\n')
    await run({ path: 'f.txt', rewrite: 'second\n' })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'second\n')
    await assert.rejects(() => run({ path: 'missing.txt', rewrite: 'x' }), /does not exist/)
  })

  it('refuses an edit to a file the session has not read, then allows it after a read', async () => {
    const { handlers, run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(
      () => run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] }),
      /has not been read/,
    )
    handlers.get('tool_call')({
      toolName: 'read',
      toolCallId: 'r1',
      input: { path: toolPath('f.txt') },
    })
    await handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
  })

  it('refuses an edit when the file changed outside its own calls since the read', async () => {
    const { handlers, run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    handlers.get('tool_call')({
      toolName: 'read',
      toolCallId: 'r1',
      input: { path: toolPath('f.txt') },
    })
    await handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    writeFileSync(toolPath('f.txt'), 'one\nchanged\n')
    await assert.rejects(
      () => run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] }),
      /changed since/,
    )
  })

  it('re-anchors after its own successful edit, so consecutive edits work', async () => {
    const { handlers, run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    handlers.get('tool_call')({
      toolName: 'read',
      toolCallId: 'r1',
      input: { path: toolPath('f.txt') },
    })
    await handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    await run({ path: 'f.txt', edits: [{ oldText: 'two', newText: 'three' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'three\n')
  })

  it('carries a rule veto out as the error the model sees', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(
      () => run({ path: toolPath('f.txt'), edits: [{ oldText: 'one', newText: 'two' }] }),
      /anchored edits/,
    )
  })

  it('runs transform rules over the final content and diffs what was written', async () => {
    const newline = {
      name: 'final newline',
      /** @param {{ content: string }} ctx */
      transform: ({ content }) => (content.endsWith('\n') ? content : `${content}\n`),
    }
    const { handlers, run, toolPath } = extWith([newline])
    writeFileSync(toolPath('f.txt'), 'one')
    handlers.get('tool_call')({
      toolName: 'read',
      toolCallId: 'r1',
      input: { path: toolPath('f.txt') },
    })
    handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    const result = await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
    assert.match(/** @type {{ details: { diff: string } }} */ (result).details.diff, /\+1 two/)
  })

  it('answers with the display diff so the app can render the edit', async () => {
    const { handlers, run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'keep\nold\n')
    handlers.get('tool_call')({
      toolName: 'read',
      toolCallId: 'r1',
      input: { path: toolPath('f.txt') },
    })
    handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    const result = await run({ path: 'f.txt', edits: [{ oldText: 'old', newText: 'new' }] })
    assert.equal(
      /** @type {{ details: { diff: string } }} */ (result).details.diff,
      ' 1 keep\n-2 old\n+2 new',
    )
  })

  it('withdraws write, so edit is the only file tool the model sees', () => {
    const { tools } = extWith()
    assert.equal(tools.write?.exposure, 'hidden')
    assert.equal(tools.edit?.exposure, undefined)
  })

  it('accepts the old call shapes: flat pair, stringified edits, single object', () => {
    const { tools } = extWith()
    const prepare = /** @type {{ prepareArguments: (args: unknown) => any }} */ (tools.edit)
      .prepareArguments
    assert.deepEqual(prepare({ path: 'f', oldText: 'a', newText: 'b' }), {
      path: 'f',
      edits: [{ oldText: 'a', newText: 'b' }],
    })
    assert.deepEqual(
      prepare({ path: 'f', edits: JSON.stringify([{ oldText: 'a', newText: 'b' }]) }),
      {
        path: 'f',
        edits: [{ oldText: 'a', newText: 'b' }],
      },
    )
    assert.deepEqual(prepare({ path: 'f', edits: { oldText: 'a', newText: 'b' } }), {
      path: 'f',
      edits: [{ oldText: 'a', newText: 'b' }],
    })
    assert.deepEqual(prepare({ path: 'f', edits: [{ oldText: 'a', newText: 'b' }] }), {
      path: 'f',
      edits: [{ oldText: 'a', newText: 'b' }],
    })
  })

  it('resolves relative paths against the chat folder', async () => {
    const { dir, handlers, run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    handlers.get('tool_call')(
      { toolName: 'read', toolCallId: 'r1', input: { path: 'f.txt' } },
      { cwd: dir },
    )
    await handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
  })

  it('keeps tracking fresh through reads with relative paths too', async () => {
    const { dir, handlers, run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    handlers.get('tool_call')(
      { toolName: 'read', toolCallId: 'r1', input: { path: 'f.txt' } },
      { cwd: dir },
    )
    await handlers.get('tool_execution_end')({ toolCallId: 'r1', isError: false })
    writeFileSync(toolPath('f.txt'), 'one\ntwo\n')
    await assert.rejects(
      () => run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'x' }] }),
      /changed since/,
    )
  })
})
