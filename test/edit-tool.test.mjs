import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEditExtension } from '../src/edit-tool.mjs'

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
 * The registered extension over a fresh temp directory, with its own home.
 *
 * @param {import('../src/edit-rules.mjs').EditRule[]} [rules]
 */
const extWith = (rules = []) => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-tool-'))
  const home = mkdtempSync(join(tmpdir(), 'edit-home-'))
  const { handlers, tools, pi } = mockPi()
  createEditExtension({ type, rules, home })(pi)
  /**
   * @param {{ path: string, edits?: unknown[], create?: string, rewrite?: string }} params
   */
  const run = (params) =>
    /** @type {any} */ (tools.edit).execute('call-1', params, undefined, undefined, { cwd: dir })
  const toolPath = (/** @type {string} */ name) => join(dir, name)
  /** @param {string} path as the model gives it */
  const read = async (path) => {
    await handlers.get('tool_call')(
      { toolName: 'read', toolCallId: `r-${path}`, input: { path } },
      { cwd: dir },
    )
    await handlers.get('tool_execution_end')({ toolCallId: `r-${path}`, isError: false })
  }
  /** @param {any} result */
  const textOf = (result) => result.content[0].text
  return { dir, home, handlers, tools, run, toolPath, read, textOf }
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

  it('edits a file the session never read — the exact text is the anchor', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
  })

  it('edits a file a format pass rewrote after the read', async () => {
    const { run, toolPath, read } = extWith()
    writeFileSync(toolPath('f.js'), 'call(a, b)\n')
    await read('f.js')
    writeFileSync(toolPath('f.js'), 'call(\n  a,\n  b,\n)\n')
    await run({ path: 'f.js', edits: [{ oldText: 'call(a, b)', newText: 'call(a)' }] })
    assert.equal(readFileSync(toolPath('f.js'), 'utf8'), 'call(a)\n')
  })

  it('makes consecutive edits to the same file', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    await run({ path: 'f.txt', edits: [{ oldText: 'two', newText: 'three' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'three\n')
  })

  it('writes nothing when one op of a batch fails, and says so', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\ntwo\n')
    await assert.rejects(
      () =>
        run({
          path: 'f.txt',
          edits: [
            { oldText: 'one', newText: 'ONE' },
            { oldText: 'missing', newText: 'x' },
          ],
        }),
      /op 2 not found[\s\S]*Nothing was written/,
    )
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'one\ntwo\n')
  })

  it('says in a not-found error when the file changed since the session last saw it', async () => {
    const { run, toolPath, read } = extWith()
    writeFileSync(toolPath('f.txt'), 'alpha beta\n')
    await read('f.txt')
    writeFileSync(toolPath('f.txt'), 'alpha gamma\n')
    await assert.rejects(
      () => run({ path: 'f.txt', edits: [{ oldText: 'alpha beta', newText: 'x' }] }),
      /changed since this session last read or edited it[\s\S]*1\| alpha gamma/,
    )
  })

  it('answers with success, not an error, when the change is already in place', async () => {
    const { run, toolPath, textOf } = extWith()
    writeFileSync(toolPath('f.txt'), 'two\n')
    const result = await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    assert.match(textOf(result), /already applied/)
    assert.match(textOf(result), /no change/i)
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
  })

  it('tells the model which ops matched loosely', async () => {
    const { run, toolPath, textOf } = extWith()
    writeFileSync(toolPath('f.txt'), 'a  b\n')
    const result = await run({ path: 'f.txt', edits: [{ oldText: 'a b', newText: 'c' }] })
    assert.match(textOf(result), /op 1 matched ignoring whitespace/)
  })

  it('expands ~ to the home directory, as read does', async () => {
    const { run, home, read, textOf } = extWith()
    writeFileSync(join(home, 'notes.md'), 'old\n')
    await read('~/notes.md')
    const result = await run({ path: '~/notes.md', edits: [{ oldText: 'old', newText: 'new' }] })
    assert.equal(readFileSync(join(home, 'notes.md'), 'utf8'), 'new\n')
    assert.match(textOf(result), /Edited ~\/notes\.md/)
    await run({ path: '~/made/new.md', create: 'x\n' })
    assert.equal(readFileSync(join(home, 'made/new.md'), 'utf8'), 'x\n')
  })

  it('carries a rule veto out as the error the model sees', async () => {
    const never = { name: 'never', beforeEdit: () => 'not today' }
    const { run, toolPath } = extWith([never])
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(
      () => run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] }),
      /never: not today/,
    )
  })

  it('runs transform rules over the final content and diffs what was written', async () => {
    const newline = {
      name: 'final newline',
      /** @param {{ content: string }} ctx */
      transform: ({ content }) => (content.endsWith('\n') ? content : `${content}\n`),
    }
    const { run, toolPath } = extWith([newline])
    writeFileSync(toolPath('f.txt'), 'one')
    const result = await run({ path: 'f.txt', edits: [{ oldText: 'one', newText: 'two' }] })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
    assert.match(/** @type {{ details: { diff: string } }} */ (result).details.diff, /\+1 two/)
  })

  it('answers with the display diff so the app can render the edit', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'keep\nold\n')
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
})
