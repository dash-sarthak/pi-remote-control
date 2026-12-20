import { existsSync } from 'node:fs'
import { mkdir, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { editorlessOperations } from './editorless.mjs'
import { bashToolFor } from './shell-tool.mjs'
import { TITLE_PROMPT, cleanTitle, pickTitleModel, titleRequest } from './titles.mjs'
import { messageTitle, withoutDocumentContent } from '../public/documents.js'

/**
 * @typedef {import('./server.mjs').SessionHandle} SessionHandle
 * @typedef {import('./server.mjs').SessionsPort} SessionsPort
 */

/**
 * @typedef {import('../public/conversation.js').WireMessage} WireMessage
 * @typedef {import('../public/conversation.js').WireBlock} WireBlock
 * @typedef {import('../public/conversation.js').WireEvent} WireEvent
 * @typedef {import('../public/conversation.js').WireImage} WireImage
 * @typedef {{ type?: unknown, text?: unknown, thinking?: unknown, id?: unknown, name?: unknown, arguments?: unknown, data?: unknown, mimeType?: unknown }} PiBlock
 */

/**
 * @param {unknown} value
 * @returns {PiBlock[]}
 */
const blocksOf = (value) =>
  Array.isArray(value) ? value.filter((part) => part !== null && typeof part === 'object') : []

/**
 * @param {unknown} content a string, or an array of content blocks
 * @returns {string} the concatenated text blocks
 */
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : blocksOf(content)
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => String(part.text))
        .join('')

/**
 * Image blocks a user message or a tool result carries, with malformed
 * blocks dropped.
 *
 * @param {unknown} content a string, or an array of content blocks
 * @returns {WireImage[]}
 */
const imagesOf = (content) =>
  blocksOf(content)
    .filter((part) => part.type === 'image')
    .flatMap((part) => {
      const data = typeof part.data === 'string' ? part.data : null
      const mimeType = typeof part.mimeType === 'string' ? part.mimeType : null
      return data !== null && mimeType !== null ? [{ data, mimeType }] : []
    })

/**
 * @param {PiBlock} block
 * @returns {WireBlock | null}
 */
const wireBlock = (block) => {
  if (block.type === 'text') return { type: 'text', text: String(block.text ?? '') }
  if (block.type === 'thinking') return { type: 'thinking', text: String(block.thinking ?? '') }
  if (block.type === 'toolCall') {
    const args =
      block.arguments !== null && typeof block.arguments === 'object' ? block.arguments : {}
    return {
      type: 'toolCall',
      id: String(block.id ?? ''),
      name: String(block.name ?? ''),
      args: /** @type {Record<string, unknown>} */ (args),
    }
  }
  return null
}

/**
 * The display diff a file edit hands back in its details, if any.
 *
 * @param {unknown} details a tool result's details
 * @returns {string | null}
 */
const diffOf = (details) =>
  details !== null &&
  typeof details === 'object' &&
  typeof (/** @type {{ diff?: unknown }} */ (details).diff) === 'string'
    ? /** @type {{ diff: string }} */ (details).diff
    : null

/**
 * Prune a pi message to what the UI renders; roles the UI does not show
 * become null.
 *
 * @param {{ role?: unknown, content?: unknown, stopReason?: unknown, errorMessage?: unknown, toolCallId?: unknown, isError?: unknown, durationMs?: unknown, details?: unknown, command?: unknown, output?: unknown, exitCode?: unknown, cancelled?: unknown, excludeFromContext?: unknown, truncated?: unknown, timestamp?: unknown }} message
 * @returns {WireMessage | null}
 */
