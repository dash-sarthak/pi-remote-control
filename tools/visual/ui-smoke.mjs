import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
const realFetch = globalThis.fetch
const token = readFileSync(`${homedir()}/.pichat/identity/tools-token`, 'utf8').trim()
globalThis.fetch = (input, init) =>
  realFetch(new URL(input, 'https://127.0.0.1:7777'), {
    ...init,
    headers: { ...init?.headers, authorization: `Bearer ${token}` },
  })
const { attachStream, openSession, sendPrompt } = await import('../../public/api.js')
const { applyWire, beginTurn, initialState, newSession } = await import('../../public/state.js')
const { segments } = await import('../../public/conversation.js')

const cwd = `${process.env.HOME}/conversations`
const id = await openSession(cwd, null)
const text = 'Reply with exactly one word: pong'
let state = beginTurn(newSession(initialState(), id, cwd), text)
await sendPrompt(id, text)
const settled = await attachStream(id, (event) => (state = applyWire(state, event)), new AbortController().signal)
const reply = (turns) =>
  segments(turns)
    .filter((segment) => segment.kind === 'text')
    .map((segment) => segment.text)
    .join('')
assert.equal(settled, true, 'stream must reach settled')
assert.equal(state.status, 'idle', 'turn must settle')
assert.match(reply(state.turns), /pong/i, 'streamed reply must contain pong')
let reattached = newSession(initialState(), id, cwd)
await attachStream(id, (event) => (reattached = applyWire(reattached, event)), new AbortController().signal)
assert.deepEqual(segments(reattached.turns), segments(state.turns), 'a reattach must rebuild the same conversation')
console.log('UI smoke PASS — streamed reply:', JSON.stringify(reply(state.turns)))
