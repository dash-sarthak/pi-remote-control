import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  applyEvent,
  BridgeClient,
  SessionMirror,
  transcriptFromMessages,
  type MirrorStatus,
  type Transcript,
} from '../../src/index.js';
import {
  nodeSocket,
  startTestBridge,
  type ScriptedModelScript,
  type TestBridge,
} from '../support/test-bridge.js';
import { assertMatches } from '../support/match.js';
import { untilEqual, untilTrue } from '../support/wait.js';

let bridge: TestBridge;
let client: BridgeClient | undefined;
let mirror: SessionMirror | undefined;

// One bridge for the file (issue #68); each case resets it on its way in,
// with its own model script, and on its way out.
before(async () => {
  bridge = await startTestBridge();
});

after(async () => {
  await bridge.dispose();
});

afterEach(async () => {
  mirror?.dispose();
  client?.close();
  mirror = undefined;
  client = undefined;
  await bridge.reset();
});

/** The file's bridge, reset to a clean state and armed with `script`. */
async function start(script: ScriptedModelScript = ['Hello ', 'there.']): Promise<TestBridge> {
  await bridge.reset(script);
  return bridge;
}

async function openClient(subject: TestBridge): Promise<BridgeClient> {
  client = new BridgeClient({
    url: subject.url,
    secret: await subject.pairedSecret(),
    openSocket: nodeSocket,
    fetch,
    retryDelaysMs: [50],
  });
  await untilEqual(() => client?.state.status, 'open');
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
  await untilTrue(
    () => !subject.transcript.running && subject.transcript.items.length > 0,
    'the mirror to settle with items',
    30_000,
  );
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
    const subject = await start(['Hello ', 'from ', 'pi.']);
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    assert.equal(mirror.status, 'ready');
    assert.deepEqual(mirror.transcript.items, []);

    const changes: Transcript[] = [];
    mirror.onChange((transcript) => changes.push(transcript));
    await mirror.prompt('Say hello');
    await waitForSettled(mirror);

    assertMatches(mirror.transcript.items, [
      { kind: 'user', text: 'Say hello' },
      {
        kind: 'assistant',
        streaming: false,
        stopReason: 'stop',
        blocks: [{ kind: 'text', text: 'Hello from pi.' }],
      },
    ]);
    assert.ok(changes.some((transcript) => transcript.running));
    assert.deepEqual(mirror.transcript.items, (await authoritative(phone, sessionId)).items);
  });

  it('when the model calls a tool, then the tool card shows the real command and its output', async () => {
    const subject = await start({
      turns: [
        { toolCall: { name: 'bash', arguments: { command: 'echo pirc-tool-ok' } } },
        { text: ['Ran it.'] },
      ],
    });
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    await mirror.prompt('Run the check');
    await waitForSettled(mirror);

    const [first, second, third] = mirror.transcript.items;
    assertMatches(first, { kind: 'user', text: 'Run the check' });
    assertMatches(second, {
      kind: 'assistant',
      stopReason: 'toolUse',
      blocks: [
        {
          kind: 'tool',
          name: 'bash',
          args: { command: 'echo pirc-tool-ok' },
          status: 'done',
        },
      ],
    });
    const tool = second?.kind === 'assistant' ? second.blocks[0] : undefined;
    assert.ok(tool?.kind === 'tool' && tool.output.includes('pirc-tool-ok'));
    assertMatches(third, { kind: 'assistant', blocks: [{ kind: 'text', text: 'Ran it.' }] });
    assert.deepEqual(mirror.transcript.items, (await authoritative(phone, sessionId)).items);
  });

  it('when the connection drops and returns, then the mirror resyncs and keeps working', async () => {
    const subject = await start(['First.']);
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    await mirror.prompt('One');
    await waitForSettled(mirror);
    const seen = statuses(mirror);

    await subject.restartServer();
    await untilTrue(
      () => seen.includes('resyncing') && mirror?.status === 'ready',
      'the resync',
      10_000,
    );
    assert.deepEqual(mirror.transcript.items, (await authoritative(phone, sessionId)).items);

    await mirror.prompt('Two');
    await untilEqual(() => mirror?.transcript.items.length, 4, 30_000);
    await waitForSettled(mirror);
    assert.deepEqual(
      mirror.transcript.items.map((item) => item.kind),
      ['user', 'assistant', 'user', 'assistant'],
    );
  });

  it('when a stored session is opened, then it is resumed and shows its earlier conversation', async () => {
    const subject = await start(['Remembered.']);
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    const first = new SessionMirror({ client: phone, sessionId });
    await first.start();
    await first.prompt('Keep this');
    await waitForSettled(first);
    first.dispose();
    await phone.request({ type: 'close_session', sessionId });

    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    assert.equal(mirror.status, 'ready');
    assertMatches(mirror.transcript.items, [
      { kind: 'user', text: 'Keep this' },
      { kind: 'assistant', blocks: [{ kind: 'text', text: 'Remembered.' }] },
    ]);
  });

  it('when the session is closed from elsewhere, then the mirror reports closed and keeps the transcript', async () => {
    const subject = await start(['Bye.']);
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    await mirror.prompt('Hi');
    await waitForSettled(mirror);

    await phone.request({ type: 'close_session', sessionId });
    await untilEqual(() => mirror?.status, 'closed');
    assert.equal(mirror.transcript.items.length, 2);
  });

  it('when the session does not exist, then start fails and the mirror reports failed', async () => {
    const subject = await start();
    const phone = await openClient(subject);
    mirror = new SessionMirror({ client: phone, sessionId: 'no-such-session' });
    await assert.rejects(mirror.start(), { code: 'session_not_found' });
    assert.equal(mirror.status, 'failed');
  });
});

