import type { FetchLike, OpenSocket, PairedBridge, WebSocketLike } from '@pirc/client';
import {
  AUTH_CHECK_PATH,
  CLOSE_CODE_UNPAIRED,
  PAIR_PATH,
  PROTOCOL_VERSION,
  formatPairingLink,
  parseClientRequest,
  parsePairRequest,
  presentedSecret,
  type ClientRequest,
  type ProjectSummary,
  type SessionSummary,
} from '@pirc/protocol';

import type { PairingStorage } from '@/platform/pairing-storage';

/** A stored session in the fake bridge: its summary, pi's messages, and whether pi is running. */
export interface FakeSession {
  summary: SessionSummary;
  messages: unknown[];
  streaming: boolean;
}

/**
 * An in-memory bridge that speaks `@pirc/protocol` at the app's network
 * boundary (the injected `openSocket` and `fetch`). The real `@pirc/client`
 * runs on top of it; the client's own behaviour against the real bridge is
 * covered in `packages/client`. Sockets fail like React Native's do when a
 * handshake is refused: an `error`, then nothing.
 */
export class FakeBridge {
  readonly url = 'ws://100.101.102.103:7778';
  readonly projects: ProjectSummary[] = [{ cwd: '/home/me/code/app', name: 'app' }];
  readonly sessions = new Map<string, FakeSession>();
  /** Request types in arrival order, for assertions. */
  readonly requests: string[] = [];
  /** Every `pi_command` in arrival order, with its pi command payload. */
  readonly commands: { readonly sessionId: string; readonly command: Record<string, unknown> }[] =
    [];
  /** Per-session prompt queues, as pi reports them through `queue_update`. */
  readonly queue = new Map<string, { steering: string[]; followUp: string[] }>();
  reachable = true;
  private readonly codes = new Set<string>();
  private readonly secrets = new Set<string>();
  private readonly sockets = new Map<FakeSocket, string>();
  private nextCode = 1;
  private nextSession = 1;

  /** Issues a one-time code and returns the pairing link the laptop would show. */
  issueLink(): string {
    const code = `code-${this.nextCode++}`;
    this.codes.add(code);
    return formatPairingLink({ bridgeUrl: this.url, code });
  }

  /** Pairs `secret` directly, as if the phone had paired earlier. */
  trust(secret: string): void {
    this.secrets.add(secret);
  }

  /** Stores a session in the first project. */
  addSession(title: string, messages: unknown[] = [], live = false): SessionSummary {
    const id = `session-${this.nextSession++}`;
    const summary: SessionSummary = {
      id,
      cwd: this.projects[0]?.cwd ?? '/',
      title,
      modified: 1_797_000_000_000 + this.nextSession,
      live,
    };
    this.sessions.set(id, { summary, messages, streaming: false });
    return summary;
  }

  /** Pushes a live pi event to every connected phone, as the bridge does; final messages are recorded. */
  push(sessionId: string, event: Record<string, unknown>): void {
    const session = this.sessions.get(sessionId);
    if (session !== undefined && event.type === 'message_end' && isMessage(event.message)) {
      session.messages.push(event.message);
    }
    for (const socket of this.sockets.keys()) {
      socket.deliver({ type: 'event', sessionId, event });
    }
  }

  /** Unpairs `secret`; its open sockets close with 4401, like `pair --revoke`. */
  revoke(secret: string): void {
    this.secrets.delete(secret);
    for (const [socket, owner] of this.sockets) {
      if (owner === secret) socket.serverClose(CLOSE_CODE_UNPAIRED);
    }
  }

  /** Drops every connection and refuses new ones until {@link goOnline}. */
  goOffline(): void {
    this.reachable = false;
    for (const socket of this.sockets.keys()) socket.serverClose(1006);
  }

  goOnline(): void {
    this.reachable = true;
  }

  readonly fetch: FetchLike = async (url, init) => {
    if (!this.reachable) throw new TypeError('Network request failed');
    const path = url.replace(this.url.replace('ws:', 'http:'), '');
    if (path === AUTH_CHECK_PATH) {
      const secret = presentedSecret(init?.headers?.authorization);
      return jsonResponse(secret !== null && this.secrets.has(secret) ? 204 : 401, null);
    }
    if (path !== PAIR_PATH || init?.method !== 'POST') return jsonResponse(404, null);
    const parsed = parsePairRequest(JSON.parse(init.body ?? 'null'));
    if (!parsed.ok) {
      return jsonResponse(400, {
        ok: false,
        error: { code: 'invalid_request', message: parsed.reason },
      });
    }
    if (!this.codes.delete(parsed.request.code)) {
      return jsonResponse(403, {
        ok: false,
        error: { code: 'invalid_code', message: 'unknown code' },
      });
    }
    this.secrets.add(parsed.request.secret);
    return jsonResponse(200, { ok: true, clientId: 'c1' });
  };

