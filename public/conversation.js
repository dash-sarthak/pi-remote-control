import { splitDocuments } from './documents.js'

/**
 * The conversation model: pi's messages folded into turns of ordered
 * blocks. One model serves both a reopened transcript (`fromWire`) and a
 * live stream (`applyEvent`), so what streams is what reloads. Pure.
 *
 * @typedef {{ type: 'thinking', text: string, durationMs?: number }} ThinkingBlock
 *   `durationMs` is measured while the thought streams; old transcripts do not have it
 * @typedef {{ type: 'text', text: string }} TextBlock
 * @typedef {{
 *   type: 'tool', id: string, name: string, args: Record<string, unknown>,
 *   status: 'pending' | 'running' | 'done' | 'error', output: string, durationMs: number | null,
 *   images?: WireImage[], diff?: string,
 * }} ToolBlock
 *   `images` are what the tool handed back to the model, such as an app screenshot;
 *   `diff` is a file edit's display diff, as pi formats it (see `editDiff`)
 * @typedef {ThinkingBlock | TextBlock | ToolBlock} Block
 * @typedef {{ data: string, mimeType: string }} WireImage
 * @typedef {{ role: 'user', text: string, images?: WireImage[], documents?: import('./documents.js').DocumentCard[] }} UserTurn
 * @typedef {{ role: 'assistant', blocks: Block[], error: string | null }} AssistantTurn
 * @typedef {{
 *   role: 'bash', id: string, command: string, output: string, exitCode: number | null,
 *   cancelled: boolean, excluded: boolean, running: boolean,
 * }} BashTurn a shell command you ran with `!` (or `!!`, `excluded` from the model);
 *   `id` names a streaming command, empty once stored
 * @typedef {UserTurn | AssistantTurn | BashTurn} Turn
 *
 * @typedef {{ type: 'thinking', text: string }
 *   | { type: 'text', text: string }
 *   | { type: 'toolCall', id: string, name: string, args: Record<string, unknown> }} WireBlock
 * @typedef {{ role: 'user', text: string, images?: WireImage[] }
 *   | { role: 'assistant', content: WireBlock[], stopReason?: string, errorMessage?: string }
 *   | { role: 'toolResult', toolCallId: string, text: string, isError: boolean, durationMs?: number, images?: WireImage[], diff?: string }
 *   | { role: 'bash', command: string, output: string, exitCode: number | null, cancelled: boolean, excluded: boolean }} WireMessage
 * @typedef {{ type: string } & Record<string, unknown>} WireEvent
 */

/**
 * The line an artifact tool result ends with, naming the artifact to open:
 * the transcript is the only thing that survives a restart, so the card
 * the app draws is keyed off this marker rather than in-memory details.
 */
export const ARTIFACT_MARKER = 'pichat-artifact'

/**
 * The artifact an `artifact` tool step produced, from its result text;
 * null for anything that is not a finished artifact result.
 *
 * @param {ThinkingBlock | TextBlock | WireBlock | any} step
 * @returns {{ id: string, title: string, language: string } | null}
 */
export const artifactOf = (step) => {
  if (step?.type !== 'tool' || step.name !== 'artifact' || step.status !== 'done') return null
  const id = /** @type {RegExpMatchArray | null} */ (
    step.output.match(new RegExp(`${ARTIFACT_MARKER} ([0-9a-f-]{36})`))
  )?.[1]
  const named = /** @type {RegExpMatchArray | null} */ (
    step.output.match(/Artifact “(.+?)” \((\w+)\) saved/)
  )
  if (id === undefined || id === null || named === null) return null
  return { id, title: named[1] ?? '', language: named[2] ?? '' }
}

/**
 * @param {WireBlock} block
 * @returns {Block}
 */
const blockFromWire = (block) =>
  block.type === 'toolCall'
    ? {
        type: 'tool',
        id: block.id,
        name: block.name,
        args: block.args,
        status: 'pending',
        output: '',
        durationMs: null,
      }
    : { type: block.type, text: block.text }

/**
 * @param {{ stopReason?: string, errorMessage?: string }} message
 * @returns {string | null} what pi prints for a reply that did not finish
 */
const errorOf = (message) => {
  if (message.stopReason === 'aborted') return message.errorMessage || 'Operation aborted'
  if (message.stopReason === 'error') return message.errorMessage || 'Request failed'
  return null
}

