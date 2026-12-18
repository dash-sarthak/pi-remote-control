/**
 * A session's conversation as the chat screen shows it, rebuilt from pi's
 * messages (`get_messages`) and its live events (pi's `docs/json.md`,
 * `docs/message-types.md`). Everything here is pure: each function returns a
 * new transcript and never mutates its input. Untrusted shapes are checked;
 * anything malformed or unknown is ignored.
 */
import type { PiEvent } from '@pirc/protocol';

/** Where a tool call is: declared, executing, finished, or failed. */
export type ToolStatus = 'pending' | 'running' | 'done' | 'error';

/** One content block of an assistant reply. */
export type AssistantBlock =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'thinking'; readonly text: string; readonly redacted: boolean }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly name: string;
      /** Parsed arguments, once the call is complete. */
      readonly args: Readonly<Record<string, unknown>> | undefined;
      /** Arguments as JSON text; grows while the call streams. */
      readonly argsText: string;
      readonly status: ToolStatus;
      /** Text the tool returned (or has returned so far). */
      readonly output: string;
    };

/** One row of the conversation. */
export type TranscriptItem =
  | { readonly kind: 'user'; readonly key: string; readonly text: string; readonly images: number }
  | {
      readonly kind: 'assistant';
      readonly key: string;
      readonly blocks: readonly AssistantBlock[];
      /** True until pi's `message_end` for this reply. */
      readonly streaming: boolean;
      /** pi's stop reason: `pending` while streaming, then `stop`, `toolUse`, `error`, `aborted`, … */
      readonly stopReason: string;
      readonly model?: string;
      readonly errorMessage?: string;
    }
  | { readonly kind: 'notice'; readonly key: string; readonly text: string };

/** A session's conversation plus its run state. */
export interface Transcript {
  readonly items: readonly TranscriptItem[];
  /** True between pi's `agent_start` and `agent_settled`. */
  readonly running: boolean;
  /** Messages pi has queued to deliver (from `queue_update`). */
  readonly queue: { readonly steering: readonly string[]; readonly followUp: readonly string[] };
  /** Number for the next item's key (`i<n>`); keys are stable for list rendering. */
  readonly nextKey: number;
  /** Key of the item whose `message_start` arrived without its `message_end` yet. */
  readonly openKey?: string;
}

/** A transcript with nothing in it. */
export const EMPTY_TRANSCRIPT: Transcript = {
  items: [],
  running: false,
  queue: { steering: [], followUp: [] },
  nextKey: 1,
};

/**
 * Builds a transcript from pi's `get_messages` result. System messages are
 * skipped; tool results fill in their tool calls; summaries and displayed
 * custom messages become notices.
 *
 * @param messages - The untrusted `messages` array.
 * @param running - Whether pi is mid-run (from `get_state`'s `isStreaming`).
 */
export function transcriptFromMessages(messages: unknown, running = false): Transcript {
  if (!Array.isArray(messages)) return EMPTY_TRANSCRIPT;
  let transcript: Transcript = { ...EMPTY_TRANSCRIPT, running };
  for (const message of messages) {
    if (!isObject(message)) continue;
    if (message.role === 'toolResult') {
      transcript = applyToolResult(transcript, message);
      continue;
    }
    const item = itemFor(message, `i${transcript.nextKey}`, false);
    if (item !== undefined) transcript = append(transcript, item);
  }
  return transcript;
}

/**
 * Applies one live pi event to a transcript.
 *
 * @param transcript - The transcript so far.
 * @param event - The untrusted event, as the bridge forwarded it.
 */
export function applyEvent(transcript: Transcript, event: PiEvent): Transcript {
  switch (event.type) {
    case 'agent_start':
      return { ...transcript, running: true };
    case 'agent_settled':
      return { ...transcript, running: false };
    case 'queue_update':
      return isStringArray(event.steering) && isStringArray(event.followUp)
        ? { ...transcript, queue: { steering: event.steering, followUp: event.followUp } }
        : transcript;
    case 'message_start':
      return isObject(event.message) ? messageStarted(transcript, event.message) : transcript;
    case 'message_end':
      return isObject(event.message) ? messageEnded(transcript, event.message) : transcript;
    case 'message_update':
      return isObject(event.assistantMessageEvent)
        ? messageUpdated(transcript, event.assistantMessageEvent)
        : transcript;
    case 'tool_execution_start':
      return updateTool(transcript, event.toolCallId, (block) => ({ ...block, status: 'running' }));
    case 'tool_execution_update':
      return updateTool(transcript, event.toolCallId, (block) => ({
        ...block,
        output: resultText(event.partialResult) ?? block.output,
      }));
    case 'tool_execution_end':
      return updateTool(transcript, event.toolCallId, (block) => ({
        ...block,
        status: event.isError === true ? 'error' : 'done',
        output: resultText(event.result) ?? block.output,
      }));
    default:
      return transcript;
  }
}