  readonly openSocket: OpenSocket = (url, headers) => {
    const socket = new FakeSocket(this);
    const secret = presentedSecret(headers.authorization) ?? '';
    setTimeout(() => {
      if (url !== this.url || !this.reachable || !this.secrets.has(secret)) {
        socket.onerror?.({});
        return;
      }
      this.sockets.set(socket, secret);
      socket.onopen?.({});
      socket.deliver({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
    }, 0);
    return socket;
  };

  /** @internal Called by a socket when the app sends a frame. */
  receive(socket: FakeSocket, text: string): void {
    const parsed = parseClientRequest(JSON.parse(text));
    if (!parsed.ok) return;
    const request = parsed.request;
    this.requests.push(request.type);
    const answer = this.answer(request);
    setTimeout(() => {
      socket.deliver({ type: 'response', id: request.id, ...answer });
    }, 0);
  }

  /** @internal */
  forget(socket: FakeSocket): void {
    this.sockets.delete(socket);
  }

  private answer(request: ClientRequest): Record<string, unknown> {
    const fail = (code: string, message: string) => ({ ok: false, error: { code, message } });
    switch (request.type) {
      case 'list_projects':
        return { ok: true, result: { projects: this.projects } };
      case 'list_sessions':
        return {
          ok: true,
          result: {
            sessions: [...this.sessions.values()]
              .map((session) => session.summary)
              .filter((summary) => summary.cwd === request.cwd)
              .sort((a, b) => b.modified - a.modified),
          },
        };
      case 'create_session': {
        const summary = this.addSession('New session', [], true);
        return { ok: true, result: { session: summary } };
      }
      case 'resume_session': {
        const session = this.sessions.get(request.sessionId);
        if (session === undefined) return fail('session_not_found', 'no such session');
        session.summary = { ...session.summary, live: true };
        return { ok: true, result: { session: session.summary } };
      }
      case 'close_session':
        return { ok: true, result: {} };
      case 'get_history': {
        const session = this.sessions.get(request.sessionId);
        if (session === undefined) return fail('session_not_live', 'not running');
        return { ok: true, result: { messages: session.messages } };
      }
      case 'pi_command': {
        const session = this.sessions.get(request.sessionId);
        if (session === undefined) return fail('session_not_live', 'not running');
        return this.answerPiCommand(request.sessionId, session, request.command);
      }
    }
  }

  /** Answers a `pi_command`: reads, prompts, aborts, or simply accepts. */
  private answerPiCommand(
    sessionId: string,
    session: FakeSession,
    command: Record<string, unknown>,
  ): Record<string, unknown> {
    this.commands.push({ sessionId, command });
    if (command.type === 'get_messages') {
      return { ok: true, result: { data: { messages: session.messages } } };
    }
    if (command.type === 'get_state') {
      return { ok: true, result: { data: { sessionId, isStreaming: session.streaming } } };
    }
    if (command.type === 'prompt') {
      const running = session.streaming;
      session.streaming = true;
      if (running) {
        // pi queues (or steers) prompts sent mid-run and reports the queue.
        const previous = this.queue.get(sessionId) ?? { steering: [], followUp: [] };
        const steering = command.streamingBehavior === 'steer';
        const message = String(command.message ?? '');
        const queue = {
          steering: steering ? [...previous.steering, message] : previous.steering,
          followUp: steering ? previous.followUp : [...previous.followUp, message],
        };
        this.queue.set(sessionId, queue);
        this.push(sessionId, {
          type: 'queue_update',
          steering: queue.steering,
          followUp: queue.followUp,
        });
        return {
          ok: true,
          result: { data: { disposition: command.streamingBehavior ?? 'followUp' } },
        };
      }
      const message = {
        role: 'user',
        content: [{ type: 'text', text: String(command.message ?? '') }],
      };
      this.push(sessionId, { type: 'message_start', message });
      this.push(sessionId, { type: 'message_end', message });
      this.push(sessionId, { type: 'agent_start' });
      return { ok: true, result: { data: { disposition: 'started' } } };
    }
    if (command.type === 'abort') {
      session.streaming = false;
      setTimeout(() => this.push(sessionId, { type: 'agent_settled' }), 0);
      return { ok: true, result: { data: null } };
    }
    return { ok: true, result: { data: null } };
  }
}

/** One fake socket; the app holds it through the `WebSocketLike` interface. */
class FakeSocket implements WebSocketLike {
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  private closed = false;

  constructor(private readonly bridge: FakeBridge) {}

  send(data: string): void {
    if (!this.closed) this.bridge.receive(this, data);
  }

  close(code = 1000): void {
    this.serverClose(code);
  }

  deliver(frame: unknown): void {
    if (!this.closed) this.onmessage?.({ data: JSON.stringify(frame) });
  }

  serverClose(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.bridge.forget(this);
    setTimeout(() => this.onclose?.({ code }), 0);
  }
}

function jsonResponse(status: number, body: unknown) {
  return { status, json: async () => body };
}

/** A pi message as events carry it: enough shape to be recorded on `message_end`. */
function isMessage(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Pairing storage in memory, standing in for the phone's secure storage. */
export class MemoryPairingStorage implements PairingStorage {
  saved: PairedBridge | null = null;

  constructor(initial: PairedBridge | null = null) {
    this.saved = initial;
  }

  async load(): Promise<PairedBridge | null> {
    return this.saved;
  }

  async save(pairing: PairedBridge): Promise<void> {
    this.saved = pairing;
  }

  async clear(): Promise<void> {
    this.saved = null;
  }
}