/**
 * Replace the tool block with the given id, searching newest first.
 *
 * @param {Turn[]} turns
 * @param {string} id
 * @param {(tool: ToolBlock) => ToolBlock} update
 * @returns {Turn[]} turns, unchanged when no block has the id
 */
const updateTool = (turns, id, update) => {
  for (let t = turns.length - 1; t >= 0; t -= 1) {
    const turn = /** @type {Turn} */ (turns[t])
    if (turn.role !== 'assistant') continue
    const b = turn.blocks.findIndex((block) => block.type === 'tool' && block.id === id)
    if (b === -1) continue
    const blocks = turn.blocks.map((block, i) =>
      i === b ? update(/** @type {ToolBlock} */ (block)) : block,
    )
    return turns.map((each, i) => (i === t ? { ...turn, blocks } : each))
  }
  return turns
}

/**
 * Pi appends a coordinate-mapping note to the text of messages whose images
 * it resized; the note is for the model, never for the reader.
 *
 * @param {string} text
 * @returns {string}
 */
const dropImageNote = (text) =>
  text
    .replace(
      /\s*\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+\.\d+ to map to original image\.\]/g,
      '',
    )
    .trim()

/**
 * A user turn from a message as the model received it: leading document
 * blocks become cards, photos and documents are keyed only when there are
 * any.
 *
 * @param {string} text
 * @param {unknown} images
 * @returns {UserTurn}
 */
const userTurn = (text, images) => {
  const split = splitDocuments(text)
  /** @type {UserTurn} */
  const turn = { role: 'user', text: dropImageNote(split.text) }
  if (Array.isArray(images)) turn.images = /** @type {WireImage[]} */ (images)
  if (split.documents.length > 0) turn.documents = split.documents
  return turn
}

/**
 * Build turns from a session's stored messages.
 *
 * @param {WireMessage[]} messages
 * @returns {Turn[]}
 */
export const fromWire = (messages) =>
  messages.reduce((/** @type {Turn[]} */ turns, message) => {
    if (message.role === 'user') {
      return [...turns, userTurn(message.text, message.images)]
    }
    if (message.role === 'assistant') {
      return [
        ...turns,
        { role: 'assistant', blocks: message.content.map(blockFromWire), error: errorOf(message) },
      ]
    }
    if (message.role === 'bash') {
      return [...turns, { ...message, id: '', running: false }]
    }
    return updateTool(turns, message.toolCallId, (tool) => ({
      ...tool,
      status: message.isError ? 'error' : 'done',
      output: message.text,
      durationMs: message.durationMs ?? tool.durationMs,
      ...(Array.isArray(message.images) ? { images: message.images } : {}),
      ...(typeof message.diff === 'string' ? { diff: message.diff } : {}),
    }))
  }, [])

/**
 * @param {Turn[]} turns
 * @param {(turn: AssistantTurn) => AssistantTurn} update
 * @returns {Turn[]} turns with the open assistant turn updated, or
 *   unchanged when the newest turn is not an assistant turn
 */
const updateOpen = (turns, update) => {
  const last = turns.at(-1)
  if (last === undefined || last.role !== 'assistant') return turns
  return [...turns.slice(0, -1), update(last)]
}

/**
 * Replace a streamed assistant turn with the final message, keeping tool
 * progress already known for each call id.
 *
 * @param {AssistantTurn} streamed
 * @param {WireMessage} message
 * @returns {AssistantTurn}
 */
