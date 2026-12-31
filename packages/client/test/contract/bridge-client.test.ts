import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, describe, it } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { CLOSE_CODE_UNPAIRED, PROTOCOL_VERSION } from '@pirc/protocol';
import {
  BridgeClient,
  BridgeRequestError,
  ConnectionLostError,
  NotConnectedError,
  RequestTimeoutError,
  type ConnectionState,
} from '../../src/index.js';
import { nodeSocket, startTestBridge, type TestBridge } from '../support/test-bridge.js';
import { assertMatches } from '../support/match.js';
import { untilTrue } from '../support/wait.js';

let bridge: TestBridge;
let client: BridgeClient | undefined;
let fake: WebSocketServer | undefined;

// One bridge for the file (issue #68); each case resets it on the way out.
before(async () => {
  bridge = await startTestBridge();
});

after(async () => {
  await bridge.dispose();
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await closeFake();
  await bridge.reset();
});

async function closeFake(): Promise<void> {
  await new Promise<void>((resolve) => {
    if (fake === undefined) resolve();
    else
      fake.close(() => {
        resolve();
      });
  });
  fake = undefined;
}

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

/** What `promise` rejected with, or undefined when it resolved. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

describe('Given a paired client and a running bridge', () => {
  it('when it connects, then it goes from connecting to open and requests get typed results', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret());
    const states = recordStates(subject);
    await waitForState(subject, 'open');
    assert.deepEqual(states, ['connecting', 'open']);
    assert.deepEqual(await subject.request({ type: 'list_projects' }), {
      projects: [{ cwd: bridge.project, name: 'project' }],
    });
  });

  it('when the bridge refuses a request, then it rejects with a BridgeRequestError carrying the code', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    const refused = subject.request({ type: 'list_sessions', cwd: '/not/allowed' });
    const error = await rejectionOf(refused);
    assert.ok(error instanceof BridgeRequestError);
    assert.equal(error.code, 'project_not_allowed');
  });

  it('when a request is made before the socket is open, then it fails at once with NotConnectedError', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await assert.rejects(subject.request({ type: 'list_projects' }), NotConnectedError);
  });

  it('when the connection is healthy, then the client keeps sending heartbeats and stays open', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret(), { heartbeatIntervalMs: 25 });
    const states = recordStates(subject);
    await waitForState(subject, 'open');
    await untilTrue(
      () => bridge.requests().filter((type) => type === 'heartbeat').length >= 3,
      'three heartbeat requests',
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(states, ['connecting', 'open']);
  });

  it('when the bridge restarts, then the client waits, reconnects, and works again', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    const states = recordStates(subject);

    await bridge.stopServer();
    await waitForState(subject, 'waiting');
    await bridge.restartServer();
    await waitForState(subject, 'open');

    assert.equal(states[0], 'open');
    assert.ok(states.includes('waiting'));
    assert.equal(states.at(-1), 'open');
    assertMatches(await subject.request({ type: 'list_projects' }), {
      projects: [{ name: 'project' }],
    });
  });

  it('when its pairing is revoked while connected, then it becomes unpaired and stops retrying', async () => {
    const secret = await bridge.pairedSecret('phone');
    const subject = connect(bridge.url, secret);
    await waitForState(subject, 'open');
    const [paired] = await bridge.pairing.listClients();
    await bridge.pairing.revoke(paired?.id ?? '');

    assert.deepEqual(await waitForState(subject, 'unpaired'), {
      status: 'unpaired',
      reason: `closed with ${CLOSE_CODE_UNPAIRED}`,
    });
    const states = recordStates(subject);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(states, ['unpaired']);
  });

  it('when close() is called, then it ends in closed and does not reconnect', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    subject.close();
    assert.deepEqual(subject.state, { status: 'closed' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(subject.state, { status: 'closed' });
  });
});

describe('Given a client whose secret the bridge does not know', () => {
  it('when it connects, then it becomes unpaired after the auth check and never retries', async () => {
    const subject = connect(bridge.url, 'f'.repeat(64));
    const states = recordStates(subject);
    assert.deepEqual(await waitForState(subject, 'unpaired'), {
      status: 'unpaired',
      reason: 'the bridge does not recognise this secret',
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(states, ['connecting', 'unpaired']);
  });
});

describe('Given no bridge listening', () => {
  it('when the client connects, then it keeps waiting and retrying with the configured delays', async () => {
    const subject = connect('ws://127.0.0.1:1', 'a'.repeat(64), { retryDelaysMs: [30, 60] });
    const waits: number[] = [];
    subject.onStateChange((state) => {
      if (state.status === 'waiting') waits.push(state.retryInMs);
    });
    await untilTrue(() => waits.length >= 3, 'three retries', 5_000);
    assert.deepEqual(waits.slice(0, 3), [30, 60, 60]);
  });
});

describe('Given an app that comes back to the screen', () => {
  /** A fake bridge that treats its first handshake as `first` does and accepts every later one. */
  async function startBridgeWithFirstHandshake(
    first: (answer: (accepted: boolean, code?: number) => void) => void,
  ): Promise<string> {
    let handshakes = 0;
    fake = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      verifyClient: (_info, answer) => {
        handshakes += 1;
        if (handshakes === 1) first(answer);
        else answer(true);
      },
    });
    await new Promise<void>((resolve) => fake?.once('listening', resolve));
    fake.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION }));
    });
    return `ws://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  }

  it('when the client is waiting to retry, then it retries at once', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret(), { retryDelaysMs: [60_000] });
    await waitForState(subject, 'open');
    await bridge.stopServer();
    await waitForState(subject, 'waiting');
    await bridge.restartServer();
    subject.reconnectNow();
    await waitForState(subject, 'open', 5_000);
  });

  it('when that retry fails, then the delays start over', async () => {
    const subject = connect('ws://127.0.0.1:1', 'a'.repeat(64), { retryDelaysMs: [30, 60_000] });
    const waits: number[] = [];
    subject.onStateChange((state) => {
      if (state.status === 'waiting') waits.push(state.retryInMs);
    });
    await untilTrue(() => waits.length === 2, 'the long delay', 5_000);
    subject.reconnectNow();
    await untilTrue(() => waits.length === 4, 'the delays again', 5_000);
    assert.deepEqual(waits, [30, 60_000, 30, 60_000]);
  });

  it('when a connection attempt hangs, then it is abandoned for a fresh one, and its late end changes nothing', async () => {
    let endHanging: (() => void) | undefined;
    const url = await startBridgeWithFirstHandshake((answer) => {
      endHanging = () => {
        answer(false, 503);
      };
    });
    const subject = connect(url, 'a'.repeat(64));
    await untilTrue(() => endHanging !== undefined, 'the attempt hangs');
    subject.reconnectNow();
    await waitForState(subject, 'open', 5_000);
    const states = recordStates(subject);
    endHanging?.();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(states, ['open']);
  });

  it('when the check of a refused attempt answers after a fresh one opened, then the connection stays open', async () => {
    let answerCheck: ((response: Response) => void) | undefined;
    const url = await startBridgeWithFirstHandshake((answer) => {
      answer(false, 401);
    });
    const subject = connect(url, 'a'.repeat(64), {
      fetch: () =>
        new Promise((resolve) => {
          answerCheck = resolve;
        }),
    });
    await untilTrue(() => answerCheck !== undefined, 'the check is in flight');
    subject.reconnectNow();
    await waitForState(subject, 'open', 5_000);
    const states = recordStates(subject);
    answerCheck?.(new Response(null, { status: 401 }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(states, ['open']);
  });

  it('when the connection is open or closed for good, then nothing happens', async () => {
    const subject = connect(bridge.url, await bridge.pairedSecret());
    await waitForState(subject, 'open');
    const states = recordStates(subject);
    subject.reconnectNow();
    subject.close();
    subject.reconnectNow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(states, ['open', 'closed']);
  });
});

describe('Given a bridge that misbehaves', () => {
  it('when it speaks another protocol version, then the client is incompatible and stops', async () => {
    const url = await startFakeBridge(1);
    const subject = connect(url, 'a'.repeat(64));
    assert.deepEqual(await waitForState(subject, 'incompatible'), {
      status: 'incompatible',
      bridgeVersion: 1,
    });
  });

  it('when it never answers, then the request times out', async () => {
    const url = await startFakeBridge(PROTOCOL_VERSION);
    const subject = connect(url, 'a'.repeat(64), { requestTimeoutMs: 100 });
    await waitForState(subject, 'open');
    await assert.rejects(subject.request({ type: 'list_projects' }), RequestTimeoutError);
  });

  it('when the connection drops with a request in flight, then that request fails with ConnectionLostError', async () => {
    const url = await startFakeBridge(PROTOCOL_VERSION);
    const subject = connect(url, 'a'.repeat(64));
    await waitForState(subject, 'open');
    const pending = subject.request({ type: 'list_projects' });
    for (const socket of fake?.clients ?? []) socket.terminate();
    await assert.rejects(pending, ConnectionLostError);
  });

  it('when the bridge stops answering heartbeats, then the client declares the socket stalled and reconnects', async () => {
    const sockets: WebSocket[] = [];
    fake = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => fake?.once('listening', resolve));
    fake.on('connection', (socket) => {
      // The first connection is a stalled path: its hello got out, nothing after.
      const stalled = sockets.push(socket) === 1;
      socket.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION }));
      if (stalled) return;
      socket.on('message', (data) => {
        const { id, type } = JSON.parse(Buffer.from(data as Buffer).toString('utf8')) as {
          id: string;
          type: string;
        };
        const result = type === 'list_projects' ? { projects: [] } : {};
        socket.send(JSON.stringify({ type: 'response', id, ok: true, result }));
      });
    });
    const subject = connect(
      `ws://127.0.0.1:${(fake.address() as AddressInfo).port}`,
      'a'.repeat(64),
      {
        heartbeatIntervalMs: 40,
        retryDelaysMs: [20, 40],
      },
    );
    await waitForState(subject, 'open');
    const states = recordStates(subject);
    await waitForState(subject, 'waiting');
    await waitForState(subject, 'open');
    assert.deepEqual(states, ['open', 'waiting', 'connecting', 'open']);
    assert.ok(sockets.length >= 2, 'the client opened a fresh connection');
    assert.deepEqual(await subject.request({ type: 'list_projects' }), { projects: [] });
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
    await assert.rejects(subject.request({ type: 'list_projects' }), /malformed result/);
  });
});
