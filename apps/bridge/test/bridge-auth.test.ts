import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTH_CHECK_PATH,
  authorizationHeader,
  CLOSE_CODE_UNPAIRED,
  isPairResponse,
  isServerMessage,
  PAIR_PATH,
  PROTOCOL_VERSION,
} from '@pirc/protocol';
import { openNodeWebSocket } from '../src/net/node-websocket.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger, type Logger } from '../src/logging/logger.js';
import { MAX_PAIRING_FAILURES, PairingStore } from '../src/pairing/pairing-store.js';
import { BridgeServer } from '../src/server/bridge-server.js';
import { SessionRegistry } from '../src/sessions/session-registry.js';
import { connectBridge, type BridgeTestClient } from './support/bridge-test-client.js';
import { pairTestClient } from './support/pairing.js';

let root: string;
let pairing: PairingStore;
let registry: SessionRegistry;
let server: BridgeServer;
let httpBase: string;
let clients: BridgeTestClient[];
let logLines: Record<string, unknown>[];
let logger: Logger;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-auth-')));
  const project = join(root, 'project');
  await mkdir(project);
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
  server = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    logger,
    revocationCheckMs: 50,
  });
  httpBase = server.url.replace('ws://', 'http://');
});

afterEach(async () => {
  for (const client of clients) await client.close();
  await server.close();
  await rm(root, { recursive: true, force: true });
});

async function connect(secret?: string): Promise<BridgeTestClient> {
  const client = await connectBridge(server.url, secret);
  clients.push(client);
  return client;
}