export const wireMessage = (message) => {
  if (message.role === 'user') {
    /** @type {WireMessage} */
    const out = { role: 'user', text: textOf(message.content) }
    const images = imagesOf(message.content)
    if (images.length > 0) out.images = images
    return out
  }
  if (message.role === 'assistant') {
    /** @type {WireMessage} */
    const out = {
      role: 'assistant',
      content: blocksOf(message.content).flatMap((block) => wireBlock(block) ?? []),
    }
    if (typeof message.stopReason === 'string') out.stopReason = message.stopReason
    if (typeof message.errorMessage === 'string') out.errorMessage = message.errorMessage
    return out
  }
  if (message.role === 'toolResult') {
    /** @type {WireMessage} */
    const out = {
      role: 'toolResult',
      toolCallId: String(message.toolCallId ?? ''),
      text: textOf(message.content),
      isError: message.isError === true,
    }
    if (typeof message.durationMs === 'number') out.durationMs = message.durationMs
    const images = imagesOf(message.content)
    if (images.length > 0) out.images = images
    const diff = diffOf(message.details)
    if (diff !== null) out.diff = diff
    return out
  }
  if (message.role === 'bashExecution') {
    return {
      role: 'bash',
      command: String(message.command ?? ''),
      output: String(message.output ?? ''),
      exitCode: typeof message.exitCode === 'number' ? message.exitCode : null,
      cancelled: message.cancelled === true,
      excluded: message.excludeFromContext === true,
    }
  }
  return null
}

/**
 * A wire user message's fields without its role, for a `user_message` event.
 *
 * @param {{ role: 'user', text: string, images?: WireImage[] }} message
 * @returns {{ text: string, images?: WireImage[] }}
 */
const withoutRole = ({ role: _role, ...rest }) => rest

/** @type {Record<string, 'text' | 'thinking' | 'toolCall'>} */
const blockStarts = { text_start: 'text', thinking_start: 'thinking', toolcall_start: 'toolCall' }

/**
 * Add an elapsed-time event when each streamed thinking block ends. A
 * thought ends at the next block or message boundary; settling also closes
 * it so an interrupted response cannot leave a timer open. Other events
 * pass through in their original order.
 *
 * @param {() => number} now monotonic-enough clock, injectable for specs
 * @returns {(event: WireEvent) => WireEvent[]} the event, preceded by a
 *   `thinking_end` when it closes an active thought
 */
export const createThinkingTimer = (now = Date.now) => {
  /** @type {{ index: number, started: number } | null} */
  let active = null
  return (event) => {
    const boundary = ['block_start', 'message_start', 'message_end', 'settled'].includes(event.type)
    if (!boundary) return [event]
    /** @type {WireEvent[]} */
    const ended =
      active === null
        ? []
        : [
            {
              type: 'thinking_end',
              index: active.index,
              durationMs: Math.max(0, now() - active.started),
            },
          ]
    active = null
    if (
      event.type === 'block_start' &&
      event.kind === 'thinking' &&
      typeof event.index === 'number'
    ) {
      active = { index: event.index, started: now() }
    }
    return [...ended, event]
  }
}

/**
 * Map one pi event to the pichat wire protocol, dropping everything the UI
 * does not render.
 *
 * @param {any} event a pi AgentSession event
 * @returns {WireEvent | null}
 */
export const wireEvent = (event) => {
  if (event.type === 'bash_execution_update') {
    return { type: 'bash_output', id: String(event.id ?? ''), delta: String(event.delta ?? '') }
  }
  const role = event.message?.role
  if (event.type === 'message_start') return role === 'assistant' ? { type: 'message_start' } : null
  if (event.type === 'message_update') {
    const inner = event.assistantMessageEvent ?? {}
    const index = Number(inner.contentIndex ?? 0)
    const kind = blockStarts[inner.type]
    if (kind !== undefined) return { type: 'block_start', index, kind }
    if (inner.type === 'text_delta' || inner.type === 'thinking_delta') {
      return { type: 'block_delta', index, delta: String(inner.delta ?? '') }
    }
    return null
  }
  if (event.type === 'message_end') {
    if (role === 'user') {
      const message = wireMessage(event.message)
      return message?.role === 'user' ? { type: 'user_message', ...withoutRole(message) } : null
    }
    return role === 'assistant'
      ? { type: 'message_end', message: wireMessage(event.message) }
      : null
  }
  if (event.type === 'queue_update') {
    return {
      type: 'queue',
      messages: [...(event.steering ?? []), ...(event.followUp ?? [])].map(String),
    }
  }
  if (event.type === 'tool_execution_start') {
    return {
      type: 'tool_start',
      id: event.toolCallId,
      name: event.toolName,
      args: event.args ?? {},
    }
  }
  if (event.type === 'tool_execution_update') {
    return {
      type: 'tool_update',
      id: event.toolCallId,
      output: textOf(event.partialResult?.content),
    }
  }
  if (event.type === 'tool_execution_end') {
    /** @type {WireEvent} */
    const out = {
      type: 'tool_end',
      id: event.toolCallId,
      output: textOf(event.result?.content),
      isError: event.isError === true,
    }
    if (typeof event.durationMs === 'number') out.durationMs = event.durationMs
    const images = imagesOf(event.result?.content)
    if (images.length > 0) out.images = images
    const diff = diffOf(event.result?.details)
    if (diff !== null) out.diff = diff
    return out
  }
  if (event.type === 'agent_settled') return { type: 'settled' }
  if (event.type === 'thinking_level_changed') {
    return typeof event.level === 'string' ? { type: 'thinking', level: event.level } : null
  }
  return null
}

