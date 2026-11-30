import assert from 'node:assert/strict'
const realFetch = globalThis.fetch
globalThis.fetch = (input, init) => realFetch(new URL(input, 'http://127.0.0.1:7777'), init)
const { openSession, streamPrompt } = await import('../../public/api.js')
import { appendDelta, beginTurn, initialState, settle, toolEnd, toolStart } from '../../public/state.js'

const home = process.env.HOME
const id = await openSession(`${home}/projects/pitalk`, null)
const text = 'Reply with exactly one word: pong'
let state = beginTurn(initialState(), text)
await streamPrompt(id, text, (frame) => {
  if (frame.event === 'delta') state = appendDelta(state, String(frame.data.text ?? ''))
  if (frame.event === 'tool' && frame.data.phase === 'start') state = toolStart(state, String(frame.data.name))
  if (frame.event === 'tool' && frame.data.phase === 'end') state = toolEnd(state, String(frame.data.name))
  if (frame.event === 'settled') state = settle(state)
})
const reply = state.messages.find((m) => m.role === 'assistant')
assert.equal(state.status, 'idle', 'turn must settle')
assert.match(reply?.text ?? '', /pong/i, 'assistant reply must contain pong')
console.log('UI smoke PASS — streamed reply:', JSON.stringify(reply?.text))
