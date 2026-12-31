import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  BridgeClient,
  ChatBackend,
  wireMessage,
  type WireEvent,
  type WireMessage,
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
let clients: BridgeClient[] = [];

// One bridge for the file (issue #68); each case resets it on its way in, with
// its own model script, and on its way out.
before(async () => {
  bridge = await startTestBridge();
});

after(async () => {
  await bridge.dispose();
});

afterEach(async () => {
  for (const client of clients) client.close();
  clients = [];
  await bridge.reset();
});

/** The file's bridge, reset to a clean state and armed with `script`. */
async function start(script: ScriptedModelScript = ['Hello ', 'there.']): Promise<TestBridge> {
  await bridge.reset(script);
  return bridge;
}

/** A connected client, as the phone holds one. */
async function connect(subject: TestBridge): Promise<BridgeClient> {
  const client = new BridgeClient({
    url: subject.url,
    secret: await subject.pairedSecret(),
    openSocket: nodeSocket,
    fetch,
    retryDelaysMs: [50],
  });
  clients.push(client);
  await untilEqual(() => client.state.status, 'open');
  return client;
}

async function backendOn(subject: TestBridge): Promise<ChatBackend> {
  return new ChatBackend({ client: await connect(subject) });
}

/** Attaches until the stream ends, collecting every event. */
async function attachAll(
  backend: ChatBackend,
  sessionId: string,
): Promise<{ settled: boolean; events: WireEvent[] }> {
  const events: WireEvent[] = [];
  const settled = await backend.attach(
    sessionId,
    (event) => events.push(event),
    new AbortController().signal,
  );
  return { settled, events };
}

/** What pi itself has stored for the session, in wire shape. */
async function stored(client: BridgeClient, sessionId: string): Promise<WireMessage[]> {
  const { data } = await client.request({
    type: 'pi_command',
    sessionId,
    command: { type: 'get_messages' },
  });
  const messages = (data as { messages?: unknown[] }).messages ?? [];
  return messages.flatMap((message) => wireMessage(message) ?? []);
}

function types(events: readonly WireEvent[]): string[] {
  return events.map((event) => event.type);
}

/** The text an assistant reply streamed: every block delta, joined. */
function streamedText(events: readonly WireEvent[]): string {
  return events
    .filter((event) => event.type === 'block_delta')
    .map((event) => String(event.delta))
    .join('');
}

/** How many times the bridge was asked for a chat's history, either way, since it last forgot. */
function historyReads(subject: TestBridge): number {
  return subject
    .requests()
    .filter((type) => type === 'get_history' || type === 'pi_command:get_messages').length;
}

/** How many messages the bridge sent in history answers since it last forgot. */
function messagesSent(subject: TestBridge): number {
  return subject.historiesSent().reduce((sum, history) => sum + history.sent, 0);
}

/** A chat that has been opened once and has run one turn that read a file. */
async function chatWithToolRun(): Promise<{
  subject: TestBridge;
  client: BridgeClient;
  backend: ChatBackend;
  id: string;
}> {
  const subject = await start({
    turns: [{ toolCall: { name: 'read', arguments: { path: 'notes.txt' } } }, { text: ['Done.'] }],
  });
  await writeFile(join(subject.project, 'notes.txt'), 'remember the milk\n');
  const client = await connect(subject);
  const backend = new ChatBackend({ client });
  const { id } = await backend.create(subject.project, null);
  await attachAll(backend, id);
  await backend.prompt(id, 'Read notes.txt', []);
  await attachAll(backend, id);
  await backend.whenSaved();
  return { subject, client, backend, id };
}

describe('Given the bridge allowlists one project', () => {
  it('when the app asks for workspaces, then the projects are the workspaces and the first is the default', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    assert.deepEqual(await backend.workspaces(), {
      home: null,
      defaultPath: subject.project,
      workspaces: [subject.project],
    });
  });

  it('when the app asks for recents, then every session comes back newest first, up to the limit', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const ids = [
      (await backend.create(subject.project, null)).id,
      (await backend.create(subject.project, null)).id,
      (await backend.create(subject.project, null)).id,
    ];

    const all = await backend.recent(10);
    assert.deepEqual(all.map((recent) => recent.id).sort(), [...ids].sort());
    assert.ok(all.every((recent) => recent.cwd === subject.project));
    const modified = all.map((recent) => recent.modified);
    assert.deepEqual(
      modified,
      [...modified].sort((a, b) => b - a),
    );
    assert.deepEqual(await backend.recent(2), all.slice(0, 2));
  });

  it('when the app searches, then sessions whose title contains the query match, case ignored', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'Why is the build red?', []);
    await attachAll(backend, id);
    await backend.create(subject.project, null);

    const hits = await backend.search('BUILD');
    assert.equal(hits.length, 1);
    assertMatches(hits[0], {
      id,
      title: 'Why is the build red?',
      cwd: subject.project,
      snippet: '',
    });
    assert.deepEqual(await backend.search('nothing like this'), []);
  });
});

