/**
 * PiChat's wire vocabulary: pi's RPC messages and events pruned to what
 * PiChat's UI renders, exactly as PiChat's `pi-serve` produces them (its
 * `src/pi-sessions.mjs` at the commit in the PiChat reference's
 * `UPSTREAM.txt`). The phone app runs PiChat's UI modules unchanged, so the
 * bridge's raw pi events are mapped here, on the phone, into the wire those
 * modules fold. Pure.
 */

/** A photo as the wire carries it. */
export interface WireImage {
  readonly data: string;
  readonly mimeType: string;
}

/** One block of an assistant message on the wire. */
export type WireBlock =
  | { readonly type: 'thinking'; readonly text: string }
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'toolCall';
      readonly id: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
    };

/** A stored message as the wire carries it; roles the UI does not show have no wire form. */
export type WireMessage =
  | { readonly role: 'user'; readonly text: string; readonly images?: readonly WireImage[] }
  | {
      readonly role: 'assistant';
      readonly content: readonly WireBlock[];
      readonly stopReason?: string;
      readonly errorMessage?: string;
    }
  | {
      readonly role: 'toolResult';
      readonly toolCallId: string;
      readonly text: string;
      readonly isError: boolean;
      readonly durationMs?: number;
      readonly images?: readonly WireImage[];
      readonly diff?: string;
    }
  | {
      readonly role: 'bash';
      readonly command: string;
      readonly output: string;
      readonly exitCode: number | null;
      readonly cancelled: boolean;
      readonly excluded: boolean;
    };

/** A streamed wire event: `type` plus the fields PiChat's `applyWire` reads for it. */
export interface WireEvent {
  readonly type: string;
  readonly [field: string]: unknown;
}

/** A model as the UI reasons about it. */
export interface ModelInfo {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  /** What the model reads: `text`, and `image` when it sees photos. */
  readonly input: readonly string[];
  /** The thinking levels it supports, weakest first. */
  readonly thinkingLevels: readonly string[];
}

/** A chat's context-window use and spend, as PiChat's usage sheet shows it. */
export interface ChatUsage {
  readonly context: {
    readonly tokens: number | null;
    readonly window: number;
    readonly percent: number | null;
  } | null;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly total: number;
  };
  readonly cost: number;
  readonly messages: { readonly user: number; readonly assistant: number };
  readonly toolCalls: number;
}

/** pi's `get_session_stats` fields that {@link usageOf} reads. */
export interface PiSessionStats {
  readonly userMessages: number;
  readonly assistantMessages: number;
  readonly toolCalls: number;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly total: number;
  };
  readonly cost: number;
}

/** pi's `contextUsage`; absent when pi does not know, such as right after compaction. */
export interface PiContextUsage {
  readonly tokens: number | null;
  readonly contextWindow: number;
  readonly percent: number | null;
}

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function blocksOf(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(isFields) : [];
}

