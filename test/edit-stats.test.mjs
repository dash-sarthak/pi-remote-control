import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { collectStats, formatStats } from '../src/edit-stats.mjs'

const phases = [
  { name: 'before', from: '2026-01-01T00:00:00Z' },
  { name: 'after', from: '2026-02-01T00:00:00Z' },
]

/**
 * @param {string} timestamp
 * @param {Array<{ name: string, arguments: Record<string, unknown> }>} calls
 * @param {Record<string, number>} [usage]
 */
const turn = (timestamp, calls, usage = { input: 100, cacheRead: 1000, output: 10 }) => ({
  timestamp,
  message: {
    role: 'assistant',
    content: calls.map((call, i) => ({ type: 'toolCall', id: `${timestamp}-${i}`, ...call })),
    usage: { ...usage, cost: { total: 0.01 } },
  },
})

/**
 * @param {string} timestamp
 * @param {string} id
 * @param {string} toolName
 * @param {string} text
 * @param {boolean} [isError]
 */
const result = (timestamp, id, toolName, text, isError = false) => ({
  timestamp,
  message: {
    role: 'toolResult',
    toolCallId: id,
    toolName,
    isError,
    content: [{ type: 'text', text }],
  },
})

/** @param {string} timestamp */
const prompt = (timestamp) => ({ timestamp, message: { role: 'user', content: 'do it' } })

/**
 * @param {Record<string, import('../src/edit-stats.mjs').PhaseStats>} stats
 * @param {string} name
 */
const phaseOf = (stats, name) => {
  const phase = stats[name]
  assert.ok(phase, `no phase ${name}`)
  return phase
}

const edit = (/** @type {Record<string, unknown>} */ args) => ({ name: 'edit', arguments: args })

describe('edit stats', () => {
  it('counts edit calls, successes and failures by kind, per phase', () => {
    const t = '2026-02-02T00:00:00Z'
    const stats = collectStats(
      [
        {
          cwd: '/home/u/proj',
          entries: [
            prompt(t),
            turn(t, [
              edit({ path: 'a', oldText: 'x', newText: 'y' }),
              edit({ path: 'b', oldText: 'x', newText: 'y' }),
              edit({ path: 'c', oldText: 'x', newText: 'y' }),
            ]),
            result(
              t,
              `${t}-0`,
              'edit',
              'Edited a.\n- oldText matched ignoring whitespace/quote differences',
            ),
            result(t, `${t}-1`, 'edit', 'edit: oldText not found — …\nNothing was written.', true),
            result(t, `${t}-2`, 'edit', 'edit: oldText matches 2 places (lines 1, 3)', true),
          ],
        },
      ],
      phases,
    )
    const after = phaseOf(stats, 'after')
    assert.equal(after.editCalls, 3)
    assert.equal(after.editOk, 1)
    assert.deepEqual(after.errors, { notFound: 1, ambiguous: 1 })
    assert.equal(after.loose, 1)
    assert.equal(after.editTurns, 1)
    assert.equal(after.changes, 3)
    assert.equal(after.prompts, 1)
    assert.equal(phaseOf(stats, 'before').editCalls, 0)
  })

  it('counts every change of a batched call, and old tool refusals and broken arguments', () => {
    const t = '2026-01-02T00:00:00Z'
    const stats = collectStats(
      [
        {
          cwd: '/p',
          entries: [
            turn(t, [
              edit({
                path: 'a',
                edits: [
                  { oldText: 'x', newText: 'y' },
                  { oldText: 'z', newText: 'w' },
                ],
              }),
              edit({}),
              edit({ path: 'b', oldText: 'q', newText: 'r' }),
            ]),
            result(t, `${t}-0`, 'edit', 'Successfully replaced 2 block(s) in a.'),
            result(t, `${t}-1`, 'edit', 'Invalid arguments for tool "edit": Expected', true),
            result(t, `${t}-2`, 'edit', 'read-guard: edit blocked — b has not been read', true),
          ],
        },
      ],
      phases,
    )
    assert.equal(phaseOf(stats, 'before').changes, 4)
    assert.deepEqual(phaseOf(stats, 'before').errors, { arguments: 1, refused: 1 })
  })

  it('counts bash edits the guard refused, and file writes through write', () => {
    const t = '2026-02-02T00:00:00Z'
    const stats = collectStats(
      [
        {
          cwd: '/p',
          entries: [
            turn(t, [
              { name: 'bash', arguments: { command: "sed -i 's/a/b/' f" } },
              { name: 'write', arguments: { path: 'f', content: 'x' } },
            ]),
            result(t, `${t}-0`, 'bash', 'edit-guard: sed -i rewrites files in place.', true),
            result(t, `${t}-1`, 'write', 'Successfully wrote 1 bytes'),
          ],
        },
      ],
      phases,
    )
    assert.equal(phaseOf(stats, 'after').guardRefusals, 1)
    assert.equal(phaseOf(stats, 'after').writeCalls, 1)
  })

  it('sums token usage for all turns and for turns that edit', () => {
    const t = '2026-02-02T00:00:00Z'
    const stats = collectStats(
      [
        {
          cwd: '/p',
          entries: [
            turn(t, [edit({ path: 'a', oldText: 'x', newText: 'y' })], {
              input: 10,
              cacheRead: 90,
              output: 5,
            }),
            turn(t, [{ name: 'read', arguments: { path: 'a' } }], {
              input: 20,
              cacheRead: 80,
              output: 1,
            }),
          ],
        },
      ],
      phases,
    )
    assert.deepEqual(phaseOf(stats, 'after').tokens, {
      input: 30,
      cacheRead: 170,
      output: 6,
      cost: 0.02,
    })
    assert.equal(phaseOf(stats, 'after').editTurnContext, 100)
    assert.equal(phaseOf(stats, 'after').turns, 2)
  })

  it('leaves out sessions whose folder an exclusion matches', () => {
    const t = '2026-02-02T00:00:00Z'
    const stats = collectStats(
      [
        {
          cwd: '/home/u/tmp/edit-live-AB12',
          entries: [turn(t, [edit({ path: 'a', oldText: 'x', newText: 'y' })])],
        },
      ],
      phases,
      [/\/tmp\/edit-live-/],
    )
    assert.equal(phaseOf(stats, 'after').editCalls, 0)
  })

  it('reports success rate, changes per edit turn and tokens per prompt for each phase', () => {
    const t = '2026-02-02T00:00:00Z'
    const stats = collectStats(
      [
        {
          cwd: '/p',
          entries: [
            prompt(t),
            turn(t, [
              edit({ path: 'a', oldText: 'x', newText: 'y' }),
              edit({ path: 'b', oldText: 'x', newText: 'y' }),
            ]),
            result(t, `${t}-0`, 'edit', 'Edited a.'),
            result(t, `${t}-1`, 'edit', 'edit: oldText not found', true),
          ],
        },
      ],
      phases,
    )
    const text = formatStats(stats)
    assert.match(text, /after/)
    assert.match(text, /success\s+50\.0%/)
    assert.match(text, /changes per edit turn\s+2\.00/)
    assert.match(text, /not found 1/)
  })
})