/**
 * Map a pi Model to the wire shape the UI reasons about.
 *
 * @param {any} model
 * @returns {{ provider: string, id: string, name: string, input: string[], thinkingLevels: string[] } | null}
 */
const modelInfo = (model) => {
  if (model === null || typeof model !== 'object') return null
  return {
    provider: String(model.provider ?? ''),
    id: String(model.id ?? ''),
    name: String(model.name ?? model.id ?? ''),
    input: Array.isArray(model.input)
      ? model.input.map((/** @type {any} */ each) => String(each))
      : [],
    thinkingLevels: thinkingLevelsOf(model),
  }
}

/** pi's canonical thinking levels, weakest first. */
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * The thinking levels a model supports, in pi's canonical order. A level
 * is supported when the model reasons and its level map does not mark it
 * null; "xhigh" and "max" additionally need an explicit mapping.
 *
 * @param {any} model
 * @returns {string[]}
 */
export const thinkingLevelsOf = (model) => {
  if (model === null || typeof model !== 'object' || model.reasoning !== true) return ['off']
  const map =
    model.thinkingLevelMap !== null && typeof model.thinkingLevelMap === 'object'
      ? model.thinkingLevelMap
      : {}
  return THINKING_LEVELS.filter((level) => {
    const mapped = map[level]
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return mapped !== undefined
    return true
  })
}

/**
 * Declare tools that return images to the model only while the session's
 * model can see images; a text-only model would get pictures it cannot
 * read. Leaves sessions without pi's active-tool controls alone.
 *
 * @param {{ model?: unknown, getActiveToolNames?(): string[], setActiveToolsByName?(names: string[]): void }} session
 * @param {string[]} visionTools
 */
const syncVisionTools = (session, visionTools) => {
  if (visionTools.length === 0 || !session.getActiveToolNames || !session.setActiveToolsByName) {
    return
  }
  const active = session.getActiveToolNames()
  const sees = modelInfo(session.model)?.input.includes('image') === true
  const others = active.filter((name) => !visionTools.includes(name))
  const next = sees ? [...others, ...visionTools] : others
  if (next.join() !== active.join()) session.setActiveToolsByName(next)
}

/**
 * Wrap a pi AgentSession in the pichat session-handle contract.
 *
 * @param {{ sessionId: string, subscribe(fn: (e: unknown) => void): () => void, prompt(text: string, options?: { images?: WireImage[] }): Promise<void>, abort(): Promise<void>, executeBash(command: string, onChunk: undefined, options: { id: string, excludeFromContext: boolean, operations?: import('./editorless.mjs').ShellOperations }): Promise<{ output: string, exitCode: number | undefined, cancelled: boolean }>, abortBash(): void, steer?(text: string, images?: WireImage[]): Promise<unknown>, clearQueue?(): { steering: string[], followUp: string[] }, messages: Array<{ role: string, content: unknown }>, model?: unknown, setModel(model: unknown): Promise<void>, thinkingLevel?: string, setThinkingLevel?(level: string): void, modelRuntime?: unknown, sessionName?: string, setSessionName?(name: string): void, getSessionStats(): Parameters<typeof usageOf>[0], getContextUsage(): Parameters<typeof usageOf>[1] }} session
 * @param {() => { find(provider: string, id: string): unknown }} registryOf the shared model registry
 * @param {string[]} visionTools tools to declare only while the model sees images
 * @param {() => import('./editorless.mjs').ShellOperations | undefined} shell the shell your
 *   commands run on, looked up per command; undefined leaves pi's default
 * @returns {SessionHandle}
 */
