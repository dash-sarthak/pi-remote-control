import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createSearchTool } from '../src/search-tool.mjs'
import { VideoError } from '../src/youtube.mjs'

/**
 * A minimal stand-in for the TypeBox module, producing the plain schema
 * objects pi validates tool parameters against.
 */
const type = {
  /**
   * @param {Record<string, { optional?: boolean }>} properties
   */
  Object: (properties) => ({
    type: 'object',
    properties,
    required: Object.entries(properties)
      .filter(([, schema]) => schema.optional !== true)
      .map(([key]) => key),
  }),
  /**
   * @param {Record<string, unknown>} [opts]
   */
  String: (opts) => ({ type: 'string', ...opts }),
  /**
   * @param {{ optional?: boolean }} schema
   */
  Optional: (schema) => ({ ...schema, optional: true }),
}

/** @typedef {import('../src/youtube.mjs').SearchHit} SearchHit */

/** A hit like either source returns it.
 *
 * @param {string} id
 * @param {string} title
 */
const hit = (id, title) => ({
  id,
  url: `https://www.youtube.com/watch?v=${id}`,
  title,
  channel: '3Blue1Brown',
  durationSeconds: 1120,
  views: 19_313_056,
  published: '8 years ago',
})

/**
 * The two sources behind the tool, recording who was asked.
 *
 * @param {{
 *   hits?: SearchHit[],
 *   throws?: Error,
 *   ytdlpHits?: SearchHit[],
 *   ytdlpThrows?: Error,
 * }} [script]
 */
const sources = ({ hits = [], throws, ytdlpHits = [], ytdlpThrows } = {}) => {
  /** @type {{ youtube: number, ytdlp: number }} */
  const asked = { youtube: 0, ytdlp: 0 }
  return {
    asked,
    youtube: {
      search: async () => {
        asked.youtube += 1
        if (throws) throw throws
        return hits
      },
    },
    ytdlp: {
      search: async () => {
        asked.ytdlp += 1
        if (ytdlpThrows) throw ytdlpThrows
        return ytdlpHits
      },
    },
  }
}

/**
 * Run the tool once against a script.
 *
 * @param {Parameters<typeof sources>[0]} script
 * @param {string} [query]
 */
const searchWith = async (script = {}, query = 'neural networks') => {
  const built = sources(script)
  const search = createSearchTool({ type, youtube: built.youtube, ytdlp: built.ytdlp })
  const answer = await search.execute('call-1', { query }, undefined, undefined, undefined)
  return { answer, asked: built.asked }
}

describe('the youtube_search tool', () => {
  it('lists the hits, each with its length, reach and link, ready to watch', async () => {
    const { answer } = await searchWith({
      hits: [hit('aircAruvnKk', 'But what is a neural network?')],
    })
    assert.equal(answer.isError, undefined)
    const text = answer.content[0]?.text ?? ''
    assert.match(text, /But what is a neural network\?/)
    assert.match(text, /\[18:40\]/)
    assert.match(text, /3Blue1Brown/)
    assert.match(text, /19\.3M views/)
    assert.match(text, /8 years ago/)
    assert.match(text, /https:\/\/www\.youtube\.com\/watch\?v=aircAruvnKk/)
    assert.deepEqual(answer.details, { query: 'neural networks', source: 'youtube', hits: 1 })
  })

  it('asks youtube first and yt-dlp only when youtube fails', async () => {
    const { asked } = await searchWith({ hits: [hit('aircAruvnKk', 'Neural')] })
    assert.equal(asked.youtube, 1)
    assert.equal(asked.ytdlp, 0)
  })

  it('falls back to yt-dlp when youtube refuses, and says so', async () => {
    const { answer } = await searchWith({
      throws: new VideoError('network', 'YouTube did not answer'),
      ytdlpHits: [hit('dQw4w9WgXcQ', 'Never Gonna Give You Up')],
    })
    assert.equal(answer.isError, undefined)
    const text = answer.content[0]?.text ?? ''
    assert.match(text, /yt-dlp/)
    assert.match(text, /YouTube did not answer/)
    assert.match(text, /Never Gonna Give You Up/)
    assert.equal(answer.details?.source, 'yt-dlp')
  })

  it('cuts the list at ten', async () => {
    const { answer } = await searchWith({
      hits: Array.from({ length: 12 }, (_, index) => hit(`v${index}`, `Video ${index}`)),
    })
    const text = answer.content[0]?.text ?? ''
    assert.match(text, /\b10\./)
    assert.doesNotMatch(text, /\b11\./)
    assert.equal(answer.details?.hits, 10)
  })

  it('says what failed when both refuse', async () => {
    const { answer } = await searchWith({
      throws: new VideoError('network', 'YouTube did not answer'),
      ytdlpThrows: new Error('yt-dlp is not installed'),
    })
    assert.equal(answer.isError, true)
    const text = answer.content[0]?.text ?? ''
    assert.match(text, /YouTube did not answer/)
    assert.match(text, /yt-dlp is not installed/)
  })

  it('asks for the query when there is none', async () => {
    const { answer } = await searchWith({}, '')
    assert.equal(answer.isError, true)
    assert.match(answer.content[0]?.text ?? '', /query/)
  })
})
