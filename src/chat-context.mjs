/**
 * What every chat is told about where it runs, and how it should behave
 * in its mode. pi's default system prompt opens as a coding assistant and
 * says nothing about the phone, PiChat, the date or the chat's purpose;
 * this frames it, before every reply, from the chat's own folder.
 *
 * @typedef {'conversation' | 'project'} ChatMode
 */

/** The opening sentence pi renders when no custom SYSTEM.md replaces it. */
export const PI_PREAMBLE =
  'You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.'

const CONVERSATION_OPENING =
  "You're pi, chatting with the user in PiChat on their phone. You have real tools (web search, a shell, files), so use them fully: to research, think things through together, and get things done."

/**
 * @param {string} path
 * @returns {string} the path without trailing slashes
 */
const trimmed = (path) => path.replace(/\/+$/, '')

/**
 * @param {string} cwd the chat's working directory
 * @param {string} conversationsDir the default folder conversations run in
 * @returns {ChatMode}
 */
export const chatMode = (cwd, conversationsDir) =>
  trimmed(cwd) === trimmed(conversationsDir) ? 'conversation' : 'project'

/**
 * @param {string} path
 * @param {string} home
 * @returns {string} `path` with the home directory written as `~`
 */
const tilde = (path, home) =>
  trimmed(path) === trimmed(home)
    ? '~'
    : path.startsWith(`${trimmed(home)}/`)
      ? `~${path.slice(trimmed(home).length)}`
      : path

/**
 * @param {Date} now
 * @param {string} timeZone
 * @returns {string} e.g. "Friday, 4 December 2026 (Asia/Kolkata)"
 */
const today = (now, timeZone) =>
  `${new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone,
  }).format(now)} (${timeZone})`

/**
 * @param {Date} now
 * @param {string} timeZone
 * @returns {string}
 */
const environmentSection = (now, timeZone) => `<environment>
You're running inside PiChat, a chat app on the user's Android phone. The app talks to pi-serve, a server running in Termux on the same phone; your tools run there as the Termux user, with no root. Install packages with \`pkg\`. Never restart or kill pi-serve: you run inside it.
The user shares files with you through ~/shared/inbox (they drop files there) and ~/shared/renders (put finished outputs there so they can open them). Termux has no access to the rest of the phone's storage, by the user's choice.
The user reads your replies on a phone screen: use headings and short paragraphs, keep tables narrow.
Today is ${today(now, timeZone)}.
</environment>`

const styleSection = `<style>
How to write, in every chat:
- No em-dashes. Use a comma, a period, or two sentences.
- Plain, boring sentences. No fancy English, no jargon. Say "use" not "leverage", "start" not "embark".
- If something is already said or clearly implied, do not repeat it.
</style>`

const conversationSection = `<mode>
This is a conversation. Bring full effort and every tool you have.
- Research properly. For news, products, prices, or anything current or contested: run several searches, read the actual sources, cross-check them, note dates, and cite links. Say when sources disagree or something can't be verified.
- Do the work. Write and run scripts, download and process files, do calculations, check things on the phone. ~/conversations is your scratch workspace for this: create whatever files you need there.
- Match depth to the ask. A quick question gets a direct answer; "research X" or "help me pick Y" gets a thorough investigation and a clear recommendation.
- This is not a codebase. Don't treat questions as being about code or this folder's contents unless the user brings that up.
</mode>`

/**
 * @param {string} where the project folder, home written as `~`
 * @returns {string}
 */
const projectSection = (where) => `<mode>
This is a project chat: you're working as a coding agent in the project at ${where}. Follow its AGENTS.md (included below when it has one). Look before you change things, run the project's checks, and say what you verified.
</mode>`

/**
 * Frame pi's rendered system prompt for a chat: in a conversation, swap
 * pi's coding-assistant opening for a general one; in every chat, add the
 * environment and the mode right after the opening. A prompt that does
 * not open with pi's sentence (a custom SYSTEM.md) keeps its opening.
 * Everything pi rendered after the opening is kept as it was.
 *
 * @param {string} systemPrompt the prompt pi rendered for this turn
 * @param {{ mode: ChatMode, cwd: string, home: string, now: Date, timeZone: string }} chat
 * @returns {string}
 */
export const framePrompt = (systemPrompt, { mode, cwd, home, now, timeZone }) => {
  const split = systemPrompt.indexOf('\n\n')
  const opening = split === -1 ? systemPrompt : systemPrompt.slice(0, split)
  const rest = split === -1 ? '' : systemPrompt.slice(split)
  const lead = mode === 'conversation' && opening === PI_PREAMBLE ? CONVERSATION_OPENING : opening
  const modeSection =
    mode === 'conversation' ? conversationSection : projectSection(tilde(cwd, home))
  return `${lead}\n\n${environmentSection(now, timeZone)}\n\n${styleSection}\n\n${modeSection}${rest}`
}

/**
 * A pi extension that frames the system prompt before every reply, from
 * the chat's own folder. The date is read per reply, so the prompt only
 * changes when the day does and provider caching holds within a day.
 *
 * @param {{ conversationsDir: string, home: string, now?: () => Date, timeZone?: string }} options
 * @returns {(pi: { on(event: string, handler: Function): unknown }) => void}
 */
export const chatContextExtension =
  ({
    conversationsDir,
    home,
    now = () => new Date(),
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  }) =>
  (pi) => {
    pi.on(
      'before_agent_start',
      (/** @type {{ systemPrompt: string }} */ event, /** @type {{ cwd: string }} */ ctx) => ({
        systemPrompt: framePrompt(event.systemPrompt, {
          mode: chatMode(ctx.cwd, conversationsDir),
          cwd: ctx.cwd,
          home,
          now: now(),
          timeZone,
        }),
      }),
    )
  }