describe('Given a new chat', () => {
  it('when created with no choice, then it answers its id and the model and effort it runs on', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const created = await backend.create(subject.project, null);
    assert.equal(typeof created.id, 'string');
    assert.deepEqual(created, {
      id: created.id,
      model: {
        provider: 'scripted',
        id: 'scripted-model',
        name: 'scripted-model',
        input: ['text'],
        thinkingLevels: ['off'],
      },
      thinking: 'off',
    });
  });

  it('when created on a choice naming a model pi does not have, then it still starts, on the default model', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const created = await backend.create(subject.project, {
      provider: 'zai-coding-cn',
      model: 'glm-5.4',
      thinking: 'high',
    });
    assert.equal(created.model?.id, 'scripted-model');
  });

  it('when put on a choice pi has, then it answers the model and the effort pi applied', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    const applied = await backend.setChoice(id, {
      provider: 'scripted',
      model: 'scripted-model',
      thinking: 'high',
    });
    assertMatches(applied.model, { provider: 'scripted', id: 'scripted-model' });
    assert.equal(applied.thinking, 'off');
  });

  it('when attached while idle, then a snapshot of the empty chat and settled arrive, and the stream ends settled', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);

    const { settled, events } = await attachAll(backend, id);
    assert.equal(settled, true);
    assert.equal(events.length, 2);
    assertMatches(events[0], {
      type: 'snapshot',
      running: false,
      messages: [],
      model: { id: 'scripted-model' },
      title: null,
      thinking: 'off',
    });
    assert.deepEqual(events[1], { type: 'settled' });
  });
});

describe('Given a prompt sent from the app', () => {
  it('when attached after sending, then the stream replays the whole run from the start and ends settled', async () => {
    const subject = await start(['Hello ', 'from ', 'pi.']);
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);

    assert.deepEqual(await backend.prompt(id, 'Say hello', []), { queued: false });
    const { settled, events } = await attachAll(backend, id);

    assert.equal(settled, true);
    assertMatches(events[0], { type: 'snapshot', running: true, messages: [] });
    assert.deepEqual(types(events.slice(1)), [
      'user_message',
      'message_start',
      'block_start',
      'block_delta',
      'block_delta',
      'block_delta',
      'message_end',
      'settled',
    ]);
    assert.deepEqual(events[1], { type: 'user_message', text: 'Say hello' });
    assert.equal(streamedText(events), 'Hello from pi.');
  });

  it('when the run has settled, then a new attach snapshots exactly what pi stored', async () => {
    const subject = await start(['Hello.']);
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'Say hello', []);
    await attachAll(backend, id);

    const { events } = await attachAll(backend, id);
    const pi = await stored(client, id);
    assertMatches(events[0], { type: 'snapshot', running: false, messages: pi });
    assert.deepEqual(pi, [
      { role: 'user', text: 'Say hello' },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello.' }], stopReason: 'stop' },
    ]);
  });

  it('when a message is sent mid-reply, then it is queued for the agent, the queue is streamed, and it runs after', async () => {
    const subject = await start({
      turns: [{ text: ['First ', 'reply.'], holdAfter: 1 }, { text: ['Second.'] }],
    });
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'one', []);
    const events: WireEvent[] = [];
    const attached = backend.attach(
      id,
      (event) => events.push(event),
      new AbortController().signal,
    );
    await untilEqual(() => subject.model.holding(), 1);

    assert.deepEqual(await backend.prompt(id, 'two', []), { queued: true });
    await untilTrue(() => events.some((event) => event.type === 'queue'), 'the queue event');
    assert.deepEqual(
      events.find((event) => event.type === 'queue'),
      {
        type: 'queue',
        messages: ['two'],
      },
    );

    subject.model.release();
    assert.equal(await attached, true);
    assert.deepEqual(
      events.filter((event) => event.type === 'user_message'),
      [
        { type: 'user_message', text: 'one' },
        { type: 'user_message', text: 'two' },
      ],
    );
    assert.equal(streamedText(events), 'First reply.Second.');
  });

  it('when stopped mid-reply, then the messages still queued are handed back and the stream settles', async () => {
    const subject = await start({ turns: [{ text: ['Long ', 'reply.'], holdAfter: 1 }] });
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'start', []);
    const attached = attachAll(backend, id);
    await untilEqual(() => subject.model.holding(), 1);
    await backend.prompt(id, 'later', []);

    assert.deepEqual(await backend.abort(id), ['later']);
    const { settled, events } = await attached;
    assert.equal(settled, true);
    assert.deepEqual(events.at(-1), { type: 'settled' });
    subject.model.release();
  });
});

