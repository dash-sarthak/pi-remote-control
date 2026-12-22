import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REPO_ROOT } from '../support/paths.js';

/**
 * The gate's stages (AGENTS.md, Commands; #66). A stage is one `pnpm -r` run
 * with a timeout, one workspace at a time, so the phone's process budget
 * holds whatever the stage runs. `mobile` left the gate in #70 and stays out
 * until the app goes (#17).
 */
const STAGES = ['typecheck', 'lint', 'compile', 'unit', 'contract'];

/**
 * The most spec processes (or workers) each test script's runner may hold at
 * once. A workspace that splits its specs into tiers (#66) lists each tier:
 * the unit tier stays in process and may hold two workers, the contract tier
 * starts OS child processes (the pinned pi, `tsc`, `git`) and holds one.
 */
const MAX_TEST_WORKERS: Record<string, Record<string, number>> = {
  'apps/android': { 'test:unit': 2 },
  'apps/bridge': { 'test:unit': 2, 'test:contract': 1 },
  'packages/client': { 'test:unit': 2, 'test:contract': 1 },
  'packages/protocol': { 'test:unit': 2 },
  'packages/tooling': { 'test:unit': 2, 'test:contract': 1 },
};

/** The workspaces whose specs are split into a unit tier and a contract tier. */
const TIERED = ['apps/bridge', 'packages/client', 'packages/tooling'];

/** The runners the gate left behind (#66, #70), as they would appear in a package.json. */
const LEFTOVERS = /\b(turbo|vitest|jest)\b/i;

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
  const match = /--test-concurrency[= ](\d+)/.exec(command);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** Every package.json the workspace holds: the root's and one per workspace. */
async function everyPackageJson(): Promise<string[]> {
  const root = await readFile(join(REPO_ROOT, 'package.json'), 'utf8');
  const workspaces: string[] = [];
  for (const group of ['apps', 'packages']) {
    for (const entry of await readdir(join(REPO_ROOT, group), { withFileTypes: true })) {
      if (entry.isDirectory()) workspaces.push(join(REPO_ROOT, group, entry.name, 'package.json'));
    }
  }
  return [root, ...(await Promise.all(workspaces.map((path) => readFile(path, 'utf8'))))];
}

describe('Given the gate (AGENTS.md, Commands; #66)', () => {
  it('when a stage runs, then it goes through pnpm -r, one workspace at a time, under a timeout, without mobile', async () => {
    const root = await scriptsOf('.');
    for (const stage of STAGES) {
      const script = stage === 'unit' || stage === 'contract' ? `test:${stage}` : stage;
      assert.match(
        root[stage] ?? '',
        new RegExp(
          `^timeout \\d+ pnpm -r --workspace-concurrency=1 --filter '!mobile' run ${script}$`,
        ),
        stage,
      );
    }
    assert.match(root['format:check'] ?? '', /^timeout \d+ prettier --check \.$/);
  });

  it('when pnpm verify runs, then it is format, typecheck, compile, unit, contract, lint, in that order', async () => {
    const { verify } = await scriptsOf('.');
    assert.equal(
      verify,
      'pnpm format:check && pnpm typecheck && pnpm compile && pnpm unit && pnpm contract && pnpm lint',
    );
  });

  it('when pnpm test runs, then it is the unit stage then the contract stage', async () => {
    const { test } = await scriptsOf('.');
    assert.equal(test, 'pnpm unit && pnpm contract');
  });

  it('when the repository is searched, then no turbo, vitest or jest remains in any package.json', async () => {
    for (const raw of await everyPackageJson()) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const names = [
        ...Object.keys((parsed.dependencies as Record<string, unknown> | undefined) ?? {}),
        ...Object.keys((parsed.devDependencies as Record<string, unknown> | undefined) ?? {}),
        ...Object.keys(parsed),
      ];
      for (const name of names) {
        assert.equal(LEFTOVERS.test(name), false, `${name} is still named in a package.json`);
      }
    }
  });

  it('when a workspace that splits its specs runs its tests, then the unit tier goes first and the contract tier after it', async () => {
    for (const workspace of TIERED) {
      const { test } = await scriptsOf(workspace);
      assert.equal(test, 'pnpm run test:unit && pnpm run test:contract', workspace);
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
});