const wrapHandle = (session, registryOf, visionTools, shell) => {
  syncVisionTools(session, visionTools)
  return wrapSession(session, registryOf, visionTools, shell)
}

/**
 * @param {Parameters<typeof wrapHandle>[0]} session
 * @param {Parameters<typeof wrapHandle>[1]} registryOf
 * @param {string[]} visionTools
 * @param {Parameters<typeof wrapHandle>[3]} shell
 * @returns {SessionHandle}
 */
const wrapSession = (session, registryOf, visionTools, shell) => ({
  id: session.sessionId,
  subscribe(/** @type {import('./server.mjs').SessionListener} */ listener) {
    const timeThinking = createThinkingTimer()
    /** @param {unknown} model */
    const keyOf = (model) => {
      const info = modelInfo(model)
      return info === null ? '' : `${info.provider}/${info.id}`
    }
    let heardModel = keyOf(session.model)
    return session.subscribe((event) => {
      const wired = wireEvent(event)
      if (wired !== null) {
        for (const timed of timeThinking(wired)) listener(timed)
      }
      const model = keyOf(session.model)
      if (model === heardModel) return
      heardModel = model
      listener({ type: 'model', model: modelInfo(session.model) })
    })
  },
  prompt: (/** @type {string} */ text, /** @type {WireImage[] | undefined} */ images) =>
    session.prompt(text, images !== undefined && images.length > 0 ? { images } : undefined),
  model: async () => modelInfo(session.model),
  async setModel(/** @type {string} */ id, /** @type {string | undefined} */ provider) {
    const model = registryOf().find(provider ?? modelInfo(session.model)?.provider ?? '', id)
    if (model === undefined || model === null) throw new Error(`no such model: ${id}`)
    await session.setModel(model)
    syncVisionTools(session, visionTools)
  },
  abort: () => session.abort(),
  async bash(
    /** @type {string} */ command,
    /** @type {string} */ id,
    /** @type {boolean} */ excluded,
  ) {
    const operations = shell()
    const result = await session.executeBash(command, undefined, {
      id,
      excludeFromContext: excluded,
      ...(operations === undefined ? {} : { operations }),
    })
    return {
      output: result.output,
      exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
      cancelled: result.cancelled,
    }
  },
  abortBash: () => session.abortBash(),
  async steer(/** @type {string} */ text, /** @type {WireImage[] | undefined} */ images) {
    await session.steer?.(text, images !== undefined && images.length > 0 ? images : undefined)
  },
  async clearQueue() {
    const cleared = session.clearQueue?.()
    return cleared === undefined ? [] : [...cleared.steering, ...cleared.followUp]
  },
  thinkingLevel: async () =>
    typeof session.thinkingLevel === 'string' ? session.thinkingLevel : 'off',
  async setThinkingLevel(/** @type {string} */ level) {
    session.setThinkingLevel?.(level)
    return typeof session.thinkingLevel === 'string' ? session.thinkingLevel : 'off'
  },
  name: async () => session.sessionName ?? null,
  usage: async () => usageOf(session.getSessionStats(), session.getContextUsage()),
  async rename(/** @type {string} */ name) {
    session.setSessionName?.(name)
  },
  transcript: () =>
    Promise.resolve(session.messages.flatMap((message) => wireMessage(message) ?? [])),
})

/**
 * A chat's usage in the wire shape, from pi's session stats and context
 * usage.
 *
 * @param {{ userMessages: number, assistantMessages: number, toolCalls: number, tokens: { input: number, output: number, cacheRead: number, cacheWrite: number, total: number }, cost: number }} stats
 * @param {{ tokens: number | null, contextWindow: number, percent: number | null } | undefined} context
 *   undefined when pi does not know, such as right after compaction
 * @returns {import('./server.mjs').ChatUsage}
 */
