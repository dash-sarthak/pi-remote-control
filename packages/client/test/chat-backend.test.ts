import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScriptedTurn } from '@pirc/bridge/test-support';
import {
  BridgeClient,
  ChatBackend,
  wireMessage,
  type WireEvent,
  type WireMessage,
} from '../src/index.js';
import { nodeSocket, startTestBridge, type TestBridge } from './support/test-bridge.js';

let bridge: TestBridge | undefined;
let clients: BridgeClient[] = [];

afterEach(async () => {
  for (const client of clients) client.close();
  clients = [];
  await bridge?.dispose();
  bridge = undefined;
});

async function start(
  script: readonly string[] | { readonly turns: readonly ScriptedTurn[] } = ['Hello ', 'there.'],
): Promise<TestBridge> {
  bridge = await startTestBridge(script);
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
  await expect.poll(() => client.state.status).toBe('open');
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

describe('Given the bridge allowlists one project', () => {
  it('when the app asks for workspaces, then the projects are the workspaces and the first is the default', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    expect(await backend.workspaces()).toEqual({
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
    expect(all.map((recent) => recent.id).sort()).toEqual([...ids].sort());
    expect(all.every((recent) => recent.cwd === subject.project)).toBe(true);
    const modified = all.map((recent) => recent.modified);
    expect(modified).toEqual([...modified].sort((a, b) => b - a));
    expect(await backend.recent(2)).toEqual(all.slice(0, 2));
  });

  it('when the app searches, then sessions whose title contains the query match, case ignored', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'Why is the build red?', []);
    await attachAll(backend, id);
    await backend.create(subject.project, null);

    const hits = await backend.search('BUILD');
    expect(hits).toEqual([
      expect.objectContaining({
        id,
        title: 'Why is the build red?',
        cwd: subject.project,
        snippet: '',
      }),
    ]);
    expect(await backend.search('nothing like this')).toEqual([]);
  });
});

describe('Given a new chat', () => {
  it('when created with no choice, then it answers its id and the model and effort it runs on', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const created = await backend.create(subject.project, null);
    expect(created).toEqual({
      id: expect.any(String) as string,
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
    expect(created.model?.id).toBe('scripted-model');
  });

  it('when put on a choice pi has, then it answers the model and the effort pi applied', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    expect(
      await backend.setChoice(id, {
        provider: 'scripted',
        model: 'scripted-model',
        thinking: 'high',
      }),
    ).toEqual({
      model: expect.objectContaining({ provider: 'scripted', id: 'scripted-model' }) as unknown,
      thinking: 'off',
    });
  });

  it('when attached while idle, then a snapshot of the empty chat and settled arrive, and the stream ends settled', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);

    const { settled, events } = await attachAll(backend, id);
    expect(settled).toBe(true);
    expect(events).toEqual([
      {
        type: 'snapshot',
        running: false,
        messages: [],
        model: expect.objectContaining({ id: 'scripted-model' }) as unknown,
        title: null,
        thinking: 'off',
      },
      { type: 'settled' },
    ]);
  });
});

