import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  AUTH_CHECK_PATH,
  authorizationHeader,
  CLOSE_CODE_UNPAIRED,
  isPairResponse,
  isServerMessage,
  PAIR_PATH,
  PROTOCOL_VERSION,
} from '@pirc/protocol';
import { type Logger } from '../../src/logging/logger.js';
import { openNodeWebSocket } from '../../src/net/node-websocket.js';
import { MAX_PAIRING_FAILURES, PairingStore } from '../../src/pairing/pairing-store.js';
import { BridgeServer } from '../../src/server/bridge-server.js';
import { SessionRegistry } from '../../src/sessions/session-registry.js';
import { connectBridge, type BridgeTestClient } from '../support/bridge-test-client.js';
import { testLogger } from '../support/log.js';
import { matches } from '../support/match.js';
import { pairTestClient } from '../support/pairing.js';

let root: string;
let project: string;
let pairing: PairingStore;
let registry: SessionRegistry;
let server: BridgeServer;
let httpBase: string;
let clients: BridgeTestClient[];
let logLines: Record<string, unknown>[];
let logger: Logger;

/** Starts the server on `port` over the current pairing store; `port` 0 picks a free one. */
async function listen(port = 0): Promise<void> {
  server = await BridgeServer.start({
    host: '127.0.0.1',
    port,
    registry,
    pairing,
    logger,
    revocationCheckMs: 50,
  });
  httpBase = server.url.replace('ws://', 'http://');
}

// One server for the file (issue #69). The pairing store's wrong-code counter
// lives in memory, so the case that locks pairing restarts the fixture for
// the cases after it.
before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-auth-')));
  project = join(root, 'project');
  await mkdir(project);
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
  await listen();
});