export const usageOf = (stats, context) => ({
  context:
    context === undefined
      ? null
      : { tokens: context.tokens, window: context.contextWindow, percent: context.percent },
  tokens: {
    input: stats.tokens.input,
    output: stats.tokens.output,
    cacheRead: stats.tokens.cacheRead,
    cacheWrite: stats.tokens.cacheWrite,
    total: stats.tokens.total,
  },
  cost: stats.cost,
  messages: { user: stats.userMessages, assistant: stats.assistantMessages },
  toolCalls: stats.toolCalls,
})

/**
 * A path for `name` inside `dir` that no existing file occupies: the name
 * itself, else the name behind a millisecond timestamp and counter.
 *
 * @param {string} dir
 * @param {string} name
 * @returns {string}
 */
const freePath = (dir, name) => {
  let candidate = join(dir, name)
  for (let n = 1; existsSync(candidate); n++) candidate = join(dir, `${Date.now()}-${n}-${name}`)
  return candidate
}

/**
 * Build the sessions port backed by the installed pi SDK. The SDK module
 * is injected so the release directory is resolved by the caller and the
 * adapter stays testable without the package.
 *
 * @param {{ SessionManager: { create(cwd: string): Promise<{sessionId: string}>, list(cwd: string): Promise<Array<{id: string, name?: string, firstMessage: string, modified: Date, path: string, cwd?: string}>>, listAll(dir?: string): Promise<Array<{id: string, path: string, name?: string, firstMessage: string, modified: Date, cwd?: string}>>, open(path: string): Promise<{sessionId: string}> }, createAgentSession(opts: { sessionManager: unknown, customTools?: unknown[] }): Promise<{ session: unknown }>, ModelRegistry: new (runtime: unknown) => { find(provider: string, id: string): unknown, getAll(): unknown[] } }} pi
 * @param {{ customTools?: unknown[], extensions?: unknown[], visionTools?: string[], trashDir?: string, settingsDefault?: () => { provider?: string, id?: string }, shellPath?: string }} [options]
 *   custom tool definitions registered on every session this port creates
 *   or opens; pi extensions loaded into each of them; the directory `trash` moves session files into;
 *   the default model pi's settings name for new sessions; and `shellPath`,
 *   the shell every command runs on — the model's `bash` tool and the
 *   user's own commands alike — bound in place of pi's own lookup
 * @returns {Omit<SessionsPort, 'search'>} everything but chat search,
 *   which the session index provides
 */
