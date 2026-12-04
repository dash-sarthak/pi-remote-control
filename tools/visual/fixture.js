import { buildSkeleton, renderApp } from '../../public/render.js'
import { isPinnedToBottom, isScrolledUnder } from '../../public/scroll.js'
import * as s from '../../public/state.js'

const HOME = '/data/data/com.termux/files/home'
const SCRATCH = `${HOME}/conversations`

/** A booted state with a remembered project directory and a few recents. */
export const booted = () =>
  s.setRecents(
    s.setWorkspaces(s.initialState(), [SCRATCH, `${HOME}/projects/pichat`], SCRATCH, HOME),
    [
      { id: 'r1', title: 'why is the build red?', modified: Date.now() - 4 * 60_000, cwd: `${HOME}/projects/pichat` },
      { id: 'r2', title: "what's the time in ohio right now", modified: Date.now() - 3 * 3_600_000, cwd: SCRATCH },
      { id: 'r3', title: 'plan the APK shell', modified: Date.now() - 2 * 86_400_000, cwd: `${HOME}/projects/pichat` },
    ],
  )

export const transcript = [
  {
    role: 'user',
    text: 'why is the build red?',
    images: [
      {
        data: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAl0lEQVR4nO3QMREAIBDAsPeFO0SzgowMdMje66x97s9GB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoD1wkSKGOtOOZgAAAABJRU5ErkJggg==',
        mimeType: 'image/png',
      },
    ],
  },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', text: 'Check the gate output first, then the file it names.' },
      { type: 'toolCall', id: 't1', name: 'bash', args: { command: 'just check 2>&1 | tail -20' } },
      { type: 'toolCall', id: 't2', name: 'bash', args: { command: 'git status --short' } },
    ],
  },
  { role: 'toolResult', toolCallId: 't1', text: "src/server.mjs(24,3): error TS7006: Parameter 'res' implicitly has an 'any' type.", isError: true, durationMs: 4100 },
  { role: 'toolResult', toolCallId: 't2', text: Array.from({ length: 40 }, (_, i) => `-rw-------. 1 u0_a476 u0_a476  ${i}  Nov 30 10:52 file-${i}.txt`).join('\n'), isError: false, durationMs: 60 },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', text: 'Annotation lost in a refactor.\n# ────────────────────────────────────────────────────────────────────────\n# LEVEL 4 — no Python frame per item at all' },
      { type: 'toolCall', id: 't3', name: 'read', args: { path: 'src/server.mjs' } },
    ],
  },
  { role: 'toolResult', toolCallId: 't3', text: 'const sendJson = (res, status, body) => {', isError: false, durationMs: 10 },
  {
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: 'The typecheck fails in `server.mjs` — the **res** parameter lost its JSDoc annotation.\n\n| Gate | Tool | Status |\n| --- | :---: | ---: |\n| format | prettier | ok |\n| typecheck | tsc | **red** |\n| tests | node:test | ok |\n\n```python\ndef level4_map(data=DATA):\n    # C-level map, zero bytecode per element and a long trailing comment line\n    return sum(map(mul, data, data))  # 42\n```\n\n- add the `@param` back\n- run `just check`',
      },
    ],
  },
]

/**
 * @param {ReturnType<typeof s.initialState>} state
 */
export const show = (state) => {
  const refs = buildSkeleton(document.querySelector('#app'))
  renderApp(refs, state, {
    pinned: true,
    greeting: 'Good afternoon',
    now: Date.now(),
  })
  const atBottom = isPinnedToBottom(refs.transcript)
  refs.chatPane.style.setProperty(
    '--composer-h',
    `${refs.composer.getBoundingClientRect().height}px`,
  )
  if (atBottom) refs.transcript.scrollTop = refs.transcript.scrollHeight
  // the chat fixtures are pinned mid-transcript, so the header is raised
  refs.header.classList.toggle('raised', isScrolledUnder(refs.transcript))
}

/** The model a fresh session runs, as the wire carries it. */
export const MODEL = {
  provider: 'zai-coding-cn',
  id: 'glm-5.3',
  name: 'GLM 5.3',
  input: ['text'],
  thinkingLevels: ['low', 'high', 'max'],
}

/** A vision model, as the wire carries it. */
export const VISION = {
  provider: 'zai-coding-cn',
  id: 'glm-5.4',
  name: 'GLM 5.4',
  input: ['text', 'image'],
  thinkingLevels: ['off', 'minimal', 'low', 'medium', 'high'],
}

/** A tiny photo, as the wire carries it. */
export const PHOTO = {
  data: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAl0lEQVR4nO3QMREAIBDAsPeFO0SzgowMdMje66x97s9GB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoD1wkSKGOtOOZgAAAABJRU5ErkJggg==',
  mimeType: 'image/png',
}

/** A portrait 1:2 photo, as the wire carries it. */
export const TALL = {
  data: 'iVBORw0KGgoAAAANSUhEUgAAAQAAAAIACAIAAADi+CWsAAAFYElEQVR4nO3TQQkAMAzAwPp3NwbTMxl95OAE5JN590DWrBfAIgOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIM0ApBmANAOQZgDSDECaAUgzAGkGIO0DY2VKTRKHxr8AAAAASUVORK5CYII=',
  mimeType: 'image/png',
}

/** A landscape 2:1 photo, as the wire carries it. */
export const WIDE = {
  data: 'iVBORw0KGgoAAAANSUhEUgAAAgAAAAEACAIAAABK8lkwAAADn0lEQVR4nO3VMQ0AMAzAsALes2/wB6NHLBlAvsy7B4CgWS8AYIUBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAECUAQBEGQBAlAEARBkAQJQBAEQZAEDUBwWVJ/esnmw/AAAAAElFTkSuQmCC',
  mimeType: 'image/png',
}

export { s, HOME }
