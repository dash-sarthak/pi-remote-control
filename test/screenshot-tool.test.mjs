import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createScreenshotTool } from '../src/screenshot-tool.mjs'

/** A minimal stand-in for the TypeBox module. */
const type = {
  /** @param {Record<string, unknown>} properties */
  Object: (properties) => ({ type: 'object', properties }),
  /** @param {Record<string, unknown>} [opts] */
  String: (opts) => ({ type: 'string', ...opts }),
  /** @param {Record<string, unknown>} schema */
  Optional: (schema) => ({ ...schema, optional: true }),
}

/**
 * The first bytes of a PNG: signature, then an IHDR chunk carrying the size.
 *
 * @param {number} width
 * @param {number} height
 */
const pngOf = (width, height) => {
  const png = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0)
  png.writeUInt32BE(13, 8)
  png.write('IHDR', 12, 'ascii')
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return png
}

/**
 * A tool over a fake broker that records requests and answers with `answer`.
 *
 * @param {(request: { fixture: string | null }) => Promise<Buffer>} answer
 */
const toolWith = (answer) => {
  /** @type {Array<{ fixture: string | null }>} */
  const requests = []
  const tool = createScreenshotTool({
    type,
    captures: {
      request: (request) => {
        requests.push(request)
        return answer(request)
      },
    },
    fixtures: async () => ['chat', 'models', 'photos'],
  })
  /** @param {Record<string, unknown>} params */
  const run = (params) => tool.execute('call-1', params, undefined, undefined, undefined)
  return { tool, requests, run }
}

/**
 * The text parts of a tool result, joined.
 *
 * @param {import('../src/screenshot-tool.mjs').ScreenshotResult} result
 */
const textOf = (result) =>
  result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(' ')

describe('the screenshot_app tool', () => {
  it('refuses the real app before asking it: the model sees fixtures only, never conversations', async () => {
    const { requests, run } = toolWith(async () => pngOf(1264, 2780))
    const result = await run({})
    assert.equal(result.isError, true)
    assert.match(textOf(result), /fixture/)
    assert.deepEqual(requests, [])
  })

  it('hands the model a fixture as the phone renders it', async () => {
    const png = pngOf(1264, 2780)
    const { requests, run } = toolWith(async () => png)
    const result = await run({ fixture: 'models' })
    assert.deepEqual(requests, [{ fixture: 'models' }])
    assert.equal(result.isError, undefined)
    const image = result.content.find((part) => part.type === 'image')
    assert.deepEqual(image, { type: 'image', data: png.toString('base64'), mimeType: 'image/png' })
    assert.match(textOf(result), /1264×2780/)
  })

  it('shows and captures a named fixture page', async () => {
    const { requests, run } = toolWith(async () => pngOf(1264, 2780))
    const result = await run({ fixture: 'models' })
    assert.deepEqual(requests, [{ fixture: 'models' }])
    assert.match(textOf(result), /fixture "models"/)
  })

  it('names the fixtures there are when asked for one that is missing or not a plain name', async () => {
    const { requests, run } = toolWith(async () => pngOf(1, 1))
    for (const fixture of ['nope', '../../etc/passwd', 'Models']) {
      const result = await run({ fixture })
      assert.equal(result.isError, true)
      assert.match(textOf(result), /chat, models, photos/)
    }
    assert.deepEqual(requests, [])
  })

  it('reports a failed capture as a tool error', async () => {
    const { run } = toolWith(async () => {
      throw new Error('PiChat is not open on the phone')
    })
    const result = await run({ fixture: 'models' })
    assert.equal(result.isError, true)
    assert.match(textOf(result), /not open on the phone/)
  })

  it('tells the model to look at the screen before reasoning from css', () => {
    const { tool } = toolWith(async () => pngOf(1, 1))
    assert.equal(tool.name, 'screenshot_app')
    assert.match(tool.promptGuidelines.join(' '), /before/)
  })
})
