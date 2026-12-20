import type { HistoryMark } from '@pirc/protocol';
import type { RecentChat, Workspaces } from './chat-backend.js';
import type { LocalStore } from './local-store.js';
import type { ModelInfo, WireMessage } from './pichat-wire.js';

/**
 * How far a stored chat is in step with the bridge: the bridge's mark of
 * pi's first `count` messages, which became the first `wireCount` of the
 * stored messages (pi messages the UI does not show have no wire form).
 * Stored messages past `wireCount` were heard live and are read again on
 * the next sync.
 */
export interface StoredMark extends HistoryMark {
  readonly wireCount: number;
}

/** A chat as the phone keeps it: what a snapshot shows, and where it last synced. */
export interface StoredChat {
  readonly id: string;
  readonly messages: readonly WireMessage[];
  /** `null` when the chat was never synced with the bridge's history. */
  readonly mark: StoredMark | null;
  readonly model: ModelInfo | null;
  readonly title: string | null;
  readonly thinking: string;
}

/** A chat whose stored text contains a search query. */
export interface StoredHit {
  readonly id: string;
  /** The matched text with some words around it, `…` where it was cut. */
  readonly snippet: string;
}

/** Options for {@link ChatStore}. */
export interface ChatStoreOptions {
  /** How many chats are kept; the least recently saved go first. Default 100. */
  readonly chatLimit?: number;
  /** The clock that orders saves, injectable for tests. */
  readonly now?: () => number;
}

/** Bumped when the stored shapes change; records of another version read as absent. */
const FORMAT = 1;
const DEFAULT_CHAT_LIMIT = 100;
const CHAT_PREFIX = 'chat:';
const TEXT_PREFIX = 'text:';
const INDEX_KEY = 'meta:chats';
const RECENTS_KEY = 'meta:recents';
const WORKSPACES_KEY = 'meta:workspaces';
/** Characters of context a snippet keeps before and after the match. */
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 80;

/** One entry of the index of saved chats: when it was saved, to evict the oldest. */
interface IndexEntry {
  readonly id: string;
  readonly savedAt: number;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The value of a record this version wrote, or `undefined` for anything else. */
function unwrap(record: unknown): unknown {
  return isRecord(record) && record.version === FORMAT ? record.value : undefined;
}

function isStoredChat(value: unknown): value is StoredChat {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    Array.isArray(value.messages) &&
    (value.mark === null || isRecord(value.mark)) &&
    typeof value.thinking === 'string'
  );
}

function isIndex(value: unknown): value is IndexEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) && typeof entry.id === 'string' && typeof entry.savedAt === 'number',
    )
  );
}

/** The words a chat can be found by: what you and the assistant wrote, one entry per message. */
function searchTextOf(chat: StoredChat): string[] {
  const parts: string[] = [];
  for (const message of chat.messages) {
    if (message.role === 'user') parts.push(message.text);
    if (message.role === 'assistant') {
      const text = message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n');
      if (text !== '') parts.push(text);
    }
  }
  return parts;
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((each) => typeof each === 'string');
}

