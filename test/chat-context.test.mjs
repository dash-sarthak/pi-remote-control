import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PI_PREAMBLE, chatContextExtension, chatMode, framePrompt } from '../src/chat-context.mjs'

const HOME = '/home/u'
const CONVERSATIONS = '/home/u/conversations'
const FRIDAY = new Date('2026-12-04T08:00:00Z')

/** A system prompt the way pi renders it: preamble first, then tagged sections. */
const piPrompt = `${PI_PREAMBLE}\n\n<tools>\n- read: Read files\n</tools>\n\n<cwd>\n/x\n</cwd>`

/**
 * @param {string} cwd
 * @param {string} [prompt]
 */
const framed = (cwd, prompt = piPrompt) =>
  framePrompt(prompt, {
    mode: chatMode(cwd, CONVERSATIONS),
    cwd,
    home: HOME,
    now: FRIDAY,
    timeZone: 'Asia/Kolkata',
  })

describe('which mode a chat runs in', () => {
  it('is a conversation in the conversations folder and a project anywhere else', () => {
    assert.equal(chatMode(CONVERSATIONS, CONVERSATIONS), 'conversation')
    assert.equal(chatMode(`${CONVERSATIONS}/`, CONVERSATIONS), 'conversation')
    assert.equal(chatMode('/home/u/projects/pichat', CONVERSATIONS), 'project')
    assert.equal(chatMode(HOME, CONVERSATIONS), 'project')
  })
})

describe('the environment every chat is told about', () => {
  for (const cwd of [CONVERSATIONS, '/home/u/projects/pichat']) {
    it(`names PiChat, the phone, Termux, the shared folders and today's date (${cwd})`, () => {
      const prompt = framed(cwd)
      for (const fact of [
        'PiChat',
        'Android phone',
        'Termux',
        'pkg',
        'Never restart or kill pi-serve',
        '~/shared/inbox',
        '~/shared/renders',
        'Friday, 4 December 2026 (Asia/Kolkata)',
      ]) {
        assert.ok(prompt.includes(fact), `missing: ${fact}`)
      }
    })
  }

  it('asks for plain writing in every chat: no em-dashes, no fancy words, no repeats', () => {
    for (const cwd of [CONVERSATIONS, '/home/u0_a476/projects/pichat']) {
      const prompt = framed(cwd)
      for (const rule of ['No em-dashes', 'Plain, boring sentences', 'do not repeat']) {
        assert.ok(prompt.includes(rule), `missing: ${rule}`)
      }
    }
  })

  it('keeps every section pi rendered', () => {
    const prompt = framed(CONVERSATIONS)
    assert.ok(prompt.includes('<tools>\n- read: Read files\n</tools>'))
    assert.ok(prompt.includes('<cwd>\n/x\n</cwd>'))
  })
})

describe('a conversation', () => {
  it("replaces pi's coding-assistant opening, so a question is not read as a coding task", () => {
    const prompt = framed(CONVERSATIONS)
    assert.ok(!prompt.includes(PI_PREAMBLE))
    assert.ok(prompt.startsWith("You're pi, chatting with the user in PiChat"))
  })

  it('asks for full effort: real research with sources, and scripts when they help', () => {
    const prompt = framed(CONVERSATIONS)
    for (const ask of ['full effort', 'cite', 'scripts', 'scratch workspace', 'not a codebase']) {
      assert.ok(prompt.includes(ask), `missing: ${ask}`)
    }
  })
})

describe('a project', () => {
  it("keeps pi's coding opening and names the project folder", () => {
    const prompt = framed('/home/u/projects/pichat')
    assert.ok(prompt.startsWith(PI_PREAMBLE))
    assert.ok(prompt.includes('~/projects/pichat'))
    assert.ok(prompt.includes('AGENTS.md'))
    assert.ok(!prompt.includes('not a codebase'))
  })
})

describe('a system prompt pi did not write the usual way', () => {
  it('keeps a custom opening and still adds the environment and mode', () => {
    const prompt = framed(CONVERSATIONS, 'Custom SYSTEM.md opening.\n\n<cwd>\n/x\n</cwd>')
    assert.ok(prompt.startsWith('Custom SYSTEM.md opening.'))
    assert.ok(prompt.includes('PiChat'))
    assert.ok(prompt.includes('not a codebase'))
  })
})

describe('the chat-context pi extension', () => {
  it("frames the system prompt before every reply from the chat's own folder", async () => {
    /** @type {Map<string, Function>} */
    const handlers = new Map()
    const extension = chatContextExtension({
      conversationsDir: CONVERSATIONS,
      home: HOME,
      now: () => FRIDAY,
      timeZone: 'Asia/Kolkata',
    })
    await extension({
      on: (/** @type {string} */ name, /** @type {Function} */ fn) => handlers.set(name, fn),
    })
    const handler = handlers.get('before_agent_start')
    assert.ok(handler !== undefined)
    const result = await handler({ systemPrompt: piPrompt }, { cwd: CONVERSATIONS })
    assert.equal(result.systemPrompt, framed(CONVERSATIONS))
  })
})
