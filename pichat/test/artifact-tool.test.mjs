import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createArtifactTool } from '../src/artifact-tool.mjs'
import { ARTIFACT_MARKER } from '../public/conversation.js'
import { createArtifactStore } from '../src/artifacts.mjs'

/** A minimal stand-in for the TypeBox module. */
const type = {
  /** @param {Record<string, unknown>} properties */
  Object: (properties) => ({ type: 'object', properties }),
  /** @param {Record<string, unknown>} [opts] */
  String: (opts) => ({ type: 'string', ...opts }),
  /** @param {Record<string, unknown>} schema */
  Optional: (schema) => ({ ...schema, optional: true }),
}

const root = mkdtempSync(join(tmpdir(), 'pichat-artifact-tool-spec-'))
after(() => rmSync(root, { recursive: true, force: true }))

/** The context pi hands a tool: its session manager knows the session id. */
const inSession = (/** @type {string} */ id) => ({ sessionManager: { getSessionId: () => id } })

describe('the artifact tool', () => {
  it('saves the code into the calling session and marks the result for the card', async () => {
    const artifacts = createArtifactStore(root)
    const tool = createArtifactTool({ type, artifacts })
    const result = await tool.execute(
      't1',
      { title: 'Leaf', language: 'react', code: 'export default () => <p>leaf</p>' },
      undefined,
      undefined,
      inSession('live-1'),
    )
    assert.equal(result.isError, undefined)
    const text = result.content[0]?.text ?? ''
    const marked = text.match(new RegExp(`${ARTIFACT_MARKER} ([0-9a-f-]{36})`))
    assert.ok(marked, `the result carries ${ARTIFACT_MARKER} <id>`)
    if (marked === null || marked[1] === undefined) return
    const found = await artifacts.find(marked[1])
    assert.equal(found?.title, 'Leaf')
    assert.equal(found?.language, 'react')
    assert.equal(found?.source, 'export default () => <p>leaf</p>')
  })

  it('refuses a language it cannot render, keeping nothing', async () => {
    const artifacts = createArtifactStore(root)
    const tool = createArtifactTool({ type, artifacts })
    const result = await tool.execute(
      't1',
      { title: 'X', language: 'svelte', code: '<x/>' },
      undefined,
      undefined,
      inSession('live-2'),
    )
    assert.equal(result.isError, true)
    const text = result.content[0]?.text ?? ''
    assert.match(text, /svelte/)
    assert.equal(existsSync(join(root, 'live-2')), false)
  })

  it('fails softly when the call carries no session', async () => {
    const tool = createArtifactTool({ type, artifacts: createArtifactStore(root) })
    const result = await tool.execute(
      't1',
      { title: 'X', language: 'html', code: '<p/>' },
      undefined,
      undefined,
      undefined,
    )
    const text = result.content[0]?.text ?? ''
    assert.equal(result.isError, true)
    assert.match(text, /session/i)
  })

  it('tells the model the contract: both languages, the export, no network', () => {
    const tool = createArtifactTool({ type, artifacts: createArtifactStore(root) })
    assert.match(tool.description, /export default/)
    assert.match(tool.description, /react/)
    assert.match(tool.description, /HTML/)
    assert.match(tool.description, /react-dom/)
    const parameters = /** @type {{ properties: Record<string, unknown> }} */ (tool.parameters)
    assert.deepEqual(Object.keys(parameters.properties).sort(), ['code', 'language', 'title'])
    assert.ok(tool.promptGuidelines.length > 0, 'carries prompt guidelines')
  })
})