async function postPair(body: unknown): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${httpBase}${PAIR_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function authCheck(secret?: string): Promise<number> {
  const headers: Record<string, string> =
    secret === undefined ? {} : { authorization: authorizationHeader(secret) };
  return (await fetch(`${httpBase}${AUTH_CHECK_PATH}`, { headers })).status;
}

const newSecret = (): string => randomBytes(32).toString('hex');

describe('Given a bridge that requires pairing', () => {
  it('when a client connects without a secret, then the upgrade is refused and the refusal logged', async () => {
    await expect(connect()).rejects.toThrow(/could not connect/);
    await expect(authCheck()).resolves.toBe(401);
    expect(logLines).toContainEqual(
      expect.objectContaining({ level: 'warn', msg: 'refused an unpaired connection' }),
    );
  });

  it('when a client connects with a secret that was never paired, then it is refused', async () => {
    const secret = newSecret();
    await expect(connect(secret)).rejects.toThrow(/could not connect/);
    await expect(authCheck(secret)).resolves.toBe(401);
  });

  it('when a phone pairs over HTTP with an issued code, then its secret opens a socket', async () => {
    const { code } = await pairing.issueCode();
    const secret = newSecret();
    const paired = await postPair({ code, secret, name: 'Pixel 9' });
    expect(paired.status).toBe(200);
    expect(isPairResponse(paired.body)).toBe(true);
    expect(paired.body).toMatchObject({ ok: true, clientId: expect.any(String) as unknown });

    await expect(authCheck(secret)).resolves.toBe(204);
    const phone = await connect(secret);
    await expect(phone.waitFor(() => true)).resolves.toEqual({
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(logLines).toContainEqual(
      expect.objectContaining({ msg: 'phone paired', name: 'Pixel 9' }),
    );
  });

  it.each([
    ['not JSON', '{nope', 400, 'invalid_request'],
    ['missing the secret', { code: 'c', name: 'n' }, 400, 'invalid_request'],
    [
      'carrying an unknown code',
      { code: 'not-issued', secret: 'b'.repeat(64), name: 'n' },
      403,
      'invalid_code',
    ],
  ])(
    'when the pair request is %s, then it is refused with the matching status and code',
    async (_case, body, status, code) => {
      const answer = await postPair(body);
      expect(answer.status).toBe(status);
      expect(isPairResponse(answer.body)).toBe(true);
      expect(answer.body).toMatchObject({ ok: false, error: { code } });
    },
  );

  it(`when ${MAX_PAIRING_FAILURES} wrong codes arrive, then pairing answers 429 pairing_locked`, async () => {
    for (let attempt = 0; attempt < MAX_PAIRING_FAILURES; attempt++) {
      await postPair({ code: `guess-${attempt}`, secret: newSecret(), name: 'n' });
    }
    const { code } = await pairing.issueCode();
    const locked = await postPair({ code, secret: newSecret(), name: 'n' });
    expect(locked).toEqual({
      status: 429,
      body: {
        ok: false,
        error: { code: 'pairing_locked', message: expect.any(String) as unknown },
      },
    });
  });

  it('when another path or method is used, then the bridge answers 404 or 405', async () => {
    expect((await fetch(`${httpBase}/elsewhere`)).status).toBe(404);
    expect((await fetch(`${httpBase}${PAIR_PATH}`)).status).toBe(405);
  });

  it('when a paired client’s secret rides in the upgrade URL, then the socket opens', async () => {
    const secret = await pairTestClient(pairing);
    const socket = openNodeWebSocket(`${server.url}/?secret=${secret}`);
    const first = await new Promise<unknown>((resolve, reject) => {
      socket.addEventListener('message', (event) => {
        resolve(JSON.parse(String(event.data)));
      });
      socket.addEventListener('error', () => {
        reject(new Error('upgrade was refused'));
      });
      setTimeout(() => {
        reject(new Error('no frame arrived'));
      }, 5_000);
    });
    expect(isServerMessage(first)).toBe(true);
    socket.close();
  });

  it('when an unpaired secret rides in the upgrade URL, then the upgrade is refused', async () => {
    const socket = openNodeWebSocket(`${server.url}/?secret=${newSecret()}`);
    await expect(
      new Promise((resolve, reject) => {
        socket.addEventListener('open', () => {
          resolve('opened');
        });
        socket.addEventListener('error', () => {
          reject(new Error('upgrade was refused'));
        });
      }),
    ).rejects.toThrow(/upgrade was refused/);
    expect(logLines).toContainEqual(
      expect.objectContaining({ level: 'warn', msg: 'refused an unpaired connection' }),
    );
  });

  it('when a browser preflights POST /pair from another origin, then the preflight is allowed', async () => {
    const response = await fetch(`${httpBase}${PAIR_PATH}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://127.0.0.1:7877',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-headers')).toContain('content-type');
  });

  it('when a browser preflights GET /auth with a bearer secret from another origin, then the preflight is allowed', async () => {
    const response = await fetch(`${httpBase}${AUTH_CHECK_PATH}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://127.0.0.1:7877',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('GET');
    expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
  });

  it('when /auth answers a cross-origin check, then the page can read the status, so a revoked shell learns to pair again', async () => {
    const refused = await fetch(`${httpBase}${AUTH_CHECK_PATH}`, {
      headers: { authorization: authorizationHeader(newSecret()), origin: 'http://127.0.0.1:7877' },
    });
    expect(refused.status).toBe(401);
    expect(refused.headers.get('access-control-allow-origin')).toBe('*');

    const accepted = await fetch(`${httpBase}${AUTH_CHECK_PATH}`, {
      headers: {
        authorization: authorizationHeader(await pairTestClient(pairing)),
        origin: 'http://127.0.0.1:7877',
      },
    });
    expect(accepted.status).toBe(204);
    expect(accepted.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('when /pair answers a cross-origin POST, then the page can read the answer', async () => {
    const response = await fetch(`${httpBase}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:7877' },
      body: JSON.stringify({ code: 'already-used', secret: newSecret(), name: 'shell' }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'invalid_code' } });
  });

  it('when a pair request body is over 4 KiB, then it is refused with 413', async () => {
    const answer = await postPair({ code: 'x'.repeat(5000), secret: newSecret(), name: 'n' });
    expect(answer.status).toBe(413);
    expect(answer.body).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
  });

  it('when a connected phone is revoked, then its socket closes with 4401 and it cannot reconnect', async () => {
    const secret = await pairTestClient(pairing, 'lost phone');
    const keep = await pairTestClient(pairing, 'kept phone');
    const phone = await connect(secret);
    const other = await connect(keep);
    const [lost] = (await pairing.listClients()).filter((client) => client.name === 'lost phone');
    if (lost === undefined) throw new Error('missing client');

    await pairing.revoke(lost.id);
    await expect(phone.closed).resolves.toEqual({ code: CLOSE_CODE_UNPAIRED });
    await expect(connect(secret)).rejects.toThrow(/could not connect/);
    expect((await other.request({ type: 'list_projects' })).ok).toBe(true);
  });
});