describe('Given a reply already streaming when the app attaches', () => {
  it('when another phone started it, then the stream opens the reply with what streamed so far, then follows it', async () => {
    const subject = await start({ turns: [{ text: ['Hello ', 'from ', 'pi.'], holdAfter: 1 }] });
    const other = await connect(subject);
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    const otherSaw: string[] = [];
    other.onEvent((_session, event) => {
      const update = event.assistantMessageEvent as { type?: string } | undefined;
      if (update?.type !== undefined) otherSaw.push(update.type);
    });
    await other.request({
      type: 'pi_command',
      sessionId: id,
      command: { type: 'prompt', message: 'Say hello' },
    });
    await untilTrue(() => otherSaw.includes('text_delta'), "the other phone's first delta");

    const events: WireEvent[] = [];
    const attached = backend.attach(
      id,
      (event) => events.push(event),
      new AbortController().signal,
    );
    await untilTrue(() => events.length > 0, 'the first event');
    assertMatches(events[0], {
      type: 'snapshot',
      running: true,
      messages: [{ role: 'user', text: 'Say hello' }],
    });

    subject.model.release();
    assert.equal(await attached, true);
    const rest = events.slice(1);
    assert.deepEqual(rest[0], { type: 'message_start' });
    assert.deepEqual(rest[1], { type: 'block_start', index: 0, kind: 'text' });
    assert.equal(streamedText(rest), 'Hello from pi.');
    assert.equal(types(rest).at(-2), 'message_end');
    assert.equal(types(rest).at(-1), 'settled');
  });
});

/** A shell command that prints `one`, waits for the file `go` in the project, then prints `two`. */
const WAITING = 'echo one; while [ ! -e go ]; do sleep 0.05; done; echo two; echo > done';

/** Lets every {@link WAITING} command in the project finish. */
async function go(subject: TestBridge): Promise<void> {
  await writeFile(join(subject.project, 'go'), '');
}

/** Follows a chat in the background, collecting its events. */
function follow(
  backend: ChatBackend,
  id: string,
): { events: WireEvent[]; ended: Promise<boolean> } {
  const events: WireEvent[] = [];
  const ended = backend.attach(id, (event) => events.push(event), new AbortController().signal);
  return { events, ended };
}

/** What the last snapshot and the command events after it say of the user's commands. */
function shownCommands(events: readonly WireEvent[]): unknown[] {
  const from = types(events).lastIndexOf('snapshot');
  const shown = new Map<unknown, Record<string, unknown>>();
  for (const event of events.slice(from + 1)) {
    if (event.type === 'bash_start') {
      shown.set(event.id, { command: event.command, output: '', running: true });
    }
    const command = shown.get(event.id);
    if (command === undefined) continue;
    if (event.type === 'bash_output') command.output = String(command.output) + String(event.delta);
    if (event.type === 'bash_end') Object.assign(command, { output: event.output, running: false });
  }
  return [...shown.values()];
}