function messageStarted(transcript: Transcript, message: Record<string, unknown>): Transcript {
  if (message.role === 'toolResult') return applyToolResult(transcript, message);
  const key = `i${transcript.nextKey}`;
  const item = itemFor(message, key, true);
  if (item === undefined) return transcript;
  return { ...append(transcript, item), openKey: key };
}

function messageEnded(transcript: Transcript, message: Record<string, unknown>): Transcript {
  if (message.role === 'toolResult') return applyToolResult(transcript, message);
  const open = transcript.openKey;
  const index = open === undefined ? -1 : transcript.items.findIndex((item) => item.key === open);
  const existing = index >= 0 ? transcript.items[index] : undefined;
  if (existing === undefined || !sameKind(existing, message)) {
    const item = itemFor(message, `i${transcript.nextKey}`, false);
    return item === undefined ? transcript : { ...append(transcript, item), openKey: undefined };
  }
  const final = itemFor(message, existing.key, false);
  if (final === undefined) return transcript;
  const merged =
    final.kind === 'assistant' && existing.kind === 'assistant'
      ? { ...final, blocks: carryToolProgress(final.blocks, existing.blocks) }
      : final;
  return { ...replaceAt(transcript, index, merged), openKey: undefined };
}

function messageUpdated(transcript: Transcript, update: Record<string, unknown>): Transcript {
  const index = typeof update.contentIndex === 'number' ? update.contentIndex : undefined;
  if (index === undefined || index < 0 || !Number.isInteger(index)) return transcript;
  const blocks = (current: readonly AssistantBlock[]): readonly AssistantBlock[] | undefined =>
    updateBlocks(current, index, update);

  const open = transcript.openKey;
  const at = open === undefined ? -1 : transcript.items.findIndex((item) => item.key === open);
  const existing = at >= 0 ? transcript.items[at] : undefined;
  if (existing?.kind === 'assistant') {
    const next = blocks(existing.blocks);
    return next === undefined
      ? transcript
      : replaceAt(transcript, at, { ...existing, blocks: next });
  }
  const next = blocks([]);
  if (next === undefined) return transcript;
  const key = `i${transcript.nextKey}`;
  const item: TranscriptItem = {
    kind: 'assistant',
    key,
    blocks: next,
    streaming: true,
    stopReason: 'pending',
  };
  return { ...append(transcript, item), openKey: key };
}

/** Applies one `assistantMessageEvent` to the blocks; `undefined` when it is not understood. */
function updateBlocks(
  current: readonly AssistantBlock[],
  index: number,
  update: Record<string, unknown>,
): readonly AssistantBlock[] | undefined {
  const blocks = [...current];
  while (blocks.length < index) blocks.push({ kind: 'text', text: '' });
  const block = blocks[index];
  const delta = typeof update.delta === 'string' ? update.delta : undefined;
  switch (update.type) {
    case 'text_start':
      blocks[index] = { kind: 'text', text: '' };
      return blocks;
    case 'text_delta':
      if (delta === undefined) return undefined;
      blocks[index] = { kind: 'text', text: (block?.kind === 'text' ? block.text : '') + delta };
      return blocks;
    case 'text_end':
      if (typeof update.content !== 'string') return undefined;
      blocks[index] = { kind: 'text', text: update.content };
      return blocks;
    case 'thinking_start':
      blocks[index] = { kind: 'thinking', text: '', redacted: false };
      return blocks;
    case 'thinking_delta':
      if (delta === undefined) return undefined;
      blocks[index] = {
        kind: 'thinking',
        text: (block?.kind === 'thinking' ? block.text : '') + delta,
        redacted: false,
      };
      return blocks;
    case 'thinking_end':
      if (typeof update.content !== 'string') return undefined;
      blocks[index] = { kind: 'thinking', text: update.content, redacted: false };
      return blocks;
    case 'toolcall_start':
      if (typeof update.id !== 'string' || typeof update.toolName !== 'string') return undefined;
      blocks[index] = toolBlock(update.id, update.toolName, undefined, '');
      return blocks;
    case 'toolcall_delta':
      if (delta === undefined || block?.kind !== 'tool') return undefined;
      blocks[index] = { ...block, argsText: block.argsText + delta };
      return blocks;
    case 'toolcall_end': {
      const call = isObject(update.toolCall) ? blockFor(update.toolCall) : undefined;
      if (call?.kind !== 'tool') return undefined;
      blocks[index] =
        block?.kind === 'tool' ? { ...call, status: block.status, output: block.output } : call;
      return blocks;
    }
    default:
      return undefined;
  }
}