describe('Given a prompt sent from the app', () => {
  it('when attached after sending, then the stream replays the whole run from the start and ends settled', async () => {
    const subject = await start(['Hello ', 'from ', 'pi.']);
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);

    expect(await backend.prompt(id, 'Say hello', [])).toEqual({ queued: false });
    const { settled, events } = await attachAll(backend, id);

    expect(settled).toBe(true);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', running: true, messages: [] }),
    );
    expect(types(events.slice(1))).toEqual([
      'user_message',
      'message_start',
      'block_start',
      'block_delta',
      'block_delta',
      'block_delta',
      'message_end',
      'settled',
    ]);
    expect(events[1]).toEqual({ type: 'user_message', text: 'Say hello' });
    expect(streamedText(events)).toBe('Hello from pi.');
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
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', running: false, messages: pi }),
    );
    expect(pi).toEqual([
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
    await expect.poll(() => subject.model.holding()).toBe(1);

    expect(await backend.prompt(id, 'two', [])).toEqual({ queued: true });
    await expect.poll(() => events.some((event) => event.type === 'queue')).toBe(true);
    expect(events.find((event) => event.type === 'queue')).toEqual({
      type: 'queue',
      messages: ['two'],
    });

    subject.model.release();
    expect(await attached).toBe(true);
    expect(events.filter((event) => event.type === 'user_message')).toEqual([
      { type: 'user_message', text: 'one' },
      { type: 'user_message', text: 'two' },
    ]);
    expect(streamedText(events)).toBe('First reply.Second.');
  });

  it('when stopped mid-reply, then the messages still queued are handed back and the stream settles', async () => {
    const subject = await start({ turns: [{ text: ['Long ', 'reply.'], holdAfter: 1 }] });
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'start', []);
    const attached = attachAll(backend, id);
    await expect.poll(() => subject.model.holding()).toBe(1);
    await backend.prompt(id, 'later', []);

    expect(await backend.abort(id)).toEqual(['later']);
    const { settled, events } = await attached;
    expect(settled).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'settled' });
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
    await expect.poll(() => otherSaw.includes('text_delta')).toBe(true);

    const events: WireEvent[] = [];
    const attached = backend.attach(
      id,
      (event) => events.push(event),
      new AbortController().signal,
    );
    await expect.poll(() => events.length).toBeGreaterThan(0);
    expect(events[0]).toEqual(
      expect.objectContaining({
        type: 'snapshot',
        running: true,
        messages: [{ role: 'user', text: 'Say hello' }],
      }),
    );

    subject.model.release();
    expect(await attached).toBe(true);
    const rest = events.slice(1);
    expect(rest[0]).toEqual({ type: 'message_start' });
    expect(rest[1]).toEqual({ type: 'block_start', index: 0, kind: 'text' });
    expect(streamedText(rest)).toBe('Hello from pi.');
    expect(types(rest).at(-2)).toBe('message_end');
    expect(types(rest).at(-1)).toBe('settled');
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
    await expect.poll(() => subject.model.holding()).toBe(1);

    await subject.restartServer();
    expect((await first).settled).toBe(false);

    await expect.poll(() => client.state.status).toBe('open');
    subject.forgetRequests();
    const events: WireEvent[] = [];
    const second = backend.attach(id, (event) => events.push(event), new AbortController().signal);
    // The phone's own snapshot comes at once; release the reply once the bridge has answered too.
    await expect.poll(() => subject.historiesSent().length).toBe(1);
    subject.model.release();
    expect(await second).toBe(true);
    expect(events[0]).toEqual(expect.objectContaining({ type: 'snapshot', running: true }));
    const rest = events.slice(1);
    // What streamed before the drop never reaches this phone again; pi's end carries the whole reply.
    expect(rest.slice(0, 3)).toEqual([
      { type: 'message_start' },
      { type: 'block_start', index: 0, kind: 'text' },
      { type: 'block_delta', index: 0, delta: 'again.' },
    ]);
    expect(rest.find((event) => event.type === 'message_end')).toEqual({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello again.' }],
        stopReason: 'stop',
      },
    });
  });

  it('when its signal aborts, then the attach rejects at once', async () => {
    const subject = await start({ turns: [{ text: ['Held ', 'reply.'], holdAfter: 1 }] });
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await backend.prompt(id, 'hi', []);
    const controller = new AbortController();
    const attached = backend.attach(id, () => undefined, controller.signal);
    await expect.poll(() => subject.model.holding()).toBe(1);

    controller.abort();
    await expect(attached).rejects.toThrow('aborted');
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

    expect(await backend.open(subject.project, id)).toBe(id);
    const usage = await backend.usage(id);
    expect(usage.messages).toEqual({ user: 1, assistant: 1 });
    expect(usage.toolCalls).toBe(0);
  });

  it('when opened with no id, then a new chat is created in the folder', async () => {
    const subject = await start();
    const backend = await backendOn(subject);
    const id = await backend.open(subject.project, null);
    expect((await backend.recent(10)).map((recent) => recent.id)).toContain(id);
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
    expect(client.state.status).not.toBe('open');
    expect((await backend.workspaces()).workspaces).toEqual([subject.project]);
  });
});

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

