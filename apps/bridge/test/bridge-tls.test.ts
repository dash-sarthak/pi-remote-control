import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTH_CHECK_PATH,
  authorizationHeader,
  isPairResponse,
  PAIR_PATH,
  PROTOCOL_VERSION,
} from '@pirc/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createLogger, type Logger } from '../src/logging/logger.js';
import { PairingStore } from '../src/pairing/pairing-store.js';
import { BridgeServer, type BridgeServerOptions } from '../src/server/bridge-server.js';
import { SessionRegistry } from '../src/sessions/session-registry.js';
import { connectBridge, type BridgeTestClient } from './support/bridge-test-client.js';
import { pairTestClient } from './support/pairing.js';
import { presentedFingerprint, testCertificate, tlsFetch } from './support/tls.js';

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
  logger = createLogger({
    component: 'test',
    level: 'debug',
    write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>),
  });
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
    expect(bridge.url).toBe(`wss://127.0.0.1:${bridge.port}`);

    const client = await connectBridge(bridge.url, await pairTestClient(pairing), {
      ca: first.cert,
    });
    clients.push(client);

    await expect(client.waitFor((message) => message.type === 'hello')).resolves.toEqual({
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(logsWith('bridge listening')[0]).toMatchObject({ port: bridge.port, tls: true });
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
    expect(outcome).toBe('failed');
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
    expect(paired.status).toBe(200);
    expect(isPairResponse(await paired.json())).toBe(true);

    const check = await fetchTls(`${httpsBase}${AUTH_CHECK_PATH}`, {
      headers: { authorization: authorizationHeader(secret) },
    });
    expect(check.status).toBe(204);
  });

  it('when the certificate files are replaced, then new connections get the new certificate without a restart and open ones stay open', async () => {
    const bridge = await startTlsBridge();
    const client = await connectBridge(bridge.url, await pairTestClient(pairing), {
      ca: first.cert,
    });
    clients.push(client);
    await expect(presentedFingerprint(bridge.url, first.cert)).resolves.toBe(first.fingerprint);

    await copyFile(second.keyFile, keyFile);
    await copyFile(second.certFile, certFile);

    await expect
      .poll(() => presentedFingerprint(bridge.url, [first.cert, second.cert]), { timeout: 5_000 })
      .toBe(second.fingerprint);
    expect(logsWith('tls certificate reloaded')).toHaveLength(1);
    await expect(client.request({ type: 'list_projects' })).resolves.toMatchObject({ ok: true });
  });

  it('when a replaced certificate does not match its key yet, then the old one keeps serving until both files agree', async () => {
    const bridge = await startTlsBridge();

    await copyFile(second.certFile, certFile);
    await expect
      .poll(() => logsWith('tls certificate not reloaded').length, { timeout: 5_000 })
      .toBeGreaterThan(0);
    await expect(presentedFingerprint(bridge.url, first.cert)).resolves.toBe(first.fingerprint);

    await copyFile(second.keyFile, keyFile);
    await expect
      .poll(() => presentedFingerprint(bridge.url, [first.cert, second.cert]), { timeout: 5_000 })
      .toBe(second.fingerprint);
  });

  it('when it starts, then it logs when the certificate expires', async () => {
    await startTlsBridge();
    expect(logsWith('tls certificate loaded')[0]).toMatchObject({
      notAfter: new Date(first.notAfterMs).toISOString(),
    });
    expect(logsWith('tls certificate expires soon')).toHaveLength(0);
  });

  it('when the certificate expires within 48 hours, then it warns, and again at most every 6 hours', async () => {
    let now = first.notAfterMs - 24 * HOUR_MS;
    await startTlsBridge({ clock: () => now });
    expect(logsWith('tls certificate expires soon')).toHaveLength(1);
    expect(logsWith('tls certificate expires soon')[0]).toMatchObject({
      level: 'warn',
      notAfter: new Date(first.notAfterMs).toISOString(),
    });

    now += HOUR_MS;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(logsWith('tls certificate expires soon')).toHaveLength(1);

    now += 6 * HOUR_MS;
    await expect
      .poll(() => logsWith('tls certificate expires soon').length, { timeout: 5_000 })
      .toBe(2);
  });

  it('when the certificate has expired, then it logs an error', async () => {
    await startTlsBridge({ clock: () => first.notAfterMs + HOUR_MS });
    expect(logsWith('tls certificate has expired')[0]).toMatchObject({ level: 'error' });
  });

  it('when the certificate file cannot be read at start, then starting fails', async () => {
    await expect(
      startTlsBridge({ tls: { certFile: join(root, 'missing.pem'), keyFile } }),
    ).rejects.toThrow(/missing\.pem/);
    server = undefined;
  });
});