/** A string field as text: strings as they are, numbers and booleans spelled out, else empty. */
function stringOf(value: unknown): string {
  if (typeof value === 'string') return value;
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

/** The concatenated text blocks of a string or block-array content. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return blocksOf(content)
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('');
}

/** The well-formed image blocks of a content, as wire images. */
function imagesOf(content: unknown): WireImage[] {
  return blocksOf(content)
    .filter((part) => part.type === 'image')
    .flatMap((part) =>
      typeof part.data === 'string' && typeof part.mimeType === 'string'
        ? [{ data: part.data, mimeType: part.mimeType }]
        : [],
    );
}

function wireBlock(block: Fields): WireBlock | null {
  if (block.type === 'text') return { type: 'text', text: stringOf(block.text) };
  if (block.type === 'thinking') return { type: 'thinking', text: stringOf(block.thinking) };
  if (block.type === 'toolCall') {
    return {
      type: 'toolCall',
      id: stringOf(block.id),
      name: stringOf(block.name),
      args: isFields(block.arguments) ? { ...block.arguments } : {},
    };
  }
  return null;
}

/** The display diff a file edit hands back in its details, if any. */
function diffOf(details: unknown): string | null {
  return isFields(details) && typeof details.diff === 'string' ? details.diff : null;
}

/**
 * Prunes one pi message to what the UI renders.
 *
 * @param message - A pi `AgentMessage` (pi's `docs/message-types.md`).
 * @returns Its wire form, or `null` for roles the UI does not show (system, custom).
 */
export function wireMessage(message: unknown): WireMessage | null {
  if (!isFields(message)) return null;
  if (message.role === 'user') {
    const images = imagesOf(message.content);
    return images.length > 0
      ? { role: 'user', text: textOf(message.content), images }
      : { role: 'user', text: textOf(message.content) };
  }
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: blocksOf(message.content).flatMap((block) => wireBlock(block) ?? []),
      ...(typeof message.stopReason === 'string' ? { stopReason: message.stopReason } : {}),
      ...(typeof message.errorMessage === 'string' ? { errorMessage: message.errorMessage } : {}),
    };
  }
  if (message.role === 'toolResult') {
    const images = imagesOf(message.content);
    const diff = diffOf(message.details);
    return {
      role: 'toolResult',
      toolCallId: stringOf(message.toolCallId),
      text: textOf(message.content),
      isError: message.isError === true,
      ...(typeof message.durationMs === 'number' ? { durationMs: message.durationMs } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(diff !== null ? { diff } : {}),
    };
  }
  if (message.role === 'bashExecution') {
    return {
      role: 'bash',
      command: stringOf(message.command),
      output: stringOf(message.output),
      exitCode: typeof message.exitCode === 'number' ? message.exitCode : null,
      cancelled: message.cancelled === true,
      excluded: message.excludeFromContext === true,
    };
  }
  return null;
}

/** Which wire block kind each of pi's block-start events opens. */
const BLOCK_STARTS: Readonly<Record<string, 'text' | 'thinking' | 'toolCall'>> = {
  text_start: 'text',
  thinking_start: 'thinking',
  toolcall_start: 'toolCall',
};

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((each) => stringOf(each)) : [];
}

/**
 * Maps one pi event to the PiChat wire, dropping everything the UI does not render.
 *
 * @param event - A pi RPC event (pi's `docs/json.md`).
 * @returns The wire event, or `null`.
 */