const finalize = (streamed, message) => {
  if (message.role !== 'assistant') return streamed
  const known = new Map(
    streamed.blocks.flatMap((block) => (block.type === 'tool' ? [[block.id, block]] : [])),
  )
  return {
    role: 'assistant',
    error: errorOf(message),
    blocks: message.content.map((wire, i) => {
      const block = blockFromWire(wire)
      if (block.type === 'thinking') {
        const prior = streamed.blocks[i]
        const durationMs = prior?.type === 'thinking' ? prior.durationMs : undefined
        return typeof durationMs === 'number' ? { ...block, durationMs } : block
      }
      const prior = block.type === 'tool' ? known.get(block.id) : undefined
      return prior === undefined
        ? block
        : { ...block, status: prior.status, output: prior.output, durationMs: prior.durationMs }
    }),
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
const str = (value) => (typeof value === 'string' ? value : '')

/**
 * Fold one streamed wire event into the conversation. Unknown events and
 * events without an open assistant turn leave it unchanged.
 *
 * @param {Turn[]} turns
 * @param {WireEvent} event
 * @returns {Turn[]}
 */
export const applyEvent = (turns, event) => {
  const index = typeof event.index === 'number' ? event.index : -1
  switch (event.type) {
    case 'user_message': {
      return [...turns, userTurn(str(event.text), event.images)]
    }
    case 'message_start':
      return [...turns, { role: 'assistant', blocks: [], error: null }]
    case 'block_start':
      return updateOpen(turns, (turn) => {
        const blocks = turn.blocks.slice()
        blocks[index] =
          event.kind === 'toolCall'
            ? blockFromWire({ type: 'toolCall', id: '', name: '', args: {} })
            : { type: event.kind === 'thinking' ? 'thinking' : 'text', text: '' }
        return { ...turn, blocks }
      })
    case 'block_delta':
      return updateOpen(turns, (turn) => {
        const block = turn.blocks[index]
        if (block === undefined || block.type === 'tool') return turn
        const blocks = turn.blocks.slice()
        blocks[index] = { ...block, text: block.text + str(event.delta) }
        return { ...turn, blocks }
      })
    case 'thinking_end':
      return updateOpen(turns, (turn) => {
        const block = turn.blocks[index]
        if (block === undefined || block.type !== 'thinking') return turn
        const blocks = turn.blocks.slice()
        blocks[index] =
          typeof event.durationMs === 'number' ? { ...block, durationMs: event.durationMs } : block
        return { ...turn, blocks }
      })
    case 'message_end':
      return updateOpen(turns, (turn) => finalize(turn, /** @type {WireMessage} */ (event.message)))
    case 'tool_start':
      return updateTool(turns, str(event.id), (tool) => ({ ...tool, status: 'running' }))
    case 'tool_update':
      return updateTool(turns, str(event.id), (tool) => ({ ...tool, output: str(event.output) }))
    case 'tool_end':
      return updateTool(turns, str(event.id), (tool) => ({
        ...tool,
        status: event.isError === true ? 'error' : 'done',
        output: str(event.output),
        durationMs: typeof event.durationMs === 'number' ? event.durationMs : null,
        ...(Array.isArray(event.images)
          ? { images: /** @type {WireImage[]} */ (event.images) }
          : {}),
        ...(typeof event.diff === 'string' ? { diff: event.diff } : {}),
      }))
    case 'bash_start':
      return [
        ...turns,
        {
          role: 'bash',
          id: str(event.id),
          command: str(event.command),
          output: '',
          exitCode: null,
          cancelled: false,
          excluded: event.excluded === true,
          running: true,
        },
      ]
    case 'bash_output':
      return updateBash(turns, str(event.id), (bash) => ({
        ...bash,
        output: bash.output + str(event.delta),
      }))
    case 'bash_end':
      return updateBash(turns, str(event.id), (bash) => ({
        ...bash,
        output: typeof event.output === 'string' ? event.output : bash.output,
        exitCode: typeof event.exitCode === 'number' ? event.exitCode : null,
        cancelled: event.cancelled === true,
        running: false,
      }))
    default:
      return turns
  }
}

/**
 * Replace the streaming shell turn with the given id, searching newest first.
 *
 * @param {Turn[]} turns
 * @param {string} id
 * @param {(bash: BashTurn) => BashTurn} update
 * @returns {Turn[]} turns, unchanged when no shell turn has the id
 */
const updateBash = (turns, id, update) => {
  const at = turns.findLastIndex((turn) => turn.role === 'bash' && turn.id === id)
  if (at === -1) return turns
  return turns.map((turn, i) => (i === at ? update(/** @type {BashTurn} */ (turn)) : turn))
}

/**
 * Whether the transcript ends in the live "Thinking…" row: while it
 * streams, unless an activity row already shows the live work or a
 * command of yours is still running.
 *
 * @param {boolean} streaming
 * @param {Segment[]} laid the rows from `segments`
 * @returns {boolean}
 */
export const showsThinking = (streaming, laid) => {
  const last = laid.at(-1)
  if (!streaming || last?.kind === 'activity') return false
  return !(last?.kind === 'shell' && last.running)
}

/**
 * A composer message that runs as a shell command: `!command` runs it and
 * hands the output to the model with your next message, `!!command` keeps
 * it from the model. A bare `!` is no command.
 *
 * @param {string} text
 * @returns {{ command: string, excluded: boolean } | null}
 */
export const parseShell = (text) => {
  const trimmed = text.trim()
  if (!trimmed.startsWith('!')) return null
  const excluded = trimmed.startsWith('!!')
  const command = trimmed.slice(excluded ? 2 : 1).trim()
  return command === '' ? null : { command, excluded }
}

/**
 * @typedef {{ kind: 'add' | 'remove' | 'context', number: number, text: string }
 *   | { kind: 'skip' }} DiffLine
 *   `number` is the line's number in the new file, or in the old one for a removed line
 */

/** One numbered line of pi's display diff: sign, padded line number, a space, the text. */
const DIFF_LINE = /^([+\- ]) *(\d+)(?: (.*))?$/

/**
 * Read pi's display diff of a file edit into lines and how many it added
 * and removed. A line of only `...` marks unchanged lines left out.
 *
 * @param {string} diff
 * @returns {{ added: number, removed: number, lines: DiffLine[] }}
 */
export const editDiff = (diff) => {
  /** @type {DiffLine[]} */
  const lines = []
  for (const line of diff.split('\n')) {
    const numbered = DIFF_LINE.exec(line)
    if (numbered === null) {
      if (line.trim() === '...') lines.push({ kind: 'skip' })
      continue
    }
    const [, sign, number, text = ''] = numbered
    const kind = sign === '+' ? 'add' : sign === '-' ? 'remove' : 'context'
    lines.push({ kind, number: Number(number), text })
  }
  const count = (/** @type {DiffLine['kind']} */ kind) =>
    lines.filter((line) => line.kind === kind).length
  return { added: count('add'), removed: count('remove'), lines }
}

/**
 * The lines an activity row's file edits added and removed in all.
 *
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @returns {{ added: number, removed: number } | null} null when no step carries a diff
 */
export const activityChanges = (steps) => {
  const diffs = steps.flatMap((step) =>
    step.type === 'tool' && step.diff !== undefined ? [editDiff(step.diff)] : [],
  )
  if (diffs.length === 0) return null
  return {
    added: diffs.reduce((sum, diff) => sum + diff.added, 0),
    removed: diffs.reduce((sum, diff) => sum + diff.removed, 0),
  }
}

/**
 * The photos a transcript row shows: a user message's attachments, or every
 * image an activity row's tools handed back, in order.
 *
 * @param {Segment} segment
 * @returns {WireImage[]}
 */
export const segmentPhotos = (segment) => {
  if (segment.kind === 'user') return segment.images ?? []
  if (segment.kind !== 'activity') return []
  return segment.steps.flatMap((step) => (step.type === 'tool' ? (step.images ?? []) : []))
}

const EXIT_LINE = /\n+Command exited with code (\d+)\s*$/

/**
 * How a command the agent ran ended, so it can be drawn like a command
 * from the composer: pi ends a failed result with "Command exited with
 * code N", which is lifted out of the output to stand as the status. A
 * result that failed without the line (a refusal, a timeout) keeps its
 * text whole and has no code. A result that finished counts as exit 0
 * whatever its text says; one still running has no outcome yet.
 *
 * @param {ToolBlock} tool
 * @returns {{ output: string, exitCode: number | null }}
 */
export const shellOutcome = (tool) => {
  if (tool.status === 'done') return { output: tool.output, exitCode: 0 }
  if (tool.status !== 'error') return { output: tool.output, exitCode: null }
  const exit = tool.output.match(EXIT_LINE)
  return exit === null
    ? { output: tool.output, exitCode: null }
    : { output: tool.output.slice(0, exit.index), exitCode: Number(exit[1]) }
}

/**
 * The command a bash step ran, in full; a call that lost its command
 * falls back to its one-line header.
 *
 * @param {ToolBlock} tool
 * @returns {string}
 */
export const commandOf = (tool) => {
  const { command } = tool.args
  return typeof command === 'string' ? command : toolSummary('bash', tool.args)
}

/**
 * What a long press on a command card copies: the command, then what it
 * printed, as the card shows them — without pi's exit line. Null where
 * there is no command: another kind of step, or no step named.
 *
 * @param {Segment} segment
 * @param {number | null} step an activity row's step; null for a command of the user's own
 * @returns {string | null}
 */
export const commandCopy = (segment, step) => {
  if (segment.kind === 'shell') {
    return [segment.command, segment.output].filter((part) => part !== '').join('\n')
  }
  if (segment.kind !== 'activity' || step === null) return null
  const block = segment.steps[step]
  if (block === undefined || block.type !== 'tool' || block.name !== 'bash') return null
  return [commandOf(block), shellOutcome(block).output].filter((part) => part !== '').join('\n')
}

/**
 * One-line header for a tool call, in the spirit of pi's terminal view.
 *
 * @param {string} name
 * @param {Record<string, unknown>} args
 * @returns {string}
 */
export const toolSummary = (name, args) => {
  if (name === 'bash' && typeof args.command === 'string') return `$ ${args.command}`
  if (name === 'web_search' && typeof args.query === 'string') return `web_search "${args.query}"`
  if (name === 'install' && typeof args.packages === 'string') return `install ${args.packages}`
  if (name === 'watch_video' && typeof args.url === 'string') return `watch_video ${args.url}`
  if (name === 'youtube_search' && typeof args.query === 'string')
    return `youtube_search "${args.query}"`
  if (typeof args.path === 'string') return `${name} ${args.path}`
  const json = JSON.stringify(args)
  return json === '{}' ? name : `${name} ${json}`
}

/**
 * @typedef {{ kind: 'user', text: string, images?: WireImage[], documents?: import('./documents.js').DocumentCard[] }
 *   | { kind: 'text', text: string }
 *   | { kind: 'error', text: string }
 *   | { kind: 'activity', steps: Array<ThinkingBlock | ToolBlock> }
 *   | { kind: 'shell', command: string, output: string, exitCode: number | null, cancelled: boolean, excluded: boolean, running: boolean }} Segment
 */

/**
 * Lay turns out for display: user messages, reply text, errors, and
 * activity rows that gather every consecutive thinking or tool step, even
 * across pi's per-tool-round message boundaries.
 *
 * @param {Turn[]} turns
 * @returns {Segment[]}
 */
export const segments = (turns) => {
  /** @type {Segment[]} */
  const out = []
  /** @param {ThinkingBlock | ToolBlock} step */
  const pushStep = (step) => {
    const last = out.at(-1)
    if (last !== undefined && last.kind === 'activity') last.steps.push(step)
    else out.push({ kind: 'activity', steps: [step] })
  }
  for (const turn of turns) {
    if (turn.role === 'user') {
      /** @type {Segment} */
      const row = { kind: 'user', text: turn.text }
      if (turn.images !== undefined) row.images = turn.images
      if (turn.documents !== undefined) row.documents = turn.documents
      out.push(row)
      continue
    }
    if (turn.role === 'bash') {
      const { role, id, ...shell } = turn
      out.push({ kind: 'shell', ...shell })
      continue
    }
    for (const block of turn.blocks) {
      if (block === undefined) continue
      if (block.type === 'text') {
        if (block.text !== '') out.push({ kind: 'text', text: block.text })
      } else pushStep(block)
    }
    if (turn.error !== null) out.push({ kind: 'error', text: turn.error })
  }
  return out
}

/**
 * @param {number} n
 * @param {string} noun singular
 * @returns {string}
 */
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`

/**
 * Where each reply ends and its whole text as markdown, for the copy
 * button under it. A reply is the run of rows between two of your rows
 * (messages or shell commands);
 * its text rows join with blank lines. Replies without text get none.
 *
 * @param {Segment[]} laid the rows from `segments`
 * @returns {Array<{ after: number, text: string }>} `after` is the index of
 *   the reply's last row
 */
export const replyCopies = (laid) => {
  /** @type {Array<{ after: number, text: string }>} */
  const out = []
  /** @type {string[]} */
  let texts = []
  laid.forEach((segment, i) => {
    if (segment.kind === 'text') texts.push(segment.text)
    const next = laid[i + 1]
    const yours = (/** @type {Segment | undefined} */ row) =>
      row !== undefined && (row.kind === 'user' || row.kind === 'shell')
    const ends = !yours(segment) && (next === undefined || yours(next))
    if (ends && texts.length > 0) out.push({ after: i, text: texts.join('\n\n') })
    if (ends || yours(segment)) texts = []
  })
  return out
}

/**
 * What a transcript's rows visibly show, one string per row: the dirty
 * check for rebuilds. A closed activity row shows only its label and
 * change counts, so thinking text and tool output streaming into it
 * change nothing; an open row shows its step heads, an open step its
 * text or output. Install cards show their progress open or shut. The
 * live row renders differently (dots, a live label), so its print carries
 * a live marker: when streaming moves on to the answer text, the row it
 * leaves behind is rebuilt instead of kept showing the live state. A row
 * animating out carries a closing marker: its content stays shown while
 * it plays its exit, and the marker makes the rebuild remake it — the
 * fresh node plays the exit once, and when the marker drops the row
 * remakes settled, leaving no phase class behind for a later rebuild to
 * replay.
 *
 * @param {Segment[]} laid the rows from `segments`
 * @param {(key: string) => boolean} shown whether a disclosure's content is on screen
 * @param {Set<string>} [closing] the disclosure keys still animating out, raw
 *   (no session prefix)
 * @param {number} [liveIndex] the row rendered live, -1 when none
 * @returns {string[]}
 */
export const transcriptPrint = (laid, shown, closing = new Set(), liveIndex = -1) =>
  laid.map((segment, i) => segmentPrint(segment, i, shown, i === liveIndex, closing))

/**
 * Which of the next transcript rows a rebuild keeps as DOM: a row whose
 * print is unchanged at its position is the same visible content, so its
 * node carries over instead of being remade — a streaming delta then
 * remakes one row instead of the whole transcript. Nothing carries over
 * across sessions (nodes of another chat must not survive) or across a
 * streaming-status change (the live row renders differently while
 * streaming). Rows arriving or leaving shift by position, which this
 * reads row by row.
 *
 * @param {{ sessionId: unknown, status: unknown, print: string[] } | null} previous
 *   the last build, or null before the first
 * @param {{ sessionId: unknown, status: unknown, print: string[] }} next
 * @returns {boolean[]} per row of `next`, whether the last build's node stays
 */
export const reusedRows = (previous, next) => {
  if (previous === null || previous.sessionId !== next.sessionId || previous.status !== next.status)
    return next.print.map(() => false)
  return next.print.map((row, i) => previous.print[i] === row)
}

/**
 * @param {Segment} segment
 * @param {number} index the row's position, for its disclosure keys
 * @param {(key: string) => boolean} shown
 * @param {boolean} live whether this row renders as the live row
 * @param {Set<string>} closing the disclosure keys still animating out
 * @returns {string}
 */
const segmentPrint = (segment, index, shown, live, closing) => {
  if (segment.kind === 'user') {
    return JSON.stringify([
      'user',
      segment.text,
      ...(segment.images ?? []).map((image) => image.data.length),
      ...(segment.documents ?? []).map((doc) => `${doc.name}:${doc.size}`),
    ])
  }
  if (segment.kind === 'text') return JSON.stringify(['text', segment.text])
  if (segment.kind === 'error') return JSON.stringify(['error', segment.text])
  if (segment.kind === 'shell') {
    return JSON.stringify(['shell', ...Object.values(segment), shown(`s${index}`)])
  }
  return activityPrint(segment.steps, `a${index}`, shown, live, closing)
}

/**
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @param {string} key the row's disclosure key
 * @param {(key: string) => boolean} shown
 * @param {boolean} live whether this row renders as the live row
 * @param {Set<string>} closing the disclosure keys still animating out
 * @returns {string}
 */
const activityPrint = (steps, key, shown, live, closing) => {
  const last = steps.at(-1)
  const parts = [
    'activity',
    ...(live ? ['live'] : []),
    activityLabel(steps),
    last === undefined ? '' : last.type === 'tool' ? toolSummary(last.name, last.args) : 'thinking',
    JSON.stringify(activityChanges(steps)),
    ...steps.flatMap((step) =>
      step.type === 'tool' ? (step.images ?? []).map((image) => image.data.length) : [],
    ),
    ...steps.flatMap((step) =>
      step.type === 'tool' && step.name === 'install' ? [step.status, step.output] : [],
    ),
    ...steps.flatMap((step) =>
      step.type === 'tool' && step.name === 'install'
        ? [shown(`install:${step.id}`) ? 'install-open' : 'install-shut']
        : [],
    ),
  ]
  if (shown(key)) {
    parts.push(
      ...steps.map((step, j) =>
        stepPrint(
          step,
          shown(`${key}:${j}`),
          step.type === 'tool' && step.name === 'bash' && shown(`c${key.slice(1)}:${j}`),
        ),
      ),
    )
  }
  const closingOut =
    closing.has(key) ||
    steps.some((_, j) => closing.has(`${key}:${j}`)) ||
    steps.some(
      (step) =>
        step.type === 'tool' && step.name === 'install' && closing.has(`install:${step.id}`),
    )
  if (closingOut) parts.push('closing')
  return JSON.stringify(parts)
}

/**
 * @param {ThinkingBlock | ToolBlock} step
 * @param {boolean} open whether the step's own disclosure is on screen
 * @returns {string}
 */
const stepPrint = (step, open, commandOpen = false) => {
  if (step.type === 'thinking') {
    return JSON.stringify(open ? ['thinking', step.text] : ['thinking'])
  }
  const head = [step.name, step.status, toolSummary(step.name, step.args), step.diff ?? '']
  return JSON.stringify(open ? [...head, step.output, step.durationMs ?? '', commandOpen] : head)
}

/**
 * What a live activity row says while the agent works — one of four
 * labels, never a command's text. Every halt (the model thinking, still
 * writing a tool call, or deciding its next move after one finished) is
 * Thinking; a running tool names its kind of work.
 *
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @returns {string}
 */
export const liveLabel = (steps) => {
  const last = steps.at(-1)
  if (last === undefined || last.type !== 'tool' || last.status !== 'running') return 'Thinking…'
  if (last.name === 'bash') return 'Running a command…'
  if (last.name === 'read') return 'Reading a file…'
  if (last.name === 'edit' || last.name === 'write') return 'Editing a file…'
  if (last.name === 'watch_video') return 'Watching a video…'
  if (last.name === 'video_frame') return 'Looking closely at the video…'
  if (last.name === 'youtube_search') return 'Searching YouTube…'
  return 'Running a command…'
}

/**
 * "Thought for 2.1 seconds", the way a thought-only activity row says it:
 * tenths only when they exist, plural unless the rounded count is exactly
 * one.
 *
 * @param {number} ms the measured elapsed time
 * @returns {string}
 */
const thoughtFor = (ms) => {
  const seconds = Math.round((ms / 1000) * 10) / 10
  const spoken = Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
  return `Thought for ${spoken} ${seconds === 1 ? 'second' : 'seconds'}`
}

/**
 * Summarize an activity row: "Ran 3 commands (1 failed), read 2 files".
 *
 * @param {Array<ThinkingBlock | ToolBlock>} steps
 * @returns {string}
 */
export const activityLabel = (steps) => {
  /** @type {Map<string, { total: number, failed: number }>} */
  const tally = new Map()
  for (const step of steps) {
    if (step.type !== 'tool') continue
    const key = step.name === 'write' ? 'edit' : step.name
    const entry = tally.get(key) ?? { total: 0, failed: 0 }
    entry.total += 1
    if (step.status === 'error') entry.failed += 1
    tally.set(key, entry)
  }
  if (tally.size === 0) {
    const total = steps.reduce(
      (sum, step) => (typeof step.durationMs === 'number' ? sum + step.durationMs : sum),
      0,
    )
    return total > 0 ? thoughtFor(total) : 'Thought'
  }
  const parts = [...tally].map(([name, { total, failed }]) => {
    const phrase =
      name === 'bash'
        ? `ran ${count(total, 'command')}`
        : name === 'read'
          ? `read ${count(total, 'file')}`
          : name === 'edit'
            ? `edited ${count(total, 'file')}`
            : name === 'watch_video'
              ? `watched ${count(total, 'video')}`
              : name === 'video_frame'
                ? `looked at ${count(total, 'video moment')}`
                : name === 'youtube_search'
                  ? 'searched YouTube'
                  : `used ${name}`
    return failed > 0 ? `${phrase} (${failed} failed)` : phrase
  })
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