describe('Given a command of their own the user runs from the app', () => {
  afterEach(async () => {
    for (const name of ['go', 'done']) await rm(join(bridge.project, name), { force: true });
  });

  it('when attached after starting it, then the stream shows it running, then its result, and settles', async () => {
    const subject = await start();
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.runBash(id, WAITING, true);
    const { events, ended } = follow(backend, id);
    await untilTrue(
      () => events.some((event) => event.type === 'bash_output'),
      'the output so far',
    );
    assertMatches(events[0], { type: 'snapshot', running: true, messages: [] });
    assert.deepEqual(shownCommands(events), [{ command: WAITING, output: 'one\n', running: true }]);
    assertMatches(
      events.find((event) => event.type === 'bash_start'),
      { excluded: true },
    );
    await go(subject);
    assert.equal(await ended, true);
    assertMatches(events.at(-2), {
      type: 'bash_end',
      output: 'one\ntwo\n',
      exitCode: 0,
      cancelled: false,
    });
    assert.equal(events.at(-1)?.type, 'settled');
    const again = await attachAll(backend, id);
    const messages = await stored(client, id);
    assertMatches(messages[0], { role: 'bash', command: WAITING, excluded: true });
    assertMatches(again.events.at(-2), { type: 'snapshot', running: false, messages });
  });

  it('when it prints nothing, then the chat still shows it the next time it is opened', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    await backend.runBash(id, 'true', false);
    await untilTrue(
      async () => (await stored(client, id)).at(-1)?.role === 'bash',
      'pi stored the command',
    );
    const { events } = await attachAll(backend, id);
    assertMatches(events.at(-2), { type: 'snapshot', messages: await stored(client, id) });
    assert.equal(subject.model.requestCount(), 2);
  });

  it('when the connection drops while it runs, then a reattach shows its output so far and follows it to the end', async () => {
    const subject = await start();
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.runBash(id, WAITING, false);
    const first = follow(backend, id);
    await untilTrue(() => first.events.some((event) => event.type === 'bash_output'), 'output');
    await subject.restartServer();
    assert.equal(await first.ended, false);
    const second = follow(backend, id);
    await untilEqual(() => client.state.status, 'open');
    await untilTrue(() => historyReads(subject) >= 2, 'the history was read again');
    await go(subject);
    assert.equal(await second.ended, true);
    assertMatches(second.events[0], { type: 'snapshot', running: true });
    assert.deepEqual(shownCommands(second.events), [
      { command: WAITING, output: 'one\ntwo\n', running: false },
    ]);
  });

  it('when it finishes while the phone is disconnected, then a reattach shows the stored result, settled', async () => {
    const subject = await start();
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.runBash(id, WAITING, false);
    const first = follow(backend, id);
    await untilTrue(() => first.events.some((event) => event.type === 'bash_output'), 'output');
    await subject.stopServer();
    await go(subject);
    await untilTrue(() => existsSync(join(subject.project, 'done')), 'the command finished');
    await subject.restartServer();
    const { settled, events } = await attachAll(backend, id);
    assert.equal(settled, true);
    const snapshot = events[types(events).lastIndexOf('snapshot')];
    assertMatches(snapshot, { running: false, messages: await stored(client, id) });
    assertMatches((snapshot?.messages as unknown[]).at(-1), {
      role: 'bash',
      output: 'one\ntwo\n',
    });
  });

  it('when it runs during a reply that ends first, then the stream settles only once it has ended too', async () => {
    const subject = await start({ turns: [{ text: ['Hello ', 'there.'], holdAfter: 1 }] });
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'Hi', []);
    const { events, ended } = follow(backend, id);
    await untilTrue(() => streamedText(events) === 'Hello ', 'the reply began');
    await backend.runBash(id, WAITING, false);
    subject.model.release();
    await untilTrue(() => events.some((event) => event.type === 'message_end'), 'the reply ended');
    await untilEqual(async () => {
      const { data } = await client.request({
        type: 'pi_command',
        sessionId: id,
        command: { type: 'get_state' },
      });
      return (data as { isStreaming: boolean }).isStreaming;
    }, false);
    assert.ok(!types(events).includes('settled'));
    await go(subject);
    assert.equal(await ended, true);
    assert.deepEqual(types(events).slice(-2), ['bash_end', 'settled']);
  });

  it('when a prompt is sent while it runs, then it starts a run and the stream shows both to their ends', async () => {
    const subject = await start();
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.runBash(id, WAITING, false);
    assert.deepEqual(await backend.prompt(id, 'Hi', []), { queued: false });
    const { events, ended } = follow(backend, id);
    await untilTrue(() => types(events).includes('message_end'), 'the reply ended');
    await go(subject);
    assert.equal(await ended, true);
    assert.equal(streamedText(events), 'Hello there.');
    assert.deepEqual(shownCommands(events), [
      { command: WAITING, output: 'one\ntwo\n', running: false },
    ]);
    assert.equal(types(events).filter((type) => type === 'settled').length, 1);
  });

  it('when the user stops the chat, then the command is stopped and the stream settles', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.runBash(id, WAITING, false);
    const { events, ended } = follow(backend, id);
    await untilTrue(() => types(events).includes('bash_output'), 'output');
    assert.deepEqual(await backend.abort(id), []);
    assert.equal(await ended, true);
    assertMatches(events.at(-2), { type: 'bash_end', cancelled: true });
  });

  it('when another phone runs it, then this phone sees it running', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const other = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await attachAll(other, id);
    await backend.runBash(id, WAITING, false);
    await untilTrue(() => subject.requests().includes('run_command'), 'the command started');
    const { events, ended } = follow(other, id);
    await untilTrue(() => types(events).includes('bash_output'), 'output');
    await go(subject);
    assert.equal(await ended, true);
    assertMatches(shownCommands(events), [{ command: WAITING, running: false }]);
  });
});