after(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

afterEach(async () => {
  for (const client of clients) await client.close();
  clients = [];
  logLines = [];
});

/** Starts a fresh pairing store under a new server port: what a bridge restart does to pairings. */
async function restartWithFreshPairings(): Promise<void> {
  await server.close();
  pairing = new PairingStore({ stateDir: join(root, 'state', `restart-${String(Date.now())}`) });
  await listen();
}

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

/** Whether the bridge logged a line carrying every property of `expected`. */
function logged(expected: Record<string, unknown>): boolean {
  return logLines.some((line) => matches(line, expected));
}

const newSecret = (): string => randomBytes(32).toString('hex');

/** The body of a pair answer, narrowed to the accepted pairing. */
function accepted(body: unknown): { clientId: string } {
  if (!isPairResponse(body) || !body.ok) {
    assert.fail(`the pair answer was ${JSON.stringify(body)}, not an accepted pairing`);
  }
  return body;
}

/** The body of a pair answer, narrowed to the refusal. */
function refusedPairing(body: unknown): { code: string; message: string } {
  if (!isPairResponse(body) || body.ok) {
    assert.fail(`the pair answer was ${JSON.stringify(body)}, not a refusal`);
  }
  return body.error;
}

describe('Given a bridge that requires pairing', () => {
  it('when a client connects without a secret, then the upgrade is refused and the refusal logged', async () => {
    await assert.rejects(connect(), /could not connect/);
    assert.equal(await authCheck(), 401);
    assert.ok(
      logged({ level: 'warn', msg: 'refused an unpaired connection' }),
      'the refusal is logged',
    );
  });

  it('when a client connects with a secret that was never paired, then it is refused', async () => {
    const secret = newSecret();
    await assert.rejects(connect(secret), /could not connect/);
    assert.equal(await authCheck(secret), 401);
  });

  it('when a phone pairs over HTTP with an issued code, then its secret opens a socket', async () => {
    const { code } = await pairing.issueCode();
    const secret = newSecret();
    const paired = await postPair({ code, secret, name: 'Pixel 9' });
    assert.equal(paired.status, 200);
    assert.equal(typeof accepted(paired.body).clientId, 'string');

    assert.equal(await authCheck(secret), 204);
    const phone = await connect(secret);
    assert.deepEqual(await phone.waitFor(() => true), {
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
    });
    assert.ok(logged({ msg: 'phone paired', name: 'Pixel 9' }), 'the pairing is logged');
  });

  const refused: [string, unknown, number, string][] = [
    ['not JSON', '{nope', 400, 'invalid_request'],
    ['missing the secret', { code: 'c', name: 'n' }, 400, 'invalid_request'],
    [
      'carrying an unknown code',
      { code: 'not-issued', secret: 'b'.repeat(64), name: 'n' },
      403,
      'invalid_code',
    ],
  ];
  for (const [fault, body, status, code] of refused) {
    it(`when the pair request is ${fault}, then it is refused with the matching status and code`, async () => {
      const answer = await postPair(body);
      assert.equal(answer.status, status);
      assert.equal(refusedPairing(answer.body).code, code);
    });
  }

  it(`when ${MAX_PAIRING_FAILURES} wrong codes arrive, then pairing answers 429 pairing_locked`, async () => {
    for (let attempt = 0; attempt < MAX_PAIRING_FAILURES; attempt++) {
      await postPair({ code: `guess-${attempt}`, secret: newSecret(), name: 'n' });
    }
    const { code } = await pairing.issueCode();
    const locked = await postPair({ code, secret: newSecret(), name: 'n' });
    assert.equal(locked.status, 429);
    const error = refusedPairing(locked.body);
    assert.equal(error.code, 'pairing_locked');
    assert.equal(typeof error.message, 'string');

    // Pairing stays locked until the bridge restarts; the cases after this one pair, so the fixture restarts here.
    await restartWithFreshPairings();
  });

  it('when another path or method is used, then the bridge answers 404 or 405', async () => {
    assert.equal((await fetch(`${httpBase}/elsewhere`)).status, 404);
    assert.equal((await fetch(`${httpBase}${PAIR_PATH}`)).status, 405);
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
    assert.equal(isServerMessage(first), true);
    socket.close();
  });

  it('when an unpaired secret rides in the upgrade URL, then the upgrade is refused', async () => {
    const socket = openNodeWebSocket(`${server.url}/?secret=${newSecret()}`);
    await assert.rejects(
      new Promise((resolve, reject) => {
        socket.addEventListener('open', () => {
          resolve('opened');
        });
        socket.addEventListener('error', () => {
          reject(new Error('upgrade was refused'));
        });
      }),
      /upgrade was refused/,
    );
    assert.ok(
      logged({ level: 'warn', msg: 'refused an unpaired connection' }),
      'the refusal is logged',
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
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.ok(response.headers.get('access-control-allow-headers')?.includes('content-type'));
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
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.ok(response.headers.get('access-control-allow-methods')?.includes('GET'));
    assert.ok(response.headers.get('access-control-allow-headers')?.includes('authorization'));
  });

  it('when /auth answers a cross-origin check, then the page can read the status, so a revoked shell learns to pair again', async () => {
    const refused = await fetch(`${httpBase}${AUTH_CHECK_PATH}`, {
      headers: { authorization: authorizationHeader(newSecret()), origin: 'http://127.0.0.1:7877' },
    });
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get('access-control-allow-origin'), '*');

    const accepted = await fetch(`${httpBase}${AUTH_CHECK_PATH}`, {
      headers: {
        authorization: authorizationHeader(await pairTestClient(pairing)),
        origin: 'http://127.0.0.1:7877',
      },
    });
    assert.equal(accepted.status, 204);
    assert.equal(accepted.headers.get('access-control-allow-origin'), '*');
  });

  it('when /pair answers a cross-origin POST, then the page can read the answer', async () => {
    const response = await fetch(`${httpBase}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:7877' },
      body: JSON.stringify({ code: 'already-used', secret: newSecret(), name: 'shell' }),
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const body = (await response.json()) as { ok: boolean; error: { code: string } };
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'invalid_code');
  });

  it('when a pair request body is over 4 KiB, then it is refused with 413', async () => {
    const answer = await postPair({ code: 'x'.repeat(5000), secret: newSecret(), name: 'n' });
    assert.equal(answer.status, 413);
    assert.equal(refusedPairing(answer.body).code, 'invalid_request');
  });

  it('when a connected phone is revoked, then its socket closes with 4401 and it cannot reconnect', async () => {
    const secret = await pairTestClient(pairing, 'lost phone');
    const keep = await pairTestClient(pairing, 'kept phone');
    const phone = await connect(secret);
    const other = await connect(keep);
    const lost = (await pairing.listClients()).find((client) => client.name === 'lost phone');
    if (lost === undefined) throw new Error('missing client');

    await pairing.revoke(lost.id);
    assert.deepEqual(await phone.closed, { code: CLOSE_CODE_UNPAIRED });
    await assert.rejects(connect(secret), /could not connect/);
    assert.equal((await other.request({ type: 'list_projects' })).ok, true);
  });
});
