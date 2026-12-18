import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEvent,
  BridgeClient,
  SessionMirror,
  transcriptFromMessages,
  type MirrorStatus,
  type Transcript,
} from '../src/index.js';
import { nodeSocket, startTestBridge, type TestBridge } from './support/test-bridge.js';

let bridge: TestBridge | undefined;
let client: BridgeClient | undefined;
let mirror: SessionMirror | undefined;

afterEach(async () => {
  mirror?.dispose();
  client?.close();
  await bridge?.dispose();
  mirror = undefined;
  client = undefined;
  bridge = undefined;
});

async function openClient(subject: TestBridge): Promise<BridgeClient> {
  client = new BridgeClient({
    url: subject.url,
    secret: await subject.pairedSecret(),
    openSocket: nodeSocket,
    fetch,
    retryDelaysMs: [50],
  });
  await expect.poll(() => client?.state.status).toBe('open');
  return client;
}

async function newSession(subject: BridgeClient, cwd: string): Promise<string> {
  return (await subject.request({ type: 'create_session', cwd })).session.id;
}

/** The transcript pi itself would give for the session, for comparison. */
async function authoritative(subject: BridgeClient, sessionId: string): Promise<Transcript> {
  const { data } = await subject.request({
    type: 'pi_command',
    sessionId,
    command: { type: 'get_messages' },
  });
  return transcriptFromMessages((data as { messages?: unknown }).messages);
}

async function waitForSettled(subject: SessionMirror): Promise<void> {
  await expect
    .poll(() => !subject.transcript.running && subject.transcript.items.length > 0, {
      timeout: 30_000,
    })
    .toBe(true);
}

function statuses(subject: SessionMirror): MirrorStatus[] {
  const seen: MirrorStatus[] = [subject.status];
  subject.onChange(() => {
    if (seen.at(-1) !== subject.status) seen.push(subject.status);
  });
  return seen;
}