describe('Given an attached stream', () => {
  it('when the connection drops mid-reply, then the stream ends unsettled, and a reattach introduces the reply as it streams on, its end whole', async () => {
    const subject = await start({ turns: [{ text: ['Hello ', 'again.'], holdAfter: 1 }] });
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'hi', []);
    const first = attachAll(backend, id);
    await untilEqual(() => subject.model.holding(), 1);

    await subject.restartServer();
    assert.equal((await first).settled, false);

    await untilEqual(() => client.state.status, 'open');
    subject.forgetRequests();
    const events: WireEvent[] = [];
    const second = backend.attach(id, (event) => events.push(event), new AbortController().signal);
    // The phone's own snapshot comes at once; release the reply once the bridge has answered too.
    await untilEqual(() => subject.historiesSent().length, 1);
    subject.model.release();
    assert.equal(await second, true);
    assertMatches(events[0], { type: 'snapshot', running: true });
    const rest = events.slice(1);
    // What streamed before the drop never reaches this phone again; pi's end carries the whole reply.
    assert.deepEqual(rest.slice(0, 3), [
      { type: 'message_start' },
      { type: 'block_start', index: 0, kind: 'text' },
      { type: 'block_delta', index: 0, delta: 'again.' },
    ]);
    assert.deepEqual(
      rest.find((event) => event.type === 'message_end'),
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello again.' }],
          stopReason: 'stop',
        },
      },
    );
  });

  it('when its signal aborts, then the attach rejects at once', async () => {
    const subject = await start({ turns: [{ text: ['Held ', 'reply.'], holdAfter: 1 }] });
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'hi', []);
    const controller = new AbortController();
    const attached = backend.attach(id, () => undefined, controller.signal);
    await untilEqual(() => subject.model.holding(), 1);

    controller.abort();
    await assert.rejects(attached, /aborted/);
    subject.model.release();
  });
});

describe('Given a stored chat', () => {
  it('when opened again after its pi process stopped, then it is resumed and its usage reads', async () => {
    const subject = await start(['Hi.']);
    const client = await connect(subject);
    const backend = new ChatBackend({ client });
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'hello', []);
    await attachAll(backend, id);
    await client.request({ type: 'close_session', sessionId: id });

    assert.equal(await backend.open(subject.project, id), id);
    const usage = await backend.usage(id);
    assert.deepEqual(usage.messages, { user: 1, assistant: 1 });
    assert.equal(usage.toolCalls, 0);
  });

  it('when opened with no id, then a new chat is created in the folder', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const id = await backend.open(subject.project, null);
    assert.ok((await backend.recent(10)).map((recent) => recent.id).includes(id));
  });
});

describe('Given a backend whose connection is not open yet', () => {
  it('when the app asks for something, then it waits for the connection instead of failing', async () => {
    const subject = await start();
    const client = new BridgeClient({
      url: subject.url,
      secret: await subject.pairedSecret(),
      openSocket: nodeSocket,
      fetch,
      retryDelaysMs: [50],
    });
    clients.push(client);
    const backend = new ChatBackend({ client });
    assert.notEqual(client.state.status, 'open');
    assert.deepEqual((await backend.workspaces()).workspaces, [subject.project]);
  });
});

