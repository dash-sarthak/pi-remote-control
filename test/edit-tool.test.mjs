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
   * @param {Record<string, unknown>} params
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
  it('replaces text in a file: path, oldText, newText — read or not', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await run({ path: 'f.txt', oldText: 'one', newText: 'two' })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
  })

  it('writes a whole file with content: creating it and its folders, or replacing it', async () => {
    const { run, toolPath, textOf } = extWith()
    const made = await run({ path: 'deep/new.txt', content: 'hello\n' })
    assert.equal(readFileSync(toolPath('deep/new.txt'), 'utf8'), 'hello\n')
    assert.match(textOf(made), /Created deep\/new\.txt/)
    const replaced = await run({ path: 'deep/new.txt', content: 'bye\n' })
    assert.equal(readFileSync(toolPath('deep/new.txt'), 'utf8'), 'bye\n')
    assert.match(textOf(replaced), /Rewrote deep\/new\.txt/)
  })

  it('refuses a call that mixes content with oldText, gives neither, or leaves out newText', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(
      () => run({ path: 'f.txt', oldText: 'one', newText: 'x', content: 'y' }),
      /either oldText \+ newText .* or content .*not both/,
    )
    await assert.rejects(() => run({ path: 'f.txt' }), /only path/)
    await assert.rejects(() => run({ path: 'f.txt', oldText: 'one' }), /newText/)
  })

  it('refuses to replace text in a file that does not exist, pointing at content', async () => {
    const { run } = extWith()
    await assert.rejects(
      () => run({ path: 'missing.txt', oldText: 'a', newText: 'b' }),
      /does not exist.*content/s,
    )
  })

  it('edits a file a format pass rewrote after the read', async () => {
    const { run, toolPath, read } = extWith()
    writeFileSync(toolPath('f.js'), 'call(a, b)\n')
    await read('f.js')
    writeFileSync(toolPath('f.js'), 'call(\n  a,\n  b,\n)\n')
    await run({ path: 'f.js', oldText: 'call(a, b)', newText: 'call(a)' })
    assert.equal(readFileSync(toolPath('f.js'), 'utf8'), 'call(a)\n')
  })

  it('makes consecutive edits to the same file', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await run({ path: 'f.txt', oldText: 'one', newText: 'two' })
    await run({ path: 'f.txt', oldText: 'two', newText: 'three' })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'three\n')
  })

  it('serializes parallel edits to one file so neither is lost', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'a\nb\n')
    await Promise.all([
      run({ path: 'f.txt', oldText: 'a', newText: 'A' }),
      run({ path: 'f.txt', oldText: 'b', newText: 'B' }),
    ])
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'A\nB\n')
  })

  it('writes nothing when the text is not found, and says so', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\ntwo\n')
    await assert.rejects(
      () => run({ path: 'f.txt', oldText: 'missing', newText: 'x' }),
      /not found[\s\S]*Nothing was written/,
    )
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'one\ntwo\n')
  })

  it('says in a not-found error when the file changed since the session last saw it', async () => {
    const { run, toolPath, read } = extWith()
    writeFileSync(toolPath('f.txt'), 'alpha beta\n')
    await read('f.txt')
    writeFileSync(toolPath('f.txt'), 'alpha gamma\n')
    await assert.rejects(
      () => run({ path: 'f.txt', oldText: 'alpha beta', newText: 'x' }),
      /changed since this session last read or edited it[\s\S]*1\| alpha gamma/,
    )
  })

  it('answers with success, not an error, when the change is already in place', async () => {
    const { run, toolPath, textOf } = extWith()
    writeFileSync(toolPath('f.txt'), 'two\n')
    const result = await run({ path: 'f.txt', oldText: 'one', newText: 'two' })
    assert.match(textOf(result), /already/)
    assert.match(textOf(result), /No change/)
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
  })

  it('tells the model when the text matched loosely', async () => {
    const { run, toolPath, textOf } = extWith()
    writeFileSync(toolPath('f.txt'), 'a  b\n')
    const result = await run({ path: 'f.txt', oldText: 'a b', newText: 'c' })
    assert.match(textOf(result), /matched ignoring whitespace/)
  })

  it('expands ~ to the home directory, as read does', async () => {
    const { run, home, read, textOf } = extWith()
    writeFileSync(join(home, 'notes.md'), 'old\n')
    await read('~/notes.md')
    const result = await run({ path: '~/notes.md', oldText: 'old', newText: 'new' })
    assert.equal(readFileSync(join(home, 'notes.md'), 'utf8'), 'new\n')
    assert.match(textOf(result), /Edited ~\/notes\.md/)
    await run({ path: '~/made/new.md', content: 'x\n' })
    assert.equal(readFileSync(join(home, 'made/new.md'), 'utf8'), 'x\n')
  })

  it('carries a rule veto out as the error the model sees', async () => {
    const never = { name: 'never', beforeEdit: () => 'not today' }
    const { run, toolPath } = extWith([never])
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(
      () => run({ path: 'f.txt', oldText: 'one', newText: 'two' }),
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
    const result = await run({ path: 'f.txt', oldText: 'one', newText: 'two' })
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'two\n')
    assert.match(/** @type {{ details: { diff: string } }} */ (result).details.diff, /\+1 two/)
  })

  it('answers with the display diff so the app can render the edit', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'keep\nold\n')
    const result = await run({ path: 'f.txt', oldText: 'old', newText: 'new' })
    assert.equal(
      /** @type {{ details: { diff: string } }} */ (result).details.diff,
      ' 1 keep\n-2 old\n+2 new',
    )
  })

  it('asks for several changes as several edit calls in one response, saving turns', () => {
    const { tools } = extWith()
    const edit = /** @type {any} */ (tools.edit)
    const told = [edit.description, ...edit.promptGuidelines].join('\n')
    assert.match(told, /several edit calls in the same response/)
  })

  it('asks for long whole files one per response, so no response runs past its output limit', () => {
    const { tools } = extWith()
    const edit = /** @type {any} */ (tools.edit)
    assert.match(edit.promptGuidelines.join('\n'), /long.*content.*one per response/is)
  })

  it('creates a missing file from newText alone — there is no oldText it could have meant', async () => {
    const { run, toolPath, textOf } = extWith()
    const result = await run({ path: 'notes/new.md', newText: '# hi\n' })
    assert.equal(readFileSync(toolPath('notes/new.md'), 'utf8'), '# hi\n')
    assert.match(textOf(result), /Created notes\/new\.md/)
  })

  it('refuses newText alone on an existing file, with both call shapes for that path', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'keep\n')
    await assert.rejects(
      () => run({ path: 'f.txt', newText: 'gone\n' }),
      /oldText[\s\S]*"path": "f\.txt", "oldText"[\s\S]*"content"/,
    )
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'keep\n')
  })

  it('answers a call that carries only path with a filled-in example for that path', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(
      () => run({ path: 'f.txt' }),
      /only path[\s\S]*\{"path": "f\.txt", "oldText": "<a few exact lines/,
    )
  })

  it('says plainly that the text is not arriving when path-only calls repeat', async () => {
    const { run, toolPath } = extWith()
    writeFileSync(toolPath('f.txt'), 'one\n')
    await assert.rejects(() => run({ path: 'f.txt' }))
    await assert.rejects(
      () => run({ path: 'f.txt' }),
      /2 edit calls in a row arrived with only path[\s\S]*do not resend the same call/i,
    )
    await run({ path: 'f.txt', oldText: 'one', newText: 'two' })
    await assert.rejects(
      () => run({ path: 'f.txt' }),
      (error) => !/in a row/.test(/** @type {Error} */ (error).message),
    )
  })

  it('nudges toward one response when two responses in a row only edited files', async () => {
    const { handlers, run, toolPath, textOf } = extWith()
    writeFileSync(toolPath('f.txt'), 'a\nb\nc\n')
    const editOnly = { role: 'assistant', content: [{ type: 'toolCall', name: 'edit' }] }
    const ended = (/** @type {unknown} */ message) => handlers.get('message_end')({ message })
    await ended({ role: 'user', content: 'go' })
    await ended(editOnly)
    assert.doesNotMatch(textOf(await run({ path: 'f.txt', oldText: 'a', newText: 'A' })), /tip/)
    await ended(editOnly)
    assert.match(
      textOf(await run({ path: 'f.txt', oldText: 'b', newText: 'B' })),
      /tip: .*several edit calls in one response/,
    )
    await ended(editOnly)
    assert.doesNotMatch(
      textOf(await run({ path: 'f.txt', oldText: 'B', newText: 'b' })),
      /tip/,
      'once per prompt',
    )
    await ended({ role: 'user', content: 'again' })
    await ended(editOnly)
    await ended({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash' }] })
    await ended(editOnly)
    assert.doesNotMatch(textOf(await run({ path: 'f.txt', oldText: 'c', newText: 'C' })), /tip/)
  })

  it('offers the model four string parameters and nothing nested', () => {
    const { tools } = extWith()
    const properties = /** @type {any} */ (tools.edit).parameters.properties
    assert.deepEqual(Object.keys(properties).sort(), ['content', 'newText', 'oldText', 'path'])
    for (const schema of Object.values(properties)) assert.equal(schema.type, 'string')
  })

  it('withdraws write, so edit is the only file tool the model sees', () => {
    const { tools } = extWith()
    assert.equal(tools.write?.exposure, 'hidden')
    assert.equal(tools.edit?.exposure, undefined)
  })

  it('quietly folds the shapes models bring from other edit tools into the flat call', () => {
    const { tools } = extWith()
    const prepare = /** @type {{ prepareArguments: (args: unknown) => any }} */ (tools.edit)
      .prepareArguments
    const flat = { path: 'f', oldText: 'a', newText: 'b' }
    assert.deepEqual(prepare({ path: 'f', edits: [{ oldText: 'a', newText: 'b' }] }), flat)
    assert.deepEqual(prepare({ path: 'f', edits: { oldText: 'a', newText: 'b' } }), flat)
    assert.deepEqual(
      prepare({ path: 'f', edits: JSON.stringify([{ oldText: 'a', newText: 'b' }]) }),
      flat,
    )
    assert.deepEqual(prepare({ file_path: 'f', old_string: 'a', new_string: 'b' }), flat)
    assert.deepEqual(prepare({ path: 'f', create: 'x' }), { path: 'f', content: 'x' })
    assert.deepEqual(prepare({ path: 'f', rewrite: 'x' }), { path: 'f', content: 'x' })
  })

  it('applies a batch a model sends anyway in order, all or nothing', async () => {
    const { run, tools, toolPath } = extWith()
    const prepare = /** @type {{ prepareArguments: (args: unknown) => any }} */ (tools.edit)
      .prepareArguments
    writeFileSync(toolPath('f.txt'), 'a\nb\n')
    await run(
      prepare({
        path: 'f.txt',
        edits: [
          { oldText: 'a', newText: 'A' },
          { oldText: 'b', newText: 'B' },
        ],
      }),
    )
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'A\nB\n')
    await assert.rejects(() =>
      run(
        prepare({
          path: 'f.txt',
          edits: [
            { oldText: 'A', newText: 'x' },
            { oldText: 'missing', newText: 'y' },
          ],
        }),
      ),
    )
    assert.equal(readFileSync(toolPath('f.txt'), 'utf8'), 'A\nB\n')
  })
})
