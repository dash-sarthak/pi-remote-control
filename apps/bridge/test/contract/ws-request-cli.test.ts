import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { PROTOCOL_VERSION } from '@pirc/protocol';
import { PairingStore } from '../../src/pairing/pairing-store.js';
import { BridgeServer } from '../../src/server/bridge-server.js';
import { SessionRegistry } from '../../src/sessions/session-registry.js';
import {
  createIsolatedPiHome,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';
import { assertMatches } from '../support/match.js';
import { testLogger } from '../support/log.js';
import { BRIDGE_DIR } from '../support/paths.js';
import { compiledCli } from '../support/cli.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
} from '../support/scripted-model-server.js';

/** The compiled CLI, run as plain node: nothing transpiles while a spec runs (#66). */
const WS_REQUEST = compiledCli('ws-request');

const silent = testLogger();

let root: string;
let project: string;
let model: ScriptedModelServer;
let home: IsolatedPiHome;
let registry: SessionRegistry;
let server: BridgeServer;
let pairing: PairingStore;
let stateDir: string;

// One bridge for the file (issue #69); each case closes the sessions it
// started, revokes the pairings it made, and forgets the CLI's secret on the
// way out, so the next case finds a bridge it has not paired with.
before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-ws-request-')));
  project = join(root, 'project');
  await mkdir(project);
  model = await startScriptedModelServer(['Hi ', 'there']);
  home = await createIsolatedPiHome(model.baseUrl);
  registry = new SessionRegistry({
    projects: [project],
    pi: {
      command: PINNED_PI_BIN,
      args: [
        ...SESSION_ISOLATION_FLAGS,
        '--provider',
        SCRIPTED_PROVIDER,
        '--model',
        SCRIPTED_MODEL,
      ],
    },
    env: home.env,
    logger: silent,
  });
  stateDir = join(root, 'state');
  pairing = new PairingStore({ stateDir });
  server = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    revocationCheckMs: 50,
    logger: silent,
  });
});

after(async () => {
  await server.close();
  await registry.closeAll();
  await model.close();
  await home.dispose();
  await rm(root, { recursive: true, force: true });
});

afterEach(async () => {
  await registry.closeAll();
  for (const client of await pairing.listClients()) await pairing.revoke(client.id);
  await rm(join(stateDir, 'ws-request.secret'), { force: true });
});

/**
 * Runs the `ws-request` CLI as RUNBOOK.md documents `pnpm ws-request`, against
 * the test bridge's state dir, and parses stdout as JSON lines.
 */
async function wsRequest(args: readonly string[]) {
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        WS_REQUEST.command,
        [...WS_REQUEST.args, '--state-dir', stateDir, ...args],
        { cwd: BRIDGE_DIR, timeout: 60_000 },
        (error, stdout, stderr) => {
          const status = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
          resolve({ status, stdout, stderr });
        },
      );
    },
  );
  const frames = result.stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { exitCode: result.status, frames, stderr: result.stderr };
}

describe('ws-request: send one request to a running bridge', () => {
  it('when the request succeeds, then stdout holds hello and the response as JSON lines and it exits 0', async () => {
    const run = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    assert.deepEqual(run.frames, [
      { type: 'hello', protocolVersion: PROTOCOL_VERSION },
      {
        type: 'response',
        id: 'ws-request',
        ok: true,
        result: { projects: [{ cwd: project, name: 'project' }] },
      },
    ]);
    assert.equal(run.exitCode, 0);
  });

  it('when the request fails, then the error response is printed and it exits 1', async () => {
    const run = await wsRequest([
      '--url',
      server.url,
      JSON.stringify({ type: 'list_sessions', cwd: '/not/allowed' }),
    ]);
    assertMatches(run.frames.at(-1), {
      type: 'response',
      ok: false,
      error: { code: 'project_not_allowed' },
    });
    assert.equal(run.exitCode, 1);
  });

  it('when --until-settled is given for a prompt, then the session events are printed through agent_settled', async () => {
    const session = await registry.create(project);
    const run = await wsRequest([
      '--url',
      server.url,
      '--until-settled',
      JSON.stringify({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'prompt', message: 'Say hi' },
      }),
    ]);
    assert.equal(run.exitCode, 0);
    assert.deepEqual(run.frames.at(-1), {
      type: 'event',
      sessionId: session.id,
      event: { type: 'agent_settled', aborted: false },
    });
    const deltas = run.frames.flatMap((frame) => {
      const event = frame.event as
        { type?: string; assistantMessageEvent?: { type?: string; delta?: string } } | undefined;
      const update = event?.assistantMessageEvent;
      return event?.type === 'message_update' && update?.type === 'text_delta'
        ? [update.delta]
        : [];
    });
    assert.equal(deltas.join(''), 'Hi there');
  });

  const usage: [string, string[]][] = [
    ['no request', []],
    ['a request that is not JSON', ['{nope']],
  ];
  for (const [fault, args] of usage) {
    it(`when given ${fault}, then it logs the usage and exits 2`, async () => {
      const run = await wsRequest(['--url', server.url, ...args]);
      assert.equal(run.exitCode, 2);
      assert.ok(run.stderr.includes('usage: ws-request'));
    });
  }

  it('when no bridge is listening, then it logs the failure and exits 1', async () => {
    const run = await wsRequest(['--url', 'ws://127.0.0.1:1', '{"type":"list_projects"}']);
    assert.equal(run.exitCode, 1);
    const lines = run.stderr.split('\n').filter((line) => line.length > 0);
    assert.equal(lines.length, 1);
    assert.ok(lines[0]?.includes('ws-request failed: cannot reach the bridge'));
  });

  it('when it runs for the first time, then it pairs itself once and keeps its secret private', async () => {
    const first = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    assert.equal(first.exitCode, 0);
    const second = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    assert.equal(second.exitCode, 0);

    const clients = await pairing.listClients();
    assert.equal(clients.length, 1);
    assert.match(clients[0]?.name ?? '', /^ws-request/);
    const secretFile = join(stateDir, 'ws-request.secret');
    assert.equal((await stat(secretFile)).mode & 0o777, 0o600);
    assert.deepEqual(
      await pairing.authorize((await readFile(secretFile, 'utf8')).trim()),
      clients[0],
    );
  });

  it('when its pairing was revoked, then it exits 1 and says how to pair again', async () => {
    await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    const [client] = await pairing.listClients();
    if (client === undefined) throw new Error('ws-request did not pair');
    await pairing.revoke(client.id);

    const run = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    assert.equal(run.exitCode, 1);
    assert.ok(run.stderr.includes('ws-request is not paired'));
    assert.ok(run.stderr.includes('ws-request.secret'));
    assert.deepEqual(await pairing.listClients(), []);
  });
});