describe('Given a mirror of a live session', () => {
  it('when the phone prompts, then the streamed transcript ends identical to what pi recorded', async () => {
    bridge = await startTestBridge(['Hello ', 'from ', 'pi.']);
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    expect(mirror.status).toBe('ready');
    expect(mirror.transcript.items).toEqual([]);

    const changes: Transcript[] = [];
    mirror.onChange((transcript) => changes.push(transcript));
    await mirror.prompt('Say hello');
    await waitForSettled(mirror);

    expect(mirror.transcript.items).toMatchObject([
      { kind: 'user', text: 'Say hello' },
      {
        kind: 'assistant',
        streaming: false,
        stopReason: 'stop',
        blocks: [{ kind: 'text', text: 'Hello from pi.' }],
      },
    ]);
    expect(changes.some((transcript) => transcript.running)).toBe(true);
    expect(mirror.transcript.items).toEqual((await authoritative(phone, sessionId)).items);
  });

  it('when the model calls a tool, then the tool card shows the real command and its output', async () => {
    bridge = await startTestBridge({
      turns: [
        { toolCall: { name: 'bash', arguments: { command: 'echo pirc-tool-ok' } } },
        { text: ['Ran it.'] },
      ],
    });
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    await mirror.prompt('Run the check');
    await waitForSettled(mirror);

    expect(mirror.transcript.items).toMatchObject([
      { kind: 'user', text: 'Run the check' },
      {
        kind: 'assistant',
        stopReason: 'toolUse',
        blocks: [
          {
            kind: 'tool',
            name: 'bash',
            args: { command: 'echo pirc-tool-ok' },
            status: 'done',
            output: expect.stringContaining('pirc-tool-ok') as unknown,
          },
        ],
      },
      { kind: 'assistant', blocks: [{ kind: 'text', text: 'Ran it.' }] },
    ]);
    expect(mirror.transcript.items).toEqual((await authoritative(phone, sessionId)).items);
  });

  it('when the connection drops and returns, then the mirror resyncs and keeps working', async () => {
    bridge = await startTestBridge(['First.']);
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    await mirror.prompt('One');
    await waitForSettled(mirror);
    const seen = statuses(mirror);

    await bridge.restartServer();
    await expect
      .poll(() => seen.includes('resyncing') && mirror?.status === 'ready', { timeout: 10_000 })
      .toBe(true);
    expect(mirror.transcript.items).toEqual((await authoritative(phone, sessionId)).items);

    await mirror.prompt('Two');
    await expect.poll(() => mirror?.transcript.items.length, { timeout: 30_000 }).toBe(4);
    await waitForSettled(mirror);
    expect(mirror.transcript.items.map((item) => item.kind)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
  });

  it('when a stored session is opened, then it is resumed and shows its earlier conversation', async () => {
    bridge = await startTestBridge(['Remembered.']);
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    const first = new SessionMirror({ client: phone, sessionId });
    await first.start();
    await first.prompt('Keep this');
    await waitForSettled(first);
    first.dispose();
    await phone.request({ type: 'close_session', sessionId });

    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    expect(mirror.status).toBe('ready');
    expect(mirror.transcript.items).toMatchObject([
      { kind: 'user', text: 'Keep this' },
      { kind: 'assistant', blocks: [{ kind: 'text', text: 'Remembered.' }] },
    ]);
  });

  it('when the session is closed from elsewhere, then the mirror reports closed and keeps the transcript', async () => {
    bridge = await startTestBridge(['Bye.']);
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    await mirror.prompt('Hi');
    await waitForSettled(mirror);

    await phone.request({ type: 'close_session', sessionId });
    await expect.poll(() => mirror?.status).toBe('closed');
    expect(mirror.transcript.items).toHaveLength(2);
  });

  it('when the session does not exist, then start fails and the mirror reports failed', async () => {
    bridge = await startTestBridge();
    const phone = await openClient(bridge);
    mirror = new SessionMirror({ client: phone, sessionId: 'no-such-session' });
    await expect(mirror.start()).rejects.toMatchObject({ code: 'session_not_found' });
    expect(mirror.status).toBe('failed');
  });
});

describe('Given only the live events of a real run (no refresh)', () => {
  it.each([
    ['a text reply', ['Streamed ', 'text.'] as const],
    [
      'a tool call and a reply',
      {
        turns: [
          { toolCall: { name: 'bash', arguments: { command: 'echo streamed-tool' } } },
          { text: ['Done.'] },
        ],
      },
    ],
  ])(
    "when %s is folded through applyEvent, then the result equals pi's record",
    async (_case, script) => {
      bridge = await startTestBridge(script);
      const phone = await openClient(bridge);
      const sessionId = await newSession(phone, bridge.project);
      let streamed: Transcript = transcriptFromMessages([]);
      let settled = false;
      phone.onEvent((id, event) => {
        if (id !== sessionId) return;
        streamed = applyEvent(streamed, event);
        if (event.type === 'agent_settled') settled = true;
      });
      await phone.request({
        type: 'pi_command',
        sessionId,
        command: { type: 'prompt', message: 'Go' },
      });
      await expect.poll(() => settled, { timeout: 30_000 }).toBe(true);

      expect(streamed.running).toBe(false);
      expect(streamed.items).toEqual((await authoritative(phone, sessionId)).items);
    },
  );
});

describe('Given a mirror used by a UI that mounts and unmounts', () => {
  it('when it is only constructed, then it listens to nothing until started', async () => {
    bridge = await startTestBridge(['Quiet.']);
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await phone.request({
      type: 'pi_command',
      sessionId,
      command: { type: 'prompt', message: 'Hi' },
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(mirror.status).toBe('idle');
    expect(mirror.version).toBe(0);
    expect(mirror.transcript.items).toEqual([]);
  });

  it('when it is disposed and started again, then it reloads and follows the session again', async () => {
    bridge = await startTestBridge(['Again.']);
    const phone = await openClient(bridge);
    const sessionId = await newSession(phone, bridge.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    mirror.dispose();
    expect(mirror.status).toBe('idle');

    const versionBefore = mirror.version;
    await mirror.start();
    expect(mirror.version).toBeGreaterThan(versionBefore);
    await mirror.prompt('Once more');
    await waitForSettled(mirror);
    expect(mirror.transcript.items).toMatchObject([
      { kind: 'user', text: 'Once more' },
      { kind: 'assistant', blocks: [{ kind: 'text', text: 'Again.' }] },
    ]);
  });
});
