import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { AUTH_CHECK_PATH, type SessionSummary } from '@pirc/protocol';
import { PairingStore } from '../../src/pairing/pairing-store.js';
import { connectBridge } from '../support/bridge-test-client.js';
import {
  createIsolatedPiHome,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';
import { assertMatches } from '../support/match.js';
import { pairTestClient } from '../support/pairing.js';
import { BRIDGE_DIR } from '../support/paths.js';
import { compiledCli } from '../support/cli.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
} from '../support/scripted-model-server.js';
import { testCertificate, tlsFetch } from '../support/tls.js';

/** The compiled CLI, run as plain node: nothing transpiles while a spec runs (#66). */
const SERVE = compiledCli('serve');

let root: string;
let home: IsolatedPiHome | undefined;
let model: ScriptedModelServer | undefined;
let running: ChildProcess | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-serve-')));
});

afterEach(async () => {
  if (running?.pid !== undefined && running.exitCode === null)
    process.kill(-running.pid, 'SIGKILL');
  await model?.close();
  await home?.dispose();
  await rm(root, { recursive: true, force: true });
  running = undefined;
  model = undefined;
  home = undefined;
});

interface ServeRun {
  readonly logs: Record<string, unknown>[];
  /** The same log lines, unparsed, to check fields are not repeated. */
  readonly rawLines: string[];
  /** Resolves with the first log line matching `msg`. */
  readonly waitForLog: (msg: string) => Promise<Record<string, unknown>>;
  readonly exited: Promise<number | null>;
  /** Sends `signal` to the whole process group, as a terminal's Ctrl+C does. */
  readonly signal: (signal: NodeJS.Signals) => void;
}

/**
 * Starts the bridge with the compiled command behind `pnpm serve`
 * (package.json), in its own process group. pnpm itself is left out: on
 * Ctrl+C it may exit 130 before its child finishes, which would hide the
 * bridge's own exit code.
 */
function startServe(args: readonly string[], env: NodeJS.ProcessEnv): ServeRun {
  const child = spawn(SERVE.command, [...SERVE.args, ...args], {
    cwd: BRIDGE_DIR,
    env,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  running = child;
  const logs: Record<string, unknown>[] = [];
  const rawLines: string[] = [];
  const waiters = new Set<() => void>();
  let pending = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text: string) => {
    pending += text;
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length === 0) continue;
      rawLines.push(line);
      logs.push(JSON.parse(line) as Record<string, unknown>);
    }
    for (const wake of waiters) wake();
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      resolve(code);
    });
  });
  return {
    logs,
    rawLines,
    exited,
    signal: (signal) => {
      if (child.pid !== undefined) process.kill(-child.pid, signal);
    },
    waitForLog: (msg) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`no "${msg}" log; got ${JSON.stringify(logs)}`));
        }, 30_000);
        const check = (): void => {
          const found = logs.find((line) => line.msg === msg);
          if (found === undefined) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(found);
        };
        waiters.add(check);
        check();
      }),
  };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('serve: run the bridge from the command line', () => {
  it('when started with a config, then it serves phones and on Ctrl+C stops its sessions and exits 0', async () => {
    model = await startScriptedModelServer(['ok']);
    home = await createIsolatedPiHome(model.baseUrl);
    const config = join(root, 'bridge.json');
    await writeFile(
      config,
      JSON.stringify({
        projects: [home.workspaceDir],
        port: 0,
        stateDir: join(root, 'state'),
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
      }),
    );
    const serve = startServe(['--config', config], home.env);

    const listening = await serve.waitForLog('bridge listening');
    assertMatches(listening, { component: 'bridge-server', host: '127.0.0.1' });
    assert.equal(
      (
        await serve.waitForLog(
          'no phone is paired yet; run `pnpm --filter @pirc/bridge pair` to pair one',
        )
      ).level,
      'warn',
    );
    const secret = await pairTestClient(new PairingStore({ stateDir: join(root, 'state') }));
    const client = await connectBridge(`ws://127.0.0.1:${String(listening.port)}`, secret);
    const created = await client.request({ type: 'create_session', cwd: home.workspaceDir });
    assert.equal(created.ok, true);
    const session = created.result as { session: SessionSummary };
    assert.equal(session.session.live, true);
    const started = await serve.waitForLog('pi process started');
    const piPid = started.pid as number;

    serve.signal('SIGINT');
    assert.equal(await serve.exited, 0);
    assert.deepEqual(await client.closed, { code: 1001 });
    assert.equal(isRunning(piPid), false);
    const messages = serve.logs.map((line) => line.msg);
    for (const msg of ['bridge shutting down', 'bridge stopped listening', 'session stopped']) {
      assert.ok(messages.includes(msg), `a "${msg}" line`);
    }
    for (const line of serve.rawLines) {
      assert.equal(line.split('"component":').length, 2, `one component in ${line}`);
    }
    for (const line of serve.logs) {
      assert.equal(typeof line.time, 'string', JSON.stringify(line));
      assert.equal(typeof line.level, 'string', JSON.stringify(line));
      assert.equal(typeof line.component, 'string', JSON.stringify(line));
      assert.equal(typeof line.msg, 'string', JSON.stringify(line));
    }
  });

  it('when the config has tls, then it serves phones only over wss:// and https://, with the certificate named', async () => {
    const certificate = testCertificate('first');
    const config = join(root, 'bridge.json');
    await writeFile(
      config,
      JSON.stringify({
        projects: [root],
        port: 0,
        stateDir: join(root, 'state'),
        tls: { cert: certificate.certFile, key: certificate.keyFile },
        publicUrl: 'wss://5.223.36.55',
      }),
    );
    const serve = startServe(['--config', config], process.env);
    const listening = await serve.waitForLog('bridge listening');
    assertMatches(listening, { tls: true });
    assertMatches(await serve.waitForLog('tls certificate loaded'), {
      certFile: certificate.certFile,
    });
    assertMatches(await serve.waitForLog('bridge ready'), { publicUrl: 'wss://5.223.36.55' });

    const port = Number(listening.port);
    const unpaired = await tlsFetch(certificate.cert)(
      `https://127.0.0.1:${String(port)}${AUTH_CHECK_PATH}`,
    );
    assert.equal(unpaired.status, 401);

    serve.signal('SIGINT');
    assert.equal(await serve.exited, 0);
  });

  it('when no config is given, then it logs the usage and exits 2', async () => {
    const serve = startServe([], { ...process.env, PIRC_BRIDGE_CONFIG: '' });
    assert.equal(await serve.exited, 2);
    assert.equal(serve.logs.length, 1);
    const [usage] = serve.logs;
    assert.ok(usage !== undefined);
    assert.equal(usage.level, 'error');
    assert.ok(String(usage.msg).includes('usage: serve'));
  });

  it('when the config is invalid, then it logs why and exits 2', async () => {
    const config = join(root, 'bridge.json');
    await writeFile(config, JSON.stringify({ projects: [] }));
    const serve = startServe([], { ...process.env, PIRC_BRIDGE_CONFIG: config });
    assert.equal(await serve.exited, 2);
    assert.equal(serve.logs.length, 1);
    const [line] = serve.logs;
    assert.ok(line !== undefined);
    assert.equal(line.level, 'error');
    assert.equal(line.msg, 'invalid bridge config');
    const err = line.err as { message?: unknown } | undefined;
    assert.ok(typeof err?.message === 'string' && err.message.includes('"projects"'));
  });
});
