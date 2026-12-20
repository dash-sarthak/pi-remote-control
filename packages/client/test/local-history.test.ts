import { afterEach, describe, expect, it } from 'vitest';
import {
  BridgeClient,
  ChatBackend,
  ChatStore,
  MemoryStore,
  wireMessage,
  type LocalStore,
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

async function start(script: readonly string[] = ['Hello.']): Promise<TestBridge> {
  bridge = await startTestBridge(script);
  return bridge;
}

/** The app as it starts on a phone: a client that connects in the background, over `storage`. */
async function launch(
  subject: TestBridge,
  storage: LocalStore,
): Promise<{ client: BridgeClient; backend: ChatBackend }> {
  const client = new BridgeClient({
    url: subject.url,
    secret: await subject.pairedSecret(),
    openSocket: nodeSocket,
    fetch,
    retryDelaysMs: [50],
  });
  clients.push(client);
  return { client, backend: new ChatBackend({ client, store: storage }) };
}

/** The app launched and connected. */
async function launchOnline(
  subject: TestBridge,
  storage: LocalStore,
): Promise<{ client: BridgeClient; backend: ChatBackend }> {
  const app = await launch(subject, storage);
  await expect.poll(() => app.client.state.status).toBe('open');
  return app;
}

/** Attaches until the stream ends, collecting every event. */
async function attachAll(backend: ChatBackend, id: string): Promise<WireEvent[]> {
  const events: WireEvent[] = [];
  await backend.attach(id, (event) => events.push(event), new AbortController().signal);
  return events;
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

/**
 * A chat the app opened and ran one turn in, and its storage once the
 * phone has saved the whole turn; the app is then closed.
 */
async function chatReadOnce(subject: TestBridge): Promise<{
  storage: MemoryStore;
  id: string;
  messages: WireMessage[];
}> {
  const storage = new MemoryStore();
  const app = await launchOnline(subject, storage);
  const { id } = await app.backend.create(subject.project, null);
  await attachAll(app.backend, id);
  await app.backend.prompt(id, 'Say hello', []);
  await attachAll(app.backend, id);
  const messages = await stored(app.client, id);
  await expect
    .poll(async () => (await new ChatStore(storage).chat(id))?.mark?.wireCount)
    .toBe(messages.length);
  app.client.close();
  return { storage, id, messages };
}

/** Runs one turn in the chat from another phone, and waits for it to settle. */
async function turnElsewhere(subject: TestBridge, id: string, text: string): Promise<void> {
  const other = new BridgeClient({
    url: subject.url,
    secret: await subject.pairedSecret('other phone'),
    openSocket: nodeSocket,
    fetch,
    retryDelaysMs: [50],
  });
  clients.push(other);
  await expect.poll(() => other.state.status).toBe('open');
  let settled = false;
  other.onEvent((session, event) => {
    if (session === id && event.type === 'agent_settled') settled = true;
  });
  await other.request({ type: 'resume_session', sessionId: id });
  await other.request({
    type: 'pi_command',
    sessionId: id,
    command: { type: 'prompt', message: text },
  });
  await expect.poll(() => settled).toBe(true);
}

describe('Given a chat the phone has read before', () => {
  it('when the app starts again with the laptop unreachable, then the chat opens at once from the phone, and settles once the laptop is back', async () => {
    const subject = await start();
    const { storage, id, messages } = await chatReadOnce(subject);
    await subject.stopServer();

    const app = await launch(subject, storage);
    expect(await app.backend.open(subject.project, id)).toBe(id);
    const events: WireEvent[] = [];
    const attached = app.backend.attach(
      id,
      (event) => events.push(event),
      new AbortController().signal,
    );
    await expect.poll(() => events.length).toBe(1);
    expect(events[0]).toEqual(
      expect.objectContaining({ type: 'snapshot', running: false, messages }),
    );
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);

    await subject.restartServer();
    expect(await attached).toBe(true);
    expect(events.slice(1)).toEqual([{ type: 'settled' }]);
  });

  it('when nothing changed since, then reopening it sends no message over the network', async () => {
    const subject = await start();
    const { storage, id } = await chatReadOnce(subject);
    subject.forgetRequests();

    const app = await launchOnline(subject, storage);
    const events = await attachAll(app.backend, id);

    expect(subject.historiesSent()).toEqual([expect.objectContaining({ sessionId: id, sent: 0 })]);
    expect(events.map((event) => event.type)).toEqual(['snapshot', 'settled']);
  });

  it('when another phone ran a turn meanwhile, then only that turn is sent, and the chat shows it', async () => {
    const subject = await start();
    const { storage, id, messages } = await chatReadOnce(subject);
    await turnElsewhere(subject, id, 'And again');
    subject.forgetRequests();

    const app = await launchOnline(subject, storage);
    const events = await attachAll(app.backend, id);

    const [sent] = subject.historiesSent();
    expect(sent).toEqual(expect.objectContaining({ sessionId: id, sent: 2 }));
    expect(sent?.from).toBe((sent?.count ?? 0) - 2);
    const now = await stored(app.client, id);
    expect(events).toEqual([
      expect.objectContaining({ type: 'snapshot', messages }),
      expect.objectContaining({ type: 'snapshot', messages: now }),
      { type: 'settled' },
    ]);
    expect(JSON.stringify(now)).toContain('And again');
  });

  it("when the phone's mark no longer matches what pi holds, then the whole history is read and the chat is right", async () => {
    const subject = await start();
    const { storage, id, messages } = await chatReadOnce(subject);
    const chats = new ChatStore(storage);
    const saved = await chats.chat(id);
    if (saved?.mark == null) throw new Error('the chat was not saved with a mark');
    await chats.saveChat({ ...saved, mark: { ...saved.mark, fingerprint: 'rewritten' } });
    subject.forgetRequests();

    const app = await launchOnline(subject, storage);
    const events = await attachAll(app.backend, id);

    expect(subject.historiesSent()).toEqual([expect.objectContaining({ sessionId: id, from: 0 })]);
    expect(events[0]).toEqual(expect.objectContaining({ type: 'snapshot', messages }));
    expect(events.at(-1)).toEqual({ type: 'settled' });
  });

  it('when its pi process stopped meanwhile, then a prompt right after opening it still runs', async () => {
    const subject = await start();
    const { storage, id } = await chatReadOnce(subject);
    const app = await launchOnline(subject, storage);
    await app.client.request({ type: 'close_session', sessionId: id });

    await app.backend.open(subject.project, id);
    expect(await app.backend.prompt(id, 'Still there?', [])).toEqual({ queued: false });
    const events = await attachAll(app.backend, id);
    expect(events.at(-1)).toEqual({ type: 'settled' });
    expect(JSON.stringify(await stored(app.client, id))).toContain('Still there?');
  });
});

describe('Given the lists the app showed before', () => {
  it('when the app starts again with the laptop unreachable, then the chat list and workspaces come from the phone at once', async () => {
    const subject = await start();
    const storage = new MemoryStore();
    const online = await launchOnline(subject, storage);
    await online.backend.create(subject.project, null);
    const recents = await online.backend.recent(30);
    const workspaces = await online.backend.waitForWorkspaces();
    online.client.close();
    await subject.stopServer();

    const app = await launch(subject, storage);
    expect(await app.backend.waitForWorkspaces()).toEqual(workspaces);
    expect(await app.backend.recent(30)).toEqual(recents);
  });
});

describe('Given text inside chats the phone has read', () => {
  it('when the user searches for words from a reply, then the chat is found with a snippet, online and offline', async () => {
    const subject = await start(['The build is red because a test times out.']);
    const { storage, id } = await chatReadOnce(subject);
    const online = await launchOnline(subject, storage);
    const expected = [
      expect.objectContaining({
        id,
        title: 'Say hello',
        snippet: 'The build is red because a test times out.',
      }),
    ];
    expect(await online.backend.search('times out')).toEqual(expected);
    online.client.close();
    await subject.stopServer();

    const offline = await launch(subject, storage);
    expect(await offline.backend.search('times out')).toEqual(expected);
  });
});