function applyToolResult(transcript: Transcript, message: Record<string, unknown>): Transcript {
  return updateTool(transcript, message.toolCallId, (block) => ({
    ...block,
    status: message.isError === true ? 'error' : 'done',
    output: contentText(message.content),
  }));
}

/** Rewrites the most recent tool block with `id`; unchanged when there is none. */
function updateTool(
  transcript: Transcript,
  id: unknown,
  change: (block: Extract<AssistantBlock, { kind: 'tool' }>) => AssistantBlock,
): Transcript {
  if (typeof id !== 'string') return transcript;
  for (let at = transcript.items.length - 1; at >= 0; at--) {
    const item = transcript.items[at];
    if (item?.kind !== 'assistant') continue;
    const blockIndex = item.blocks.findIndex((block) => block.kind === 'tool' && block.id === id);
    const block = item.blocks[blockIndex];
    if (block?.kind !== 'tool') continue;
    const blocks = [...item.blocks];
    blocks[blockIndex] = change(block);
    return replaceAt(transcript, at, { ...item, blocks });
  }
  return transcript;
}

/** Keeps execution status and output of tool calls when a reply's final blocks replace the streamed ones. */
function carryToolProgress(
  final: readonly AssistantBlock[],
  streamed: readonly AssistantBlock[],
): readonly AssistantBlock[] {
  return final.map((block) => {
    if (block.kind !== 'tool') return block;
    const before = streamed.find((old) => old.kind === 'tool' && old.id === block.id);
    return before?.kind === 'tool' && before.status !== 'pending'
      ? { ...block, status: before.status, output: before.output }
      : block;
  });
}

function itemFor(
  message: Record<string, unknown>,
  key: string,
  streaming: boolean,
): TranscriptItem | undefined {
  switch (message.role) {
    case 'user':
      return {
        kind: 'user',
        key,
        text: contentText(message.content),
        images: imageCount(message.content),
      };
    case 'assistant': {
      const blocks = Array.isArray(message.content)
        ? message.content.flatMap((block) => {
            const parsed = isObject(block) ? blockFor(block) : undefined;
            return parsed === undefined ? [] : [parsed];
          })
        : [];
      return {
        kind: 'assistant',
        key,
        blocks,
        streaming,
        stopReason: typeof message.stopReason === 'string' ? message.stopReason : 'pending',
        ...(typeof message.model === 'string' ? { model: message.model } : {}),
        ...(typeof message.errorMessage === 'string' ? { errorMessage: message.errorMessage } : {}),
      };
    }
    case 'compactionSummary':
    case 'branchSummary':
      return typeof message.summary === 'string'
        ? { kind: 'notice', key, text: message.summary }
        : undefined;
    case 'custom':
      return message.display === true
        ? { kind: 'notice', key, text: contentText(message.content) }
        : undefined;
    case 'bashExecution':
      return typeof message.command === 'string'
        ? { kind: 'notice', key, text: `$ ${message.command}` }
        : undefined;
    default:
      return undefined;
  }
}

function blockFor(block: Record<string, unknown>): AssistantBlock | undefined {
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string' ? { kind: 'text', text: block.text } : undefined;
    case 'thinking':
      return {
        kind: 'thinking',
        text: typeof block.thinking === 'string' ? block.thinking : '',
        redacted: block.redacted === true,
      };
    case 'toolCall': {
      if (typeof block.id !== 'string' || typeof block.name !== 'string') return undefined;
      const args = isObject(block.arguments) ? block.arguments : {};
      return toolBlock(block.id, block.name, args, JSON.stringify(args));
    }
    default:
      return undefined;
  }
}

function toolBlock(
  id: string,
  name: string,
  args: Record<string, unknown> | undefined,
  argsText: string,
): AssistantBlock {
  return { kind: 'tool', id, name, args, argsText, status: 'pending', output: '' };
}

function sameKind(item: TranscriptItem, message: Record<string, unknown>): boolean {
  return item.kind === message.role;
}

function append(transcript: Transcript, item: TranscriptItem): Transcript {
  return { ...transcript, items: [...transcript.items, item], nextKey: transcript.nextKey + 1 };
}

function replaceAt(transcript: Transcript, index: number, item: TranscriptItem): Transcript {
  const items = [...transcript.items];
  items[index] = item;
  return { ...transcript, items };
}

/** Text of a tool result (`{ content }`), or `undefined` when it has no content array. */
function resultText(result: unknown): string | undefined {
  return isObject(result) && Array.isArray(result.content)
    ? contentText(result.content)
    : undefined;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) =>
      isObject(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '',
    )
    .join('');
}

function imageCount(content: unknown): number {
  return Array.isArray(content)
    ? content.filter((block) => isObject(block) && block.type === 'image').length
    : 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
