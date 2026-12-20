import type { AddressInfo } from 'node:net';
import { CLOSE_CODE_UNPAIRED, PROTOCOL_VERSION } from '@pirc/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  BridgeClient,
  BridgeRequestError,
  ConnectionLostError,
  NotConnectedError,
  RequestTimeoutError,
  type ConnectionState,
} from '../src/index.js';
import { nodeSocket, startTestBridge, type TestBridge } from './support/test-bridge.js';

let bridge: TestBridge | undefined;
let client: BridgeClient | undefined;
let fake: WebSocketServer | undefined;

afterEach(async () => {
  client?.close();
  await bridge?.dispose();
  await new Promise<void>((resolve) => {
    if (fake === undefined) resolve();
    else
      fake.close(() => {
        resolve();
      });
  });
  client = undefined;
  bridge = undefined;
  fake = undefined;
});

/** Collects every state the client passes through. */
function recordStates(subject: BridgeClient): ConnectionState['status'][] {
  const seen: ConnectionState['status'][] = [subject.state.status];
  subject.onStateChange((state) => seen.push(state.status));
  return seen;
}

function waitForState(
  subject: BridgeClient,
  status: ConnectionState['status'],
  timeoutMs = 10_000,
): Promise<ConnectionState> {
  return new Promise((resolve, reject) => {
    if (subject.state.status === status) {
      resolve(subject.state);
      return;
    }
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`client never reached "${status}"; it is "${subject.state.status}"`));
    }, timeoutMs);
    const stop = subject.onStateChange((state) => {
      if (state.status !== status) return;
      clearTimeout(timer);
      stop();
      resolve(state);
    });
  });
}

function connect(
  url: string,
  secret: string,
  extra: Partial<ConstructorParameters<typeof BridgeClient>[0]> = {},
) {
  client = new BridgeClient({
    url,
    secret,
    openSocket: nodeSocket,
    fetch,
    retryDelaysMs: [50, 100],
    ...extra,
  });
  return client;
}

/** Starts a fake bridge that sends `hello` with `protocolVersion` and then never answers requests. */
async function startFakeBridge(protocolVersion: number): Promise<string> {
  fake = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => fake?.once('listening', resolve));
  fake.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'hello', protocolVersion }));
  });
  return `ws://127.0.0.1:${(fake.address() as AddressInfo).port}`;
}

