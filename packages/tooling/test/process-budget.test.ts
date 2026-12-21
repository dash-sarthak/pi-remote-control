import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REPO_ROOT } from './support/paths.js';

/**
 * The most spec processes (or workers) each workspace's test runner may hold
 * at once. Bridge and client specs start the pinned pi and CLI children, so
 * each of their workers costs several processes: they get one.
 */
const MAX_TEST_WORKERS: Record<string, number> = {
  'apps/android': 2,
  'apps/bridge': 1,
  'apps/mobile': 2,
  'packages/client': 1,
  'packages/protocol': 2,
  'packages/tooling': 2,
};

/** Reads the `scripts` block of the package.json in `dir`, relative to the repository root. */
async function scriptsOf(dir: string): Promise<Record<string, string>> {
  const raw = await readFile(join(REPO_ROOT, dir, 'package.json'), 'utf8');
  const parsed = JSON.parse(raw) as { scripts?: Record<string, string> };
  return parsed.scripts ?? {};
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

  for (const [workspace, max] of Object.entries(MAX_TEST_WORKERS)) {
    it(`when ${workspace} runs its tests, then its runner holds at most ${max} workers`, async () => {
      const scripts = await scriptsOf(workspace);
      const test = scripts.test ?? '';
      const command = test.startsWith('bash ')
        ? await readFile(join(REPO_ROOT, workspace, test.slice('bash '.length)), 'utf8')
        : test;
      const cap = workerCap(command);
      const shown = `${workspace}: ${test}`;
      assert.ok(cap !== undefined, `${shown} sets no worker cap`);
      assert.ok(cap <= max, `${shown} caps at ${cap}, more than ${max}`);
    });
  }
});