describe('Given a chat the phone has already read', () => {
  it('when the user sends a prompt, then the run replays from its start, and the only history the bridge sends is that turn, read back once it settled', async () => {
    const subject = await start(['Hello.']);
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await attachAll(backend, id);
    subject.forgetRequests();

    assert.deepEqual(await backend.prompt(id, 'Say hello', []), { queued: false });
    const { settled, events } = await attachAll(backend, id);
    await backend.whenSaved();

    // The chat was read when it was empty, so all pi holds now is the turn.
    const [readBack] = subject.historiesSent();
    assert.equal(subject.historiesSent().length, 1);
    assertMatches(readBack, { sessionId: id, from: 0 });
    assert.equal(readBack?.sent, readBack?.count);
    assert.equal(historyReads(subject), 1);
    assert.equal(settled, true);
    assertMatches(events[0], { type: 'snapshot', running: true, messages: [] });
    assert.deepEqual(events[1], { type: 'user_message', text: 'Say hello' });
    assert.equal(streamedText(events), 'Hello.');
  });

  it('when the app attaches again after a run with tool calls, then the snapshot is exactly what pi stored, without asking the bridge', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    subject.forgetRequests();

    const { events } = await attachAll(backend, id);

    assert.equal(historyReads(subject), 0);
    const pi = await stored(client, id);
    assertMatches(events[0], { type: 'snapshot', running: false, messages: pi });
    assert.deepEqual(
      pi.map((message) => message.role),
      ['user', 'assistant', 'toolResult', 'assistant'],
    );
    assert.ok(JSON.stringify(pi).includes('remember the milk'));
  });

  it('when another phone runs a turn in it, then the phone reads back just that turn, and the next attach shows it without asking the bridge', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    const other = await connect(subject);
    let settledElsewhere = false;
    other.onEvent((session, event) => {
      if (session === id && event.type === 'agent_settled') settledElsewhere = true;
    });
    subject.forgetRequests();
    await other.request({
      type: 'pi_command',
      sessionId: id,
      command: { type: 'prompt', message: 'And again' },
    });
    await untilTrue(() => settledElsewhere, "the other phone's run to settle");
    await untilEqual(() => subject.historiesSent().length, 1);
    assertMatches(subject.historiesSent()[0], { sessionId: id, sent: 2 });
    await backend.whenSaved();
    subject.forgetRequests();

    const { events } = await attachAll(backend, id);

    assert.equal(historyReads(subject), 0);
    assertMatches(events[0], { type: 'snapshot', messages: await stored(client, id) });
    assert.ok(JSON.stringify(events[0]).includes('And again'));
  });

  it('when the connection dropped since, then the next attach asks the bridge what changed, and nothing is sent', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    await subject.restartServer();
    await untilEqual(() => client.state.status, 'open');
    subject.forgetRequests();

    const { events } = await attachAll(backend, id);

    assert.equal(historyReads(subject), 1);
    assert.equal(messagesSent(subject), 0);
    assertMatches(events[0], { type: 'snapshot', messages: await stored(client, id) });
  });

  it('when its pi process was closed since, then the next attach asks the bridge what changed, and nothing is sent', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    await client.request({ type: 'close_session', sessionId: id });
    subject.forgetRequests();

    await backend.open(subject.project, id);
    const { events } = await attachAll(backend, id);

    assert.equal(historyReads(subject), 1);
    assert.equal(messagesSent(subject), 0);
    assertMatches(events[0], { type: 'snapshot', messages: await stored(client, id) });
  });
});

describe('Given the bridge is down when the app starts', () => {
  it('when the app waits for its workspaces, then they arrive once the bridge is back, however long that takes', async () => {
    const subject = await start();
    const secret = await subject.pairedSecret();
    await subject.stopServer();
    const client = new BridgeClient({
      url: subject.url,
      secret,
      openSocket: nodeSocket,
      fetch,
      retryDelaysMs: [50],
    });
    clients.push(client);
    const backend = new ChatBackend({ client, connectTimeoutMs: 50 });

    const answer = backend.waitForWorkspaces();
    await untilEqual(() => client.state.status, 'waiting');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await subject.restartServer();

    assert.deepEqual((await answer).workspaces, [subject.project]);
  });

  it('when the phone is no longer paired, then waiting for workspaces fails instead of waiting forever', async () => {
    const subject = await start();
    const client = await connect(subject);
    for (const paired of await subject.pairing.listClients()) {
      await subject.pairing.revoke(paired.id);
    }
    const backend = new ChatBackend({ client, connectTimeoutMs: 50 });
    await untilEqual(() => client.state.status, 'unpaired');

    await assert.rejects(backend.waitForWorkspaces(), /unpaired/);
  });
});
