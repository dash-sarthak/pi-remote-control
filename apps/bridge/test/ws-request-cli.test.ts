import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION } from '@pirc/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logging/logger.js';
import { PairingStore } from '../src/pairing/pairing-store.js';
import { BridgeServer } from '../src/server/bridge-server.js';
import { SessionRegistry } from '../src/sessions/session-registry.js';
import {
  createIsolatedPiHome,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from './support/isolated-pi.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
} from './support/scripted-model-server.js';

const BRIDGE_DIR = fileURLToPath(new URL('..', import.meta.url));

let root: string;
let project: string;
let model: ScriptedModelServer;
let home: IsolatedPiHome;
let registry: SessionRegistry;
let server: BridgeServer;
let pairing: PairingStore;
let stateDir: string;

beforeEach(async () => {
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
    logger: createLogger({ component: 'test', level: 'fatal', write: () => undefined }),
  });
  stateDir = join(root, 'state');
  pairing = new PairingStore({ stateDir });
  server = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    revocationCheckMs: 50,
    logger: createLogger({ component: 'test', level: 'fatal', write: () => undefined }),
  });
});

afterEach(async () => {
  await server.close();
  await registry.closeAll();
  await model.close();
  await home.dispose();
  await rm(root, { recursive: true, force: true });
});

/**
 * Runs `pnpm ws-request` exactly as RUNBOOK.md documents it, against the
 * test bridge's state dir, and parses stdout as JSON lines.
 */
async function wsRequest(args: readonly string[]) {
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        'pnpm',
        ['--silent', 'ws-request', '--state-dir', stateDir, ...args],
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
    expect(run.frames).toEqual([
      { type: 'hello', protocolVersion: PROTOCOL_VERSION },
      {
        type: 'response',
        id: 'ws-request',
        ok: true,
        result: { projects: [{ cwd: project, name: 'project' }] },
      },
    ]);
    expect(run.exitCode).toBe(0);
  });

  it('when the request fails, then the error response is printed and it exits 1', async () => {
    const run = await wsRequest([
      '--url',
      server.url,
      JSON.stringify({ type: 'list_sessions', cwd: '/not/allowed' }),
    ]);
    expect(run.frames.at(-1)).toMatchObject({
      type: 'response',
      ok: false,
      error: { code: 'project_not_allowed' },
    });
    expect(run.exitCode).toBe(1);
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
    expect(run.exitCode).toBe(0);
    expect(run.frames.at(-1)).toEqual({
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
    expect(deltas.join('')).toBe('Hi there');
  });

  it.each([
    ['no request', []],
    ['a request that is not JSON', ['{nope']],
  ])('when given %s, then it logs the usage and exits 2', async (_case, args) => {
    const run = await wsRequest(['--url', server.url, ...args]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toContain('usage: ws-request');
  });

  it('when no bridge is listening, then it logs the failure and exits 1', async () => {
    const run = await wsRequest(['--url', 'ws://127.0.0.1:1', '{"type":"list_projects"}']);
    expect(run.exitCode).toBe(1);
    const lines = run.stderr.split('\n').filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('ws-request failed: cannot reach the bridge');
  });

  it('when it runs for the first time, then it pairs itself once and keeps its secret private', async () => {
    const first = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    expect(first.exitCode).toBe(0);
    const second = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    expect(second.exitCode).toBe(0);

    const clients = await pairing.listClients();
    expect(clients.map((client) => client.name)).toEqual([expect.stringMatching(/^ws-request/)]);
    const secretFile = join(stateDir, 'ws-request.secret');
    expect((await stat(secretFile)).mode & 0o777).toBe(0o600);
    await expect(pairing.authorize((await readFile(secretFile, 'utf8')).trim())).resolves.toEqual(
      clients[0],
    );
  });

  it('when its pairing was revoked, then it exits 1 and says how to pair again', async () => {
    await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    const [client] = await pairing.listClients();
    if (client === undefined) throw new Error('ws-request did not pair');
    await pairing.revoke(client.id);

    const run = await wsRequest(['--url', server.url, '{"type":"list_projects"}']);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain('ws-request is not paired');
    expect(run.stderr).toContain('ws-request.secret');
    await expect(pairing.listClients()).resolves.toEqual([]);
  });
});
