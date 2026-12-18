import type { PiEvent } from '@pirc/protocol';
import type { BridgeClient, ConnectionState } from './bridge-client.js';
import {
  applyEvent,
  EMPTY_TRANSCRIPT,
  transcriptFromMessages,
  type Transcript,
} from './transcript.js';

/**
 * Where a mirror stands.
 *
 * - `idle`: created, {@link SessionMirror.start} not called yet.
 * - `loading`: resuming the session and reading its messages.
 * - `ready`: in sync; live events are applied as they arrive.
 * - `resyncing`: the connection came back; re-reading the session.
 * - `closed`: the session's pi process stopped; the transcript is kept.
 * - `failed`: `start` failed (see {@link SessionMirror.error}).
 */
export type MirrorStatus = 'idle' | 'loading' | 'ready' | 'resyncing' | 'closed' | 'failed';

/** What to do with a prompt sent while pi is still running: steer the run, or queue it for after. */
export type WhileRunning = 'steer' | 'followUp';

/** Options for {@link SessionMirror}. */
export interface SessionMirrorOptions {
  readonly client: BridgeClient;
  readonly sessionId: string;
}

/**
 * Keeps one session's {@link Transcript} in sync with the bridge.
 *
 * Construction has no side effects: {@link start} subscribes to the client,
 * and {@link dispose} unsubscribes and returns the mirror to `idle`, after
 * which `start` may be called again (a screen that unmounts and remounts).
 * {@link version} increases on every change, for `useSyncExternalStore`.
 *
 * `start` resumes the session (so a stored one becomes live) and loads its
 * messages; live events then stream into the transcript. Two refreshes keep
 * it exact: after every reconnect the session is re-read (events were
 * missed), and after every `agent_settled` the messages are re-read so the
 * transcript matches pi's record. A refresh is discarded if newer events
 * arrived meanwhile.
 */
export class SessionMirror {
  private currentStatus: MirrorStatus = 'idle';
  private currentTranscript: Transcript = EMPTY_TRANSCRIPT;
  private failure: Error | undefined;
  private eventsApplied = 0;
  private changes = 0;
  private readonly listeners = new Set<(transcript: Transcript) => void>();
  private unsubscribe: (() => void)[] = [];

  /** @param options - The connection and the session to mirror. */
  constructor(private readonly options: SessionMirrorOptions) {}

  /** Increases by one on every transcript or status change. */
  get version(): number {
    return this.changes;
  }

  /** The mirror's status. */
  get status(): MirrorStatus {
    return this.currentStatus;
  }

  /** The session's conversation as currently known. */
  get transcript(): Transcript {
    return this.currentTranscript;
  }

  /** Why `start` failed, when the status is `failed`. */
  get error(): Error | undefined {
    return this.failure;
  }

  /**
   * Registers `listener` for every transcript or status change.
   *
   * @returns A function that removes the listener.
   */
  onChange(listener: (transcript: Transcript) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Resumes the session and loads it.
   *
   * @throws The request's error (for example `BridgeRequestError` with `session_not_found`); the status becomes `failed`.
   */
  async start(): Promise<void> {
    this.subscribe();
    this.setStatus('loading');
    try {
      await this.load();
      this.setStatus('ready');
    } catch (error) {
      this.failure = error as Error;
      this.setStatus('failed');
      throw error;
    }
  }

  /**
   * Sends a prompt. While pi is running it is delivered as `whileRunning`
   * says (pi's `streamingBehavior`); otherwise it starts a run.
   *
   * @returns pi's disposition: `started`, `queued`, or `handled`.
   */
  async prompt(message: string, whileRunning: WhileRunning = 'followUp'): Promise<string> {
    const command = this.currentTranscript.running
      ? { type: 'prompt', message, streamingBehavior: whileRunning }
      : { type: 'prompt', message };
    const { data } = await this.options.client.request({
      type: 'pi_command',
      sessionId: this.options.sessionId,
      command,
    });
    const disposition = (data as { disposition?: unknown } | null)?.disposition;
    return typeof disposition === 'string' ? disposition : 'started';
  }

  /** Aborts pi's current run; resolves once pi is idle. */
  async abort(): Promise<void> {
    await this.options.client.request({
      type: 'pi_command',
      sessionId: this.options.sessionId,
      command: { type: 'abort' },
    });
  }

  /**
   * Stops following the session: unsubscribes from the client and returns
   * to `idle`. Listeners added with {@link onChange} stay registered.
   */
  dispose(): void {
    for (const stop of this.unsubscribe) stop();
    this.unsubscribe = [];
    this.setStatus('idle');
  }

  private subscribe(): void {
    if (this.unsubscribe.length > 0) return;
    const { client, sessionId } = this.options;
    this.unsubscribe = [
      client.onEvent((id, event) => {
        if (id === sessionId) this.handleEvent(event);
      }),
      client.onSessionClosed((id) => {
        if (id === sessionId && this.currentStatus !== 'failed') this.setStatus('closed');
      }),
      client.onStateChange((state) => {
        this.handleConnection(state);
      }),
    ];
  }

  /** Resumes the session and replaces the transcript with pi's messages. */
  private async load(): Promise<void> {
    const { client, sessionId } = this.options;
    await client.request({ type: 'resume_session', sessionId });
    const [state, messages] = await Promise.all([
      client.request({ type: 'pi_command', sessionId, command: { type: 'get_state' } }),
      client.request({ type: 'pi_command', sessionId, command: { type: 'get_messages' } }),
    ]);
    const running = (state.data as { isStreaming?: unknown } | null)?.isStreaming === true;
    this.setTranscript(
      transcriptFromMessages((messages.data as { messages?: unknown } | null)?.messages, running),
    );
  }

  private handleEvent(event: PiEvent): void {
    if (this.currentStatus !== 'ready') return;
    this.eventsApplied += 1;
    this.setTranscript(applyEvent(this.currentTranscript, event));
    if (event.type === 'agent_settled') void this.refreshAfterSettle();
  }

  /** Re-reads the messages so the transcript matches pi's record, unless newer events arrived. */
  private async refreshAfterSettle(): Promise<void> {
    const before = this.eventsApplied;
    try {
      const { data } = await this.options.client.request({
        type: 'pi_command',
        sessionId: this.options.sessionId,
        command: { type: 'get_messages' },
      });
      if (this.eventsApplied !== before || this.currentStatus !== 'ready') return;
      const snapshot = transcriptFromMessages((data as { messages?: unknown } | null)?.messages);
      this.setTranscript({ ...snapshot, queue: this.currentTranscript.queue });
    } catch {
      // A failed refresh leaves the streamed transcript in place; the next settle or reconnect retries.
    }
  }

  private handleConnection(state: ConnectionState): void {
    if (state.status !== 'open') return;
    if (this.currentStatus !== 'ready' && this.currentStatus !== 'resyncing') return;
    this.setStatus('resyncing');
    this.load().then(
      () => {
        if (this.currentStatus === 'resyncing') this.setStatus('ready');
      },
      () => {
        // The connection dropped again or the session is gone; the next `open` retries.
      },
    );
  }

  private setStatus(status: MirrorStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    this.emit();
  }

  private setTranscript(transcript: Transcript): void {
    this.currentTranscript = transcript;
    this.emit();
  }

  private emit(): void {
    this.changes += 1;
    for (const listener of this.listeners) listener(this.currentTranscript);
  }
}