export const createPiSessions = (pi, options = {}) => {
  /** @type {{ find(provider: string, id: string): unknown, getAll(): unknown[] } | null} */
  let registry = null
  /** @type {Promise<any> | null} */
  let titleRegistry = null
  /** @type {import('./server.mjs').TitleUsage} */
  let titleUsage = { calls: 0, input: 0, output: 0, total: 0, cost: 0 }
  /**
   * Pi's own shell for a session's commands — the shell pi-serve resolved —
   * with editors turned off; pi's default when the SDK offers no shell
   * factory.
   *
   * @returns {import('./editorless.mjs').ShellOperations | undefined}
   */
  const editorlessShell = () => {
    const local = /** @type {any} */ (pi).createLocalBashOperations
    if (typeof local !== 'function') return undefined
    return editorlessOperations(
      local(options.shellPath === undefined ? {} : { shellPath: options.shellPath }),
    )
  }
  /** A model registry of its own for naming chats, built once from pi's settings. */
  const titleRegistryOf = () => {
    titleRegistry ??= /** @type {any} */ (pi).ModelRuntime.create().then(
      (/** @type {unknown} */ runtime) => new pi.ModelRegistry(runtime),
    )
    return /** @type {Promise<any>} */ (titleRegistry)
  }
  /**
   * The shared model registry, built from the first live session's model
   * runtime so it always reflects the settings that session runs with.
   *
   * @param {any} session
   */
  const registryOf = (session) => {
    if (registry === null) registry = new pi.ModelRegistry(session.modelRuntime)
    return registry
  }
  /**
   * Options for createAgentSession, carrying any configured custom tools
   * and, when extensions are configured, a resource loader for the chat's
   * folder that loads them alongside everything pi discovers itself. The
   * resolved shell comes first: it replaces pi's own `bash` tool by name.
   *
   * @param {unknown} sessionManager
   * @param {string | undefined} cwd the folder the chat runs in
   * @returns {Promise<{ sessionManager: unknown, customTools?: unknown[], resourceLoader?: unknown }>}
   */
  const sessionOpts = async (sessionManager, cwd) => {
    /** @type {{ sessionManager: unknown, customTools?: unknown[], resourceLoader?: unknown }} */
    const opts = { sessionManager }
    const bash =
      cwd === undefined
        ? undefined
        : bashToolFor(/** @type {any} */ (pi), { cwd, shellPath: options.shellPath })
    const customTools = [...(bash === undefined ? [] : [bash]), ...(options.customTools ?? [])]
    if (bash !== undefined || options.customTools !== undefined) opts.customTools = customTools
    if (options.extensions !== undefined && cwd !== undefined) {
      const loader = new /** @type {any} */ (pi).DefaultResourceLoader({
        cwd,
        agentDir: /** @type {any} */ (pi).getAgentDir(),
        extensionFactories: options.extensions,
      })
      await loader.reload()
      opts.resourceLoader = loader
    }
    return opts
  }
  return {
    async list(/** @type {string} */ cwd) {
      const infos = await pi.SessionManager.list(cwd)
      return infos.map((info) => ({
        id: info.id,
        title: info.name ?? messageTitle(info.firstMessage),
        modified: info.modified.getTime(),
      }))
    },
    async listModels(/** @type {string} */ provider) {
      /** @type {{ find(provider: string, id: string): unknown, getAll(): unknown[] }} */
      const models = registry ?? (await titleRegistryOf())
      return models
        .getAll()
        .filter((/** @type {any} */ model) => model.type === 'chat' && model.provider === provider)
        .map((/** @type {any} */ model) => modelInfo(model))
        .flatMap((model) => (model === null ? [] : [model]))
    },
    async defaultModel() {
      const named = options.settingsDefault?.()
      if (named?.provider === undefined || named.id === undefined) return null
      /** @type {{ find(provider: string, id: string): unknown, getAll(): unknown[] }} */
      const models = registry ?? (await titleRegistryOf())
      return modelInfo(models.find(named.provider, named.id))
    },
    async create(/** @type {string} */ cwd) {
      const sessionManager = await pi.SessionManager.create(cwd)
      const { session } = await pi.createAgentSession(await sessionOpts(sessionManager, cwd))
      registryOf(/** @type {any} */ (session))
      return wrapHandle(
        /** @type {any} */ (session),
        () => registryOf(/** @type {any} */ (session)),
        options.visionTools ?? [],
        editorlessShell,
      )
    },
    async open(/** @type {string} */ id) {
      const all = await pi.SessionManager.listAll()
      const info = all.find((entry) => entry.id === id)
      if (info === undefined) throw new Error(`no session with id ${id}`)
      const sessionManager = await pi.SessionManager.open(info.path)
      const { session } = await pi.createAgentSession(
        await sessionOpts(
          sessionManager,
          info.cwd ?? /** @type {any} */ (sessionManager).getCwd?.(),
        ),
      )
      registryOf(/** @type {any} */ (session))
      return wrapHandle(
        /** @type {any} */ (session),
        () => registryOf(/** @type {any} */ (session)),
        options.visionTools ?? [],
        editorlessShell,
      )
    },
    async suggestTitle(/** @type {string} */ firstMessage) {
      try {
        const models = await titleRegistryOf()
        const model = pickTitleModel(
          /** @type {Array<{ id: string, type?: string }>} */ (models.getAvailable()).filter(
            (candidate) => candidate.type === undefined || candidate.type === 'chat',
          ),
        )
        if (model === undefined) return null
        const reply = await models
          .streamSimple(
            model,
            {
              systemPrompt: TITLE_PROMPT,
              messages: [
                {
                  role: 'user',
                  content: [{ type: 'text', text: titleRequest(firstMessage) }],
                  timestamp: Date.now(),
                },
              ],
            },
            { maxTokens: 64, reasoning: 'off' },
          )
          .result()
        const used = reply.usage
        titleUsage = {
          calls: titleUsage.calls + 1,
          input: titleUsage.input + (used?.input ?? 0),
          output: titleUsage.output + (used?.output ?? 0),
          total: titleUsage.total + (used?.totalTokens ?? 0),
          cost: titleUsage.cost + (used?.cost?.total ?? 0),
        }
        if (reply.stopReason === 'error' || reply.stopReason === 'aborted') return null
        const text = /** @type {Array<{ type: string, text?: string }>} */ (reply.content)
          .flatMap((block) =>
            block.type === 'text' && block.text !== undefined ? [block.text] : [],
          )
          .join('')
        return cleanTitle(text)
      } catch {
        return null
      }
    },
    titleUsage: () => ({ ...titleUsage }),
    async namingCandidates(
      /** @type {{ includeNamed?: boolean }} */ { includeNamed = false } = {},
    ) {
      const all = await pi.SessionManager.listAll()
      return all
        .filter((info) => includeNamed || info.name === undefined || info.name.trim() === '')
        .map((info) => ({ id: info.id, firstMessage: withoutDocumentContent(info.firstMessage) }))
    },
    async renameStored(/** @type {string} */ id, /** @type {string} */ name) {
      const info = (await pi.SessionManager.listAll()).find((entry) => entry.id === id)
      if (info === undefined) return false
      const manager = /** @type {any} */ (await pi.SessionManager.open(info.path))
      manager.appendSessionInfo(name)
      return true
    },
    async trash(/** @type {string} */ id) {
      const info = (await pi.SessionManager.listAll()).find((entry) => entry.id === id)
      if (info === undefined) return false
      if (options.trashDir === undefined) throw new Error('no trash directory configured')
      await mkdir(options.trashDir, { recursive: true })
      await rename(info.path, freePath(options.trashDir, basename(info.path)))
      const artifacts = join(dirname(dirname(info.path)), id)
      if (existsSync(artifacts)) await rename(artifacts, freePath(options.trashDir, id))
      return true
    },
    async listTrash() {
      if (options.trashDir === undefined) return []
      const infos = await pi.SessionManager.listAll(options.trashDir)
      const chats = await Promise.all(
        infos.map(async (info) => ({
          id: info.id,
          title: info.name ?? messageTitle(info.firstMessage),
          modified: info.modified.getTime(),
          cwd: info.cwd ?? '',
          trashedAt: (await stat(info.path)).ctimeMs,
        })),
      )
      return chats.sort((a, b) => b.trashedAt - a.trashedAt)
    },
    async restore(/** @type {string} */ id) {
      if (options.trashDir === undefined) return false
      const info = (await pi.SessionManager.listAll(options.trashDir)).find(
        (entry) => entry.id === id,
      )
      if (info === undefined) return false
      const manager = /** @type {any} */ (await pi.SessionManager.create(info.cwd || homedir()))
      const home = /** @type {string} */ (manager.getSessionDir())
      await mkdir(home, { recursive: true })
      await rename(info.path, freePath(home, basename(info.path)))
      const trashedArtifacts = join(dirname(info.path), id)
      if (existsSync(trashedArtifacts)) {
        await rename(trashedArtifacts, join(dirname(home), id))
      }
      return true
    },
    async recent(/** @type {number} */ limit) {
      const all = await pi.SessionManager.listAll()
      return all
        .slice()
        .sort((a, b) => b.modified.getTime() - a.modified.getTime())
        .slice(0, limit)
        .map((info) => ({
          id: info.id,
          title: info.name ?? messageTitle(info.firstMessage),
          modified: info.modified.getTime(),
          cwd: info.cwd ?? '',
        }))
    },
  }
}
