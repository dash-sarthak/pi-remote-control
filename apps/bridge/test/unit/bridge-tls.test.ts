import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  AUTH_CHECK_PATH,
  authorizationHeader,
  isPairResponse,
  PAIR_PATH,
  PROTOCOL_VERSION,
} from '@pirc/protocol';
import { WebSocket } from 'ws';
import { type Logger } from '../../src/logging/logger.js';
import { PairingStore } from '../../src/pairing/pairing-store.js';
import { BridgeServer, type BridgeServerOptions } from '../../src/server/bridge-server.js';
import { SessionRegistry } from '../../src/sessions/session-registry.js';
import { connectBridge, type BridgeTestClient } from '../support/bridge-test-client.js';
import { testLogger } from '../support/log.js';
import { assertMatches } from '../support/match.js';
import { pairTestClient } from '../support/pairing.js';
import { presentedFingerprint, testCertificate, tlsFetch } from '../support/tls.js';
import { untilEqual, untilTrue } from '../support/wait.js';

const first = testCertificate('first');
const second = testCertificate('second');
const HOUR_MS = 3_600_000;

let root: string;
let certFile: string;
let keyFile: string;
let pairing: PairingStore;
let registry: SessionRegistry;
let server: BridgeServer | undefined;
let clients: BridgeTestClient[];
let logLines: Record<string, unknown>[];
let logger: Logger;

// Unlike the other unit files (issue #69: one server per file), each case
// here starts its own TLS bridge: the certificate files and the clock a
// bridge starts with are exactly what it tests.
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-tls-')));
  const project = join(root, 'project');
  await mkdir(project);
  certFile = join(root, 'fullchain.pem');
  keyFile = join(root, 'privkey.pem');
  await copyFile(first.certFile, certFile);
  await copyFile(first.keyFile, keyFile);
  clients = [];
  logLines = [];
  logger = testLogger((line) => logLines.push(line));
  pairing = new PairingStore({ stateDir: join(root, 'state') });
  registry = new SessionRegistry({
    projects: [project],
    pi: { command: join(root, 'pi-is-not-needed-here'), args: [] },
    env: process.env,
    logger,
  });
});

afterEach(async () => {
  for (const client of clients) await client.close();
  await server?.close();
  server = undefined;
  await rm(root, { recursive: true, force: true });
});

async function startTlsBridge(overrides: Partial<BridgeServerOptions> = {}): Promise<BridgeServer> {
  server = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    logger,
    tls: { certFile, keyFile },
    tlsCheckMs: 50,
    ...overrides,
  });
  return server;
}

function logsWith(msg: string): Record<string, unknown>[] {
  return logLines.filter((line) => line.msg === msg);
}

describe('Given a bridge serving TLS', () => {
  it('when a paired phone connects to its wss:// URL trusting the certificate, then it gets hello', async () => {
    const bridge = await startTlsBridge();
    assert.equal(bridge.url, `wss://127.0.0.1:${bridge.port}`);

    const client = await connectBridge(bridge.url, await pairTestClient(pairing), {
      ca: first.cert,
    });
    clients.push(client);

    assert.deepEqual(await client.waitFor((message) => message.type === 'hello'), {
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
    });
    assertMatches(logsWith('bridge listening')[0], { port: bridge.port, tls: true });
  });

  it('when a client speaks plain ws:// to it, then no connection opens', async () => {
    const bridge = await startTlsBridge();
    const plain = new WebSocket(`ws://127.0.0.1:${bridge.port}`, {
      headers: { authorization: authorizationHeader(await pairTestClient(pairing)) },
    });
    const outcome = await new Promise<string>((resolve) => {
      plain.on('open', () => {
        resolve('opened');
      });
      plain.on('error', () => {
        resolve('failed');
      });
    });
    plain.terminate();
    assert.equal(outcome, 'failed');
  });

  it('when a phone pairs over https://, then the pairing endpoints answer on the same port', async () => {
    const bridge = await startTlsBridge();
    const httpsBase = bridge.url.replace('wss://', 'https://');
    const fetchTls = tlsFetch(first.cert);
    const { code } = await pairing.issueCode();
    const secret = 'b'.repeat(64);

    const paired = await fetchTls(`${httpsBase}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, secret, name: 'TLS phone' }),
    });
    assert.equal(paired.status, 200);
    assert.equal(isPairResponse(await paired.json()), true);

    const check = await fetchTls(`${httpsBase}${AUTH_CHECK_PATH}`, {
      headers: { authorization: authorizationHeader(secret) },
    });
    assert.equal(check.status, 204);
  });

  it('when the certificate files are replaced, then new connections get the new certificate without a restart and open ones stay open', async () => {
    const bridge = await startTlsBridge();
    const client = await connectBridge(bridge.url, await pairTestClient(pairing), {
      ca: first.cert,
    });
    clients.push(client);
    assert.equal(await presentedFingerprint(bridge.url, first.cert), first.fingerprint);

    await copyFile(second.keyFile, keyFile);
    await copyFile(second.certFile, certFile);

    await untilEqual(
      () => presentedFingerprint(bridge.url, [first.cert, second.cert]),
      second.fingerprint,
      5_000,
    );
    assert.equal(logsWith('tls certificate reloaded').length, 1);
    assertMatches(await client.request({ type: 'list_projects' }), { ok: true });
  });

  it('when a replaced certificate does not match its key yet, then the old one keeps serving until both files agree', async () => {
    const bridge = await startTlsBridge();

    await copyFile(second.certFile, certFile);
    await untilTrue(
      () => logsWith('tls certificate not reloaded').length > 0,
      'the reload to be refused',
      5_000,
    );
    assert.equal(await presentedFingerprint(bridge.url, first.cert), first.fingerprint);

    await copyFile(second.keyFile, keyFile);
    await untilEqual(
      () => presentedFingerprint(bridge.url, [first.cert, second.cert]),
      second.fingerprint,
      5_000,
    );
  });

  it('when it starts, then it logs when the certificate expires', async () => {
    await startTlsBridge();
    assertMatches(logsWith('tls certificate loaded')[0], {
      notAfter: new Date(first.notAfterMs).toISOString(),
    });
    assert.equal(logsWith('tls certificate expires soon').length, 0);
  });

  it('when the certificate expires within 48 hours, then it warns, and again at most every 6 hours', async () => {
    let now = first.notAfterMs - 24 * HOUR_MS;
    await startTlsBridge({ clock: () => now });
    assert.equal(logsWith('tls certificate expires soon').length, 1);
    assertMatches(logsWith('tls certificate expires soon')[0], {
      level: 'warn',
      notAfter: new Date(first.notAfterMs).toISOString(),
    });

    now += HOUR_MS;
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(logsWith('tls certificate expires soon').length, 1);

    now += 6 * HOUR_MS;
    await untilEqual(() => logsWith('tls certificate expires soon').length, 2, 5_000);
  });

  it('when the certificate has expired, then it logs an error', async () => {
    await startTlsBridge({ clock: () => first.notAfterMs + HOUR_MS });
    assertMatches(logsWith('tls certificate has expired')[0], { level: 'error' });
  });

  it('when the certificate file cannot be read at start, then starting fails', async () => {
    await assert.rejects(
      startTlsBridge({ tls: { certFile: join(root, 'missing.pem'), keyFile } }),
      /missing\.pem/,
    );
    server = undefined;
  });
});
