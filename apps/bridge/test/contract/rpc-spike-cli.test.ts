import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';
import {
  createIsolatedPiHome,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';
import { matches } from '../support/match.js';
import { BRIDGE_DIR } from '../support/paths.js';
import { compiledCli } from '../support/cli.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
} from '../support/scripted-model-server.js';

/** The compiled CLI, run as plain node: nothing transpiles while a spec runs (#66). */
const SPIKE = compiledCli('rpc-spike');

let home: IsolatedPiHome | undefined;
let model: ScriptedModelServer | undefined;

afterEach(async () => {
  await model?.close();
  await home?.dispose();
  model = undefined;
  home = undefined;
});

/**
 * Runs the `rpc-spike` CLI with pi isolated from the developer's machine, as
 * RUNBOOK.md documents the command. Asynchronous because the scripted model
 * server lives in this process and must keep answering while the CLI runs.
 */
async function runSpike(args: readonly string[], extraEnv: NodeJS.ProcessEnv = {}) {
  home ??= await createIsolatedPiHome(model?.baseUrl);
  const pi = home;
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        SPIKE.command,
        [...SPIKE.args, '--cwd', pi.workspaceDir, ...args],
        {
          cwd: BRIDGE_DIR,
          env: { ...pi.env, PIRC_PI_COMMAND: PINNED_PI_BIN, ...extraEnv },
          timeout: 60_000,
        },
        (error, stdout, stderr) => {
          const status = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
          resolve({ status, stdout, stderr });
        },
      );
    },
  );
  const logs = result.stderr
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { exitCode: result.status, stdout: result.stdout, logs };
}

/** The `err.message` of a log line, for matching failure reasons. */
function reasonOf(line: Record<string, unknown>): string {
  const err = line.err as { message?: unknown } | undefined;
  return typeof err?.message === 'string' ? err.message : '';
}

describe('rpc-spike: prompt pi from the command line', () => {
  it('prints the streamed reply to stdout and exits 0', async () => {
    model = await startScriptedModelServer(['Hello', ' from ', 'pi']);
    const run = await runSpike([
      '--provider',
      SCRIPTED_PROVIDER,
      '--model',
      SCRIPTED_MODEL,
      'Say hello',
    ]);
    assert.equal(run.stdout, 'Hello from pi\n');
    assert.equal(run.exitCode, 0);
  });

  it('writes only structured JSON logs to stderr, each with time, level, component, and message', async () => {
    model = await startScriptedModelServer(['ok']);
    const run = await runSpike(['--provider', SCRIPTED_PROVIDER, '--model', SCRIPTED_MODEL, 'Hi']);
    assert.ok(run.logs.length > 0);
    for (const line of run.logs) {
      assert.equal(typeof line.time, 'string', JSON.stringify(line));
      assert.match(String(line.level), /^(trace|debug|info|warn|error|fatal)$/);
      assert.equal(typeof line.component, 'string', JSON.stringify(line));
      assert.equal(typeof line.msg, 'string', JSON.stringify(line));
    }
    assert.ok(
      run.logs.some((line) => matches(line, { msg: 'prompt settled', aborted: false })),
      'a "prompt settled" line',
    );
  });

  it('fails with exit code 1 and pi’s reason when no model is configured', async () => {
    const run = await runSpike(['Say hello']);
    assert.equal(run.stdout, '');
    assert.equal(run.exitCode, 1);
    const failure = run.logs.find((line) =>
      matches(line, { level: 'error', msg: 'rpc-spike failed' }),
    );
    assert.ok(failure !== undefined, 'an "rpc-spike failed" line');
    assert.match(reasonOf(failure), /No API key/);
  });

  it('fails with exit code 2 and a usage message when no prompt is given', async () => {
    const run = await runSpike([]);
    assert.equal(run.exitCode, 2);
    const usage = run.logs.find((line) => line.level === 'error');
    assert.ok(
      usage !== undefined && String(usage.msg).includes('usage'),
      'an error line naming usage',
    );
  });

  it('fails with exit code 1 naming the command when pi cannot be started', async () => {
    const run = await runSpike(['Say hello'], { PIRC_PI_COMMAND: '/nonexistent/pi' });
    assert.equal(run.exitCode, 1);
    const failure = run.logs.find((line) => matches(line, { msg: 'rpc-spike failed' }));
    assert.ok(failure !== undefined, 'an "rpc-spike failed" line');
    assert.match(reasonOf(failure), /\/nonexistent\/pi/);
  });
});