describe('Given a paired client and a running bridge', () => {
  it('when it connects, then it goes from connecting to open and requests get typed results', async () => {
    bridge = await startTestBridge();
    const subject = connect(bridge.url, await bridge.pairedSecret());
    const states = recordStates(subject);
    await waitForState(subject, 'open');
    expect(states).toEqual(['connecting', 'open']);
    await expect(subject.request({ type: 'list_projects' })).resolves.toEqual({
      projects: [{ cwd: bridge.project, name: 'project' }],
    });
  });

  it('when the bridge refuses a request, then it rejects with a BridgeRequestError carrying the code', async () => {
    bridge = await startTestBridge();
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    const refused = subject.request({ type: 'list_sessions', cwd: '/not/allowed' });
    await expect(refused).rejects.toBeInstanceOf(BridgeRequestError);
    await expect(refused).rejects.toMatchObject({ code: 'project_not_allowed' });
  });

  it('when a request is made before the socket is open, then it fails at once with NotConnectedError', async () => {
    bridge = await startTestBridge();
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await expect(subject.request({ type: 'list_projects' })).rejects.toBeInstanceOf(
      NotConnectedError,
    );
  });

  it('when the bridge restarts, then the client waits, reconnects, and works again', async () => {
    bridge = await startTestBridge();
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    const states = recordStates(subject);

    await bridge.stopServer();
    await waitForState(subject, 'waiting');
    await bridge.restartServer();
    await waitForState(subject, 'open');

    expect(states[0]).toBe('open');
    expect(states).toContain('waiting');
    expect(states.at(-1)).toBe('open');
    await expect(subject.request({ type: 'list_projects' })).resolves.toMatchObject({
      projects: [{ name: 'project' }],
    });
  });

  it('when its pairing is revoked while connected, then it becomes unpaired and stops retrying', async () => {
    bridge = await startTestBridge();
    const secret = await bridge.pairedSecret('phone');
    const subject = connect(bridge.url, secret);
    await waitForState(subject, 'open');
    const [paired] = await bridge.pairing.listClients();
    await bridge.pairing.revoke(paired?.id ?? '');

    await expect(waitForState(subject, 'unpaired')).resolves.toEqual({
      status: 'unpaired',
      reason: `closed with ${CLOSE_CODE_UNPAIRED}`,
    });
    const states = recordStates(subject);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(states).toEqual(['unpaired']);
  });

  it('when close() is called, then it ends in closed and does not reconnect', async () => {
    bridge = await startTestBridge();
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    subject.close();
    expect(subject.state).toEqual({ status: 'closed' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(subject.state).toEqual({ status: 'closed' });
  });
});

describe('Given a client whose secret the bridge does not know', () => {
  it('when it connects, then it becomes unpaired after the auth check and never retries', async () => {
    bridge = await startTestBridge();
    const subject = connect(bridge.url, 'f'.repeat(64));
    const states = recordStates(subject);
    await expect(waitForState(subject, 'unpaired')).resolves.toEqual({
      status: 'unpaired',
      reason: 'the bridge does not recognise this secret',
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(states).toEqual(['connecting', 'unpaired']);
  });
});

describe('Given no bridge listening', () => {
  it('when the client connects, then it keeps waiting and retrying with the configured delays', async () => {
    const subject = connect('ws://127.0.0.1:1', 'a'.repeat(64), { retryDelaysMs: [30, 60] });
    const waits: number[] = [];
    subject.onStateChange((state) => {
      if (state.status === 'waiting') waits.push(state.retryInMs);
    });
    await expect.poll(() => waits.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(3);
    expect(waits.slice(0, 3)).toEqual([30, 60, 60]);
  });
});

describe('Given a bridge that misbehaves', () => {
  it('when it speaks another protocol version, then the client is incompatible and stops', async () => {
    const url = await startFakeBridge(1);
    const subject = connect(url, 'a'.repeat(64));
    await expect(waitForState(subject, 'incompatible')).resolves.toEqual({
      status: 'incompatible',
      bridgeVersion: 1,
    });
  });

  it('when it never answers, then the request times out', async () => {
    const url = await startFakeBridge(PROTOCOL_VERSION);
    const subject = connect(url, 'a'.repeat(64), { requestTimeoutMs: 100 });
    await waitForState(subject, 'open');
    await expect(subject.request({ type: 'list_projects' })).rejects.toBeInstanceOf(
      RequestTimeoutError,
    );
  });

  it('when the connection drops with a request in flight, then that request fails with ConnectionLostError', async () => {
    const url = await startFakeBridge(PROTOCOL_VERSION);
    const subject = connect(url, 'a'.repeat(64));
    await waitForState(subject, 'open');
    const pending = subject.request({ type: 'list_projects' });
    for (const socket of fake?.clients ?? []) socket.terminate();
    await expect(pending).rejects.toBeInstanceOf(ConnectionLostError);
  });

  it('when it answers with a malformed result, then the request fails instead of returning bad data', async () => {
    fake = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => fake?.once('listening', resolve));
    fake.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION }));
      socket.on('message', (data) => {
        const { id } = JSON.parse(Buffer.from(data as Buffer).toString('utf8')) as { id: string };
        socket.send(
          JSON.stringify({ type: 'response', id, ok: true, result: { projects: 'nope' } }),
        );
      });
    });
    const subject = connect(
      `ws://127.0.0.1:${(fake.address() as AddressInfo).port}`,
      'a'.repeat(64),
    );
    await waitForState(subject, 'open');
    await expect(subject.request({ type: 'list_projects' })).rejects.toThrow(/malformed result/);
  });
});
