import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REPO_ROOT } from './support/paths.js';

/**
 * The most spec processes (or workers) each test script's runner may hold at
 * once. A workspace that splits its specs into tiers (#66) lists each tier:
 * the unit tier stays in-process and may hold two workers, the contract tier
 * starts OS child processes (the pinned pi) and holds one. Bridge specs start
 * the pinned pi and CLI children in every worker, so they get one.
 */
const MAX_TEST_WORKERS: Record<string, Record<string, number>> = {
  'apps/android': { test: 2 },
  'apps/bridge': { 'test:unit': 2, 'test:contract': 1 },
  'apps/mobile': { test: 2 },
  'packages/client': { 'test:unit': 2, 'test:contract': 1 },
  'packages/protocol': { test: 2 },
  'packages/tooling': { test: 2 },
};

/** The workspaces whose specs are split into a unit tier and a contract tier. */
const TIERED = ['apps/bridge', 'packages/client'];

/** Reads the `scripts` block of the package.json in `dir`, relative to the repository root. */
async function scriptsOf(dir: string): Promise<Record<string, string>> {
  const raw = await readFile(join(REPO_ROOT, dir, 'package.json'), 'utf8');
  const parsed = JSON.parse(raw) as { scripts?: Record<string, string> };
  return parsed.scripts ?? {};
}

/** The command a workspace's test script runs, read from the shell script when the script invokes one. */
async function testCommandOf(workspace: string, script: string): Promise<string> {
  const command = (await scriptsOf(workspace))[script] ?? '';
  return command.startsWith('bash ')
    ? readFile(join(REPO_ROOT, workspace, command.slice('bash '.length)), 'utf8')
    : command;
}

/** Returns the worker cap a test command sets, or undefined when it sets none. */
function workerCap(command: string): number | undefined {
  const match = /(?:--maxWorkers|--test-concurrency)[= ](\d+)/.exec(command);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

describe('Given the Android app process budget (32 child processes per app, #64)', () => {
  it('when pnpm runs typecheck, lint, compile or test, then turbo runs one task at a time', async () => {
    const root = await scriptsOf('.');
    for (const task of ['typecheck', 'lint', 'compile', 'test']) {
      assert.match(root[task] ?? '', /^turbo run \S+ --concurrency=1$/, task);
    }
  });

  for (const [workspace, scripts] of Object.entries(MAX_TEST_WORKERS)) {
    for (const [script, max] of Object.entries(scripts)) {
      it(`when ${workspace} runs ${script}, then its runner holds at most ${max} workers`, async () => {
        const command = await testCommandOf(workspace, script);
        const cap = workerCap(command);
        assert.ok(cap !== undefined, `${workspace} ${script}: ${command} sets no worker cap`);
        assert.ok(
          cap <= max,
          `${workspace} ${script}: ${command} caps at ${cap}, more than ${max}`,
        );
      });
    }
  }

  for (const workspace of TIERED) {
    it(`when ${workspace} runs its tests, then the unit tier goes first and the contract tier after it`, async () => {
      const { test } = await scriptsOf(workspace);
      assert.equal(test, 'pnpm run test:unit && pnpm run test:contract');
    });
  }
});