export function wireEvent(event: unknown): WireEvent | null {
  if (!isFields(event)) return null;
  if (event.type === 'bash_execution_start') {
    return {
      type: 'bash_start',
      id: stringOf(event.id),
      command: stringOf(event.command),
      excluded: event.excludeFromContext === true,
    };
  }
  if (event.type === 'bash_execution_end') {
    return {
      type: 'bash_end',
      id: stringOf(event.id),
      output: stringOf(event.output),
      exitCode: typeof event.exitCode === 'number' ? event.exitCode : null,
      cancelled: event.cancelled === true,
    };
  }
  if (event.type === 'bash_execution_update') {
    return { type: 'bash_output', id: stringOf(event.id), delta: stringOf(event.delta) };
  }
  const role = isFields(event.message) ? event.message.role : undefined;
  if (event.type === 'message_start')
    return role === 'assistant' ? { type: 'message_start' } : null;
  if (event.type === 'message_update') {
    const inner = isFields(event.assistantMessageEvent) ? event.assistantMessageEvent : {};
    const index = typeof inner.contentIndex === 'number' ? inner.contentIndex : 0;
    const kind = typeof inner.type === 'string' ? BLOCK_STARTS[inner.type] : undefined;
    if (kind !== undefined) return { type: 'block_start', index, kind };
    if (inner.type === 'text_delta' || inner.type === 'thinking_delta') {
      return { type: 'block_delta', index, delta: stringOf(inner.delta) };
    }
    return null;
  }
  if (event.type === 'message_end') {
    if (role === 'user') {
      const message = wireMessage(event.message);
      if (message?.role !== 'user') return null;
      const { role: _role, ...rest } = message;
      return { type: 'user_message', ...rest };
    }
    return role === 'assistant'
      ? { type: 'message_end', message: wireMessage(event.message) }
      : null;
  }
  if (event.type === 'queue_update') {
    return {
      type: 'queue',
      messages: [...stringsOf(event.steering), ...stringsOf(event.followUp)],
    };
  }
  if (event.type === 'tool_execution_start') {
    return {
      type: 'tool_start',
      id: event.toolCallId,
      name: event.toolName,
      args: event.args ?? {},
    };
  }
  if (event.type === 'tool_execution_update') {
    const partial = isFields(event.partialResult) ? event.partialResult.content : undefined;
    return { type: 'tool_update', id: event.toolCallId, output: textOf(partial) };
  }
  if (event.type === 'tool_execution_end') {
    const result = isFields(event.result) ? event.result : {};
    const images = imagesOf(result.content);
    const diff = diffOf(result.details);
    return {
      type: 'tool_end',
      id: event.toolCallId,
      output: textOf(result.content),
      isError: event.isError === true,
      ...(typeof event.durationMs === 'number' ? { durationMs: event.durationMs } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(diff !== null ? { diff } : {}),
    };
  }
  if (event.type === 'agent_settled') return { type: 'settled' };
  if (event.type === 'thinking_level_changed') {
    return typeof event.level === 'string' ? { type: 'thinking', level: event.level } : null;
  }
  return null;
}

/** The wire event types that end a streaming thought. */
const BOUNDARIES: readonly string[] = ['block_start', 'message_start', 'message_end', 'settled'];

/**
 * Adds a `thinking_end` with the elapsed time when each streamed thought
 * ends: at the next block or message boundary, or when the agent settles, so
 * an interrupted reply cannot leave a timer open. Other events pass through
 * in order.
 *
 * @param now - The clock, injectable for tests.
 * @returns A function from one wire event to the events to deliver.
 */
export function createThinkingTimer(
  now: () => number = Date.now,
): (event: WireEvent) => WireEvent[] {
  let active: { readonly index: number; readonly started: number } | null = null;
  return (event) => {
    if (!BOUNDARIES.includes(event.type)) return [event];
    const ended: WireEvent[] =
      active === null
        ? []
        : [
            {
              type: 'thinking_end',
              index: active.index,
              durationMs: Math.max(0, now() - active.started),
            },
          ];
    active = null;
    if (
      event.type === 'block_start' &&
      event.kind === 'thinking' &&
      typeof event.index === 'number'
    ) {
      active = { index: event.index, started: now() };
    }
    return [...ended, event];
  };
}

/** pi's canonical thinking levels, weakest first. */
const THINKING_LEVELS: readonly string[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/**
 * The thinking levels a model supports, in pi's order: a reasoning model's
 * levels its level map does not mark `null`, where `xhigh` and `max` also
 * need an explicit mapping; only `off` for a model that cannot reason.
 *
 * @param model - A pi `Model`.
 */
export function thinkingLevelsOf(model: unknown): string[] {
  if (!isFields(model) || model.reasoning !== true) return ['off'];
  const map = isFields(model.thinkingLevelMap) ? model.thinkingLevelMap : {};
  return THINKING_LEVELS.filter((level) => {
    const mapped = map[level];
    if (mapped === null) return false;
    if (level === 'xhigh' || level === 'max') return mapped !== undefined;
    return true;
  });
}

/**
 * Maps a pi `Model` to the wire shape the UI reasons about.
 *
 * @param model - A pi `Model`, or anything else.
 * @returns `null` unless it is an object with a non-empty `id`.
 */
export function modelInfo(model: unknown): ModelInfo | null {
  if (!isFields(model) || typeof model.id !== 'string' || model.id === '') return null;
  return {
    provider: stringOf(model.provider),
    id: model.id,
    name: typeof model.name === 'string' ? model.name : model.id,
    input: stringsOf(model.input),
    thinkingLevels: thinkingLevelsOf(model),
  };
}

/**
 * A chat's usage, from pi's session stats and context usage.
 *
 * @param stats - pi's `get_session_stats` data.
 * @param context - Its `contextUsage`, `undefined` when pi does not know.
 */
export function usageOf(stats: PiSessionStats, context: PiContextUsage | undefined): ChatUsage {
  return {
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
  };
}