/** The text around `at`, whitespace folded, cut with `…` where it does not reach an end. */
function snippetOf(text: string, at: number, length: number): string {
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(text.length, at + length + SNIPPET_AFTER);
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`;
}

/**
 * The chats, chat list and workspaces the phone keeps between launches, on
 * a {@link LocalStore}. Each record carries a format version; a record of
 * another version, or of the wrong shape, reads as absent, so an app update
 * that changes the format starts from the bridge again instead of failing.
 *
 * Every saved chat also stores its searchable text (each user and
 * assistant message's text, no tool output) under its own key, read into memory on the first
 * search and kept current by later saves, so search scans text, not
 * transcripts with their images.
 */
export class ChatStore {
  private readonly chatLimit: number;
  private readonly now: () => number;
  /** The save in progress; saves run one at a time, as each rewrites the index. */
  private saving: Promise<void> = Promise.resolve();
  /** Every saved chat's search text, once a search has read them. */
  private texts: Map<string, string[]> | null = null;

  /**
   * @param store - Where the records live.
   * @param options - Limits and the clock.
   */
  constructor(
    private readonly store: LocalStore,
    options: ChatStoreOptions = {},
  ) {
    this.chatLimit = options.chatLimit ?? DEFAULT_CHAT_LIMIT;
    this.now = options.now ?? Date.now;
  }

  /** The saved chat with this id, or `null`. */
  async chat(id: string): Promise<StoredChat | null> {
    const value = unwrap(await this.store.get(CHAT_PREFIX + id));
    return isStoredChat(value) && value.id === id ? value : null;
  }

  /** Saves a chat, replacing its earlier save, and forgets the oldest chats past the limit. */
  saveChat(chat: StoredChat): Promise<void> {
    const saved = this.saving.then(() => this.write(chat));
    this.saving = saved.catch(() => undefined);
    return saved;
  }

  private async write(chat: StoredChat): Promise<void> {
    const text = searchTextOf(chat);
    await this.store.put(CHAT_PREFIX + chat.id, { version: FORMAT, value: chat });
    await this.store.put(TEXT_PREFIX + chat.id, { version: FORMAT, value: text });
    this.texts?.set(chat.id, text);
    const index = (await this.index()).filter((entry) => entry.id !== chat.id);
    index.push({ id: chat.id, savedAt: this.now() });
    index.sort((a, b) => b.savedAt - a.savedAt);
    for (const evicted of index.splice(this.chatLimit)) {
      await this.store.delete(CHAT_PREFIX + evicted.id);
      await this.store.delete(TEXT_PREFIX + evicted.id);
      this.texts?.delete(evicted.id);
    }
    await this.store.put(INDEX_KEY, { version: FORMAT, value: index });
  }

  /**
   * Saved chats whose text contains `query`, case ignored, each with a
   * snippet around its first match; nothing for a blank query.
   */
  async search(query: string): Promise<StoredHit[]> {
    const needle = query.trim().toLowerCase();
    if (needle === '') return [];
    const hits: StoredHit[] = [];
    for (const [id, texts] of await this.allTexts()) {
      for (const text of texts) {
        const at = text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        hits.push({ id, snippet: snippetOf(text, at, needle.length) });
        break;
      }
    }
    return hits;
  }

  /** The chat list as last saved, or `null`. */
  async recents(): Promise<RecentChat[] | null> {
    const value = unwrap(await this.store.get(RECENTS_KEY));
    return Array.isArray(value) ? (value as RecentChat[]) : null;
  }

  /** Saves the whole chat list (every project's chats, newest first). */
  async saveRecents(recents: readonly RecentChat[]): Promise<void> {
    await this.store.put(RECENTS_KEY, { version: FORMAT, value: recents });
  }

  /** The workspaces as last saved, or `null`. */
  async workspaces(): Promise<Workspaces | null> {
    const value = unwrap(await this.store.get(WORKSPACES_KEY));
    return isRecord(value) && Array.isArray(value.workspaces)
      ? (value as unknown as Workspaces)
      : null;
  }

  /** Saves the workspaces. */
  async saveWorkspaces(workspaces: Workspaces): Promise<void> {
    await this.store.put(WORKSPACES_KEY, { version: FORMAT, value: workspaces });
  }

  private async index(): Promise<IndexEntry[]> {
    const value = unwrap(await this.store.get(INDEX_KEY));
    return isIndex(value) ? value : [];
  }

  private async allTexts(): Promise<Map<string, string[]>> {
    if (this.texts !== null) return this.texts;
    const texts = new Map<string, string[]>();
    for (const entry of await this.index()) {
      const text = unwrap(await this.store.get(TEXT_PREFIX + entry.id));
      if (isTexts(text)) texts.set(entry.id, text);
    }
    this.texts = texts;
    return texts;
  }
}
