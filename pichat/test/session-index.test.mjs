import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { documentBlock } from '../public/documents.js'
import { createSessionIndex, extractSession, snippet } from '../src/session-index.mjs'

/**
 * A pi session file as jsonl.
 * @param {string} id
 * @param {Array<Record<string, unknown>>} entries
 */
const sessionFile = (id, entries, cwd = '/home/u/projects/x') =>
  [{ type: 'session', version: 3, id, timestamp: '2026-12-01T00:00:00Z', cwd }, ...entries]
    .map((entry) => JSON.stringify(entry))
    .join('\n') + '\n'

/** @param {string} role @param {unknown[]} content */
const message = (role, content) => ({ type: 'message', message: { role, content } })

describe('extracting a session for search', () => {
  it('takes the id and directory from the header', () => {
    const session = extractSession(sessionFile('s1', [], '/tmp/demo'))
    assert.equal(session.id, 's1')
    assert.equal(session.cwd, '/tmp/demo')
  })

  it('titles an unnamed session by its first message, like the recents list', () => {
    const file = sessionFile('s1', [
      message('user', [{ type: 'text', text: 'why is the build red?' }]),
      message('user', [{ type: 'text', text: 'second question' }]),
    ])
    assert.equal(extractSession(file).title, 'why is the build red?')
  })

  it('reads a document by its name, not its whole text', () => {
    const block = documentBlock(
      { name: 'plan.md', kind: 'text', size: '1 KB', lines: 2, path: '/f/plan.md' },
      'confidential body',
    )
    const file = sessionFile('s1', [
      message('user', [{ type: 'text', text: `${block}\n\ntidy this` }]),
    ])
    const session = extractSession(file)
    assert.equal(session.title, 'tidy this')
    assert.match(session.text, /plan\.md/)
    assert.doesNotMatch(session.text, /confidential/)
  })

  it('titles a chat that began with only a document by the document', () => {
    const block = documentBlock(
      { name: 'plan.md', kind: 'text', size: '1 KB', lines: 2, path: '/f/plan.md' },
      'body',
    )
    const file = sessionFile('s1', [message('user', [{ type: 'text', text: `${block}\n\n` }])])
    assert.equal(extractSession(file).title, 'plan.md')
  })

  it('prefers the latest name pi gave the session', () => {
    const file = sessionFile('s1', [
      message('user', [{ type: 'text', text: 'first' }]),
      { type: 'session_info', name: 'old name' },
      { type: 'session_info', name: 'Build triage' },
    ])
    assert.equal(extractSession(file).title, 'Build triage')
  })

  it('indexes what was said, not thinking, tool calls or tool output', () => {
    const file = sessionFile('s1', [
      message('user', [{ type: 'text', text: 'please fix login' }]),
      message('assistant', [
        { type: 'thinking', thinking: 'secret musing' },
        { type: 'text', text: 'Fixed the session cookie.' },
        { type: 'toolCall', id: 't', name: 'bash', arguments: { command: 'grep needle' } },
      ]),
      message('toolResult', [{ type: 'text', text: 'needle in output' }]),
    ])
    const { text } = extractSession(file)
    assert.match(text, /please fix login/)
    assert.match(text, /Fixed the session cookie/)
    assert.doesNotMatch(text, /secret|needle/)
  })

  it('skips lines that are not valid json', () => {
    const file = `${sessionFile('s1', [message('user', [{ type: 'text', text: 'ok' }])])}{broken\n`
    assert.equal(extractSession(file).title, 'ok')
  })
})

describe('search snippets', () => {
  it('shows the first match in context, marking cut ends', () => {
    const text = `${'lead '.repeat(30)}the cookie   expired\nyesterday ${'tail '.repeat(40)}`
    const cut = snippet(text, 'cookie')
    assert.match(cut, /^…/)
    assert.match(cut, /…$/)
    assert.match(cut, /the cookie expired yesterday/, 'whitespace collapses')
    assert.ok(cut.length <= 140)
  })

  it('is empty when no word matches', () => {
    assert.equal(snippet('nothing relevant here', 'zebra'), '')
  })
})

describe('the session search index', () => {
  const root = mkdtempSync(join(tmpdir(), 'pichat-index-spec-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, '--home--'))
  mkdirSync(join(root, '--home-projects-x--'))
  const write = (
    /** @type {string} */ path,
    /** @type {string} */ body,
    /** @type {number} */ age,
  ) => {
    writeFileSync(join(root, path), body)
    const when = new Date(Date.UTC(2026, 11, 1) - age * 60_000)
    utimesSync(join(root, path), when, when)
  }
  write(
    '--home--/a.jsonl',
    sessionFile('a', [
      message('user', [{ type: 'text', text: 'India delimitation bill' }]),
      message('assistant', [{ type: 'text', text: 'It freezes seats at the 1971 census.' }]),
    ]),
    30,
  )
  write(
    '--home-projects-x--/b.jsonl',
    sessionFile('b', [
      message('user', [{ type: 'text', text: 'why is the build red?' }]),
      message('assistant', [{ type: 'text', text: 'The census of failing gates: typecheck.' }]),
    ]),
    10,
  )
  write('--home--/notes.txt', 'not a session', 1)

  /** @type {string[]} */
  const reads = []
  const index = createSessionIndex({
    root,
    readFile: (path) => {
      reads.push(path)
      return readFile(path, 'utf8')
    },
  })

  it('warms up ahead of the first search, which then reads nothing', async () => {
    await index.warm()
    const before = reads.length
    await index.search('census', 10)
    assert.ok(before > 0, 'warming reads the session files')
    assert.equal(reads.length, before, 'the first search finds them indexed')
  })

  it('finds chats by a typo in their title', async () => {
    const results = await index.search('delimtation', 10)
    assert.deepEqual(
      results.map((result) => result.id),
      ['a'],
    )
    assert.equal(results[0]?.title, 'India delimitation bill')
    assert.equal(results[0]?.cwd, '/home/u/projects/x')
  })

  it('ranks a title match above a content match, then newer first', async () => {
    write(
      '--home--/c.jsonl',
      sessionFile('c', [message('user', [{ type: 'text', text: 'census history' }])]),
      5,
    )
    const results = await index.search('census', 10)
    assert.deepEqual(
      results.map((result) => result.id),
      ['c', 'b', 'a'],
    )
  })

  it('returns a snippet for content matches and none for title-only ones', async () => {
    const results = await index.search('census', 10)
    assert.equal(results.find((result) => result.id === 'c')?.snippet, '')
    assert.match(results.find((result) => result.id === 'b')?.snippet ?? '', /census/)
  })

  it('needs every term of the query to match somewhere in a chat', async () => {
    assert.deepEqual(
      (await index.search('census typecheck', 10)).map((result) => result.id),
      ['b'],
    )
  })

  it('caps the number of results', async () => {
    assert.equal((await index.search('census', 2)).length, 2)
  })

  it('answers an empty query with nothing', async () => {
    assert.deepEqual(await index.search('  ', 10), [])
  })

  it('re-reads only files that changed since the last search', async () => {
    await index.search('census', 10)
    reads.length = 0
    write(
      '--home--/a.jsonl',
      sessionFile('a', [
        message('user', [{ type: 'text', text: 'India delimitation bill, again' }]),
      ]),
      1,
    )
    await index.search('census', 10)
    assert.deepEqual(reads, [join(root, '--home--/a.jsonl')])
  })

  it('forgets chats whose files are gone', async () => {
    rmSync(join(root, '--home--/c.jsonl'))
    assert.ok(!(await index.search('census', 10)).some((result) => result.id === 'c'))
  })
})