describe('Given only the live events of a real run (no refresh)', () => {
  const runs: [string, ScriptedModelScript][] = [
    ['a text reply', ['Streamed ', 'text.']],
    [
      'a tool call and a reply',
      {
        turns: [
          { toolCall: { name: 'bash', arguments: { command: 'echo streamed-tool' } } },
          { text: ['Done.'] },
        ],
      },
    ],
  ];
  for (const [kind, script] of runs) {
    it(`when ${kind} is folded through applyEvent, then the result equals pi's record`, async () => {
      const subject = await start(script);
      const phone = await openClient(subject);
      const sessionId = await newSession(phone, subject.project);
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
      await untilTrue(() => settled, 'the run to settle', 30_000);

      assert.equal(streamed.running, false);
      assert.deepEqual(streamed.items, (await authoritative(phone, sessionId)).items);
    });
  }
});

describe('Given a mirror used by a UI that mounts and unmounts', () => {
  it('when it is only constructed, then it listens to nothing until started', async () => {
    const subject = await start(['Quiet.']);
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await phone.request({
      type: 'pi_command',
      sessionId,
      command: { type: 'prompt', message: 'Hi' },
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.equal(mirror.status, 'idle');
    assert.equal(mirror.version, 0);
    assert.deepEqual(mirror.transcript.items, []);
  });

  it('when it is disposed and started again, then it reloads and follows the session again', async () => {
    const subject = await start(['Again.']);
    const phone = await openClient(subject);
    const sessionId = await newSession(phone, subject.project);
    mirror = new SessionMirror({ client: phone, sessionId });
    await mirror.start();
    mirror.dispose();
    assert.equal(mirror.status, 'idle');

    const versionBefore = mirror.version;
    await mirror.start();
    assert.ok(mirror.version > versionBefore);
    await mirror.prompt('Once more');
    await waitForSettled(mirror);
    assertMatches(mirror.transcript.items, [
      { kind: 'user', text: 'Once more' },
      { kind: 'assistant', blocks: [{ kind: 'text', text: 'Again.' }] },
    ]);
  });
});
