import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { connect as connectTcp, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, afterEach, before, describe, it } from 'node:test';
import { PairingStore } from '../../src/pairing/pairing-store.js';
import { BridgeServer } from '../../src/server/bridge-server.js';
import { SessionRegistry } from '../../src/sessions/session-registry.js';
import { connectBridge, type BridgeTestClient } from '../support/bridge-test-client.js';
import { testLogger } from '../support/log.js';
import { assertMatches } from '../support/match.js';
import { pairTestClient } from '../support/pairing.js';

const PING_INTERVAL_MS = 50;

/** What the bridge logs when it drops a phone that stopped answering pings. */
const DROPPED = 'disconnected an unresponsive phone';

/** A log line as the test logger wrote it. */
type LogLine = Record<string, unknown>;

let root: string;
let pairing: PairingStore;
let server: BridgeServer;
let clients: BridgeTestClient[];
let silentSockets: Socket[];
let logLines: LogLine[];
const logWaiters = new Set<(line: LogLine) => void>();

// One server for the file (issue #69); each case clears the log and closes its phones on the way out.
before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-liveness-')));
  const project = join(root, 'project');
  await mkdir(project);
  clients = [];
  silentSockets = [];
  logLines = [];
  logWaiters.clear();
  const logger = testLogger((line) => {
    logLines.push(line);
    for (const waiter of logWaiters) waiter(line);
  });
  pairing = new PairingStore({ stateDir: join(root, 'state') });
  const registry = new SessionRegistry({
    projects: [project],
    pi: { command: join(root, 'pi-is-not-needed-here'), args: [] },
    env: process.env,
    logger,
  });
  server = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    logger,
    pingIntervalMs: PING_INTERVAL_MS,
  });
});

after(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

afterEach(async () => {
  for (const client of clients) await client.close();
  for (const socket of silentSockets) socket.destroy();
  clients = [];
  silentSockets = [];
  logLines = [];
  logWaiters.clear();
});

async function connect(secret: string): Promise<BridgeTestClient> {
  const client = await connectBridge(server.url, secret);
  clients.push(client);
  return client;
}

/**
 * A phone that went silent: a real TCP connection whose WebSocket upgrade the
 * bridge accepted, and that then stopped reading. The bridge's frames still
 * reach the socket and are acknowledged by the kernel, but nothing answers
 * them: what a stalled mobile path looks like from the laptop.
 */
async function connectSilentPhone(secret: string): Promise<Socket> {
  const { hostname, port } = new URL(server.url);
  const socket = connectTcp({ host: hostname, port: Number(port) });
  silentSockets.push(socket);
  socket.on('error', () => {
    // A dropped connection may surface as ECONNRESET; the test waits for `close`.
  });
  const upgraded = new Promise<void>((resolve, reject) => {
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', function onData(chunk: string): void {
      received += chunk;
      if (!received.includes('\r\n\r\n')) return;
      socket.off('data', onData);
      const status = received.slice(0, received.indexOf('\r\n'));
      if (!status.endsWith(' 101 Switching Protocols')) {
        reject(new Error(`the bridge did not upgrade the silent phone: ${status}`));
        return;
      }
      socket.pause();
      resolve();
    });
  });
  socket.write(
    [
      'GET / HTTP/1.1',
      `Host: ${hostname}:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
      'Sec-WebSocket-Version: 13',
      `Authorization: Bearer ${secret}`,
      '',
      '',
    ].join('\r\n'),
  );
  await upgraded;
  return socket;
}

/** Resolves with the first log line matching `predicate`, written already or within `timeoutMs`. */
function waitForLog(predicate: (line: LogLine) => boolean, timeoutMs = 2_000): Promise<LogLine> {
  const written = logLines.find(predicate);
  if (written !== undefined) return Promise.resolve(written);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      logWaiters.delete(waiter);
      reject(new Error(`no matching log line within ${String(timeoutMs)} ms`));
    }, timeoutMs);
    const waiter = (line: LogLine): void => {
      if (!predicate(line)) return;
      clearTimeout(timer);
      logWaiters.delete(waiter);
      resolve(line);
    };
    logWaiters.add(waiter);
  });
}

/** `promise` must settle within `ms`; otherwise the test fails naming `what` it waited for. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`gave up waiting for ${what}`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

describe('Given a bridge that pings its phones', () => {
  it('when a phone stops answering, then the bridge drops its connection without a close frame and logs why', async () => {
    const socket = await connectSilentPhone(await pairTestClient(pairing, 'silent phone'));
    await waitForLog(
      (line) => line.msg === 'phone connected' && line.clientName === 'silent phone',
    );

    const unresponsive = await waitForLog((line) => line.msg === DROPPED);
    assertMatches(unresponsive, { level: 'warn', clientName: 'silent phone' });

    // The connection is really gone: once the phone reads again, its socket is at its end.
    socket.resume();
    await within(once(socket, 'close'), 2_000, 'the silent phone to see the connection drop');
    await waitForLog(
      (line) =>
        line.msg === 'phone disconnected' &&
        line.clientName === 'silent phone' &&
        line.code === 1006,
    );
  });

  it('when a phone answers the pings, then it stays connected while a silent one is dropped', async () => {
    const answering = await connect(await pairTestClient(pairing, 'answering phone'));
    await connectSilentPhone(await pairTestClient(pairing, 'silent phone'));
    await waitForLog((line) => line.msg === DROPPED && line.clientName === 'silent phone');
    // The answering phone's pongs are sent by the WebSocket itself and cannot be
    // observed from here, so let two more pings pass before asking it anything.
    await delay(PING_INTERVAL_MS * 2);

    assert.equal((await answering.request({ type: 'list_projects' })).ok, true);
    const dropped = logLines.filter((line) => line.msg === DROPPED);
    assert.equal(dropped.length, 1);
    assertMatches(dropped[0], { clientName: 'silent phone' });
  });
});