describe('Given a chat the phone has already read', () => {
  it('when the user sends a prompt, then the run replays from its start, and the only history the bridge sends is that turn, read back once it settled', async () => {
    const subject = await start(['Hello.']);
    const backend = await backendOn(subject);
    const { id } = await backend.create(subject.project, null);
    await attachAll(backend, id);
    subject.forgetRequests();

    expect(await backend.prompt(id, 'Say hello', [])).toEqual({ queued: false });
    const { settled, events } = await attachAll(backend, id);
    await backend.whenSaved();

    // The chat was read when it was empty, so all pi holds now is the turn.
    const [readBack] = subject.historiesSent();
    expect(subject.historiesSent()).toHaveLength(1);
    expect(readBack).toEqual(expect.objectContaining({ sessionId: id, from: 0 }));
    expect(readBack?.sent).toBe(readBack?.count);
    expect(historyReads(subject)).toBe(1);
    expect(settled).toBe(true);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', running: true, messages: [] }),
    );
    expect(events[1]).toEqual({ type: 'user_message', text: 'Say hello' });
    expect(streamedText(events)).toBe('Hello.');
  });

  it('when the app attaches again after a run with tool calls, then the snapshot is exactly what pi stored, without asking the bridge', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    subject.forgetRequests();

    const { events } = await attachAll(backend, id);

    expect(historyReads(subject)).toBe(0);
    const pi = await stored(client, id);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', running: false, messages: pi }),
    );
    expect(pi.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'assistant',
    ]);
    expect(JSON.stringify(pi)).toContain('remember the milk');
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
    await expect.poll(() => settledElsewhere).toBe(true);
    await expect
      .poll(() => subject.historiesSent())
      .toEqual([expect.objectContaining({ sessionId: id, sent: 2 })]);
    await backend.whenSaved();
    subject.forgetRequests();

    const { events } = await attachAll(backend, id);

    expect(historyReads(subject)).toBe(0);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', messages: await stored(client, id) }),
    );
    expect(JSON.stringify(events[0])).toContain('And again');
  });

  it('when the connection dropped since, then the next attach asks the bridge what changed, and nothing is sent', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    await subject.restartServer();
    await expect.poll(() => client.state.status).toBe('open');
    subject.forgetRequests();

    const { events } = await attachAll(backend, id);

    expect(historyReads(subject)).toBe(1);
    expect(messagesSent(subject)).toBe(0);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', messages: await stored(client, id) }),
    );
  });

  it('when its pi process was closed since, then the next attach asks the bridge what changed, and nothing is sent', async () => {
    const { subject, client, backend, id } = await chatWithToolRun();
    await client.request({ type: 'close_session', sessionId: id });
    subject.forgetRequests();

    await backend.open(subject.project, id);
    const { events } = await attachAll(backend, id);

    expect(historyReads(subject)).toBe(1);
    expect(messagesSent(subject)).toBe(0);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', messages: await stored(client, id) }),
    );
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
    await expect.poll(() => client.state.status).toBe('waiting');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await subject.restartServer();

    expect((await answer).workspaces).toEqual([subject.project]);
  });

  it('when the phone is no longer paired, then waiting for workspaces fails instead of waiting forever', async () => {
    const subject = await start();
    const client = await connect(subject);
    for (const paired of await subject.pairing.listClients()) {
      await subject.pairing.revoke(paired.id);
    }
    const backend = new ChatBackend({ client, connectTimeoutMs: 50 });
    await expect.poll(() => client.state.status).toBe('unpaired');

    await expect(backend.waitForWorkspaces()).rejects.toThrow('unpaired');
  });
});
