import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { REPO_ROOT } from '../support/paths.js';

const TSC = join(REPO_ROOT, 'node_modules/typescript/bin/tsc');

/** The workspaces the compile stage covers: their `src/` and `test/` are emitted into `build/` as one tree. */
const WORKSPACES = ['packages/protocol', 'packages/tooling', 'packages/client', 'apps/bridge'];

/** The test scripts the unit and contract stages run with plain node, per workspace: the runner, the condition, and nothing that transpiles. */
const NODE_TEST_SCRIPTS: Record<string, string[]> = {
  'apps/bridge': ['test:unit', 'test:contract'],
  'packages/client': ['test:unit', 'test:contract'],
  'packages/protocol': ['test:unit'],
  'packages/tooling': ['test:unit', 'test:contract'],
};

/** Every TypeScript or JavaScript source under `dir`, as paths relative to `root` (which contains `dir`), in sorted order. */
async function sourcesUnder(root: string, dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter(
      (entry) =>
        entry.isFile() && /\.(ts|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts'),
    )
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}

/** Reads the `scripts` block of a workspace's package.json, `dir` being relative to the repository root. */
async function scriptsOf(dir: string): Promise<Record<string, string>> {
  const raw = await readFile(join(REPO_ROOT, dir, 'package.json'), 'utf8');
  return (JSON.parse(raw) as { scripts: Record<string, string> }).scripts;
}

/** What `node` resolves `specifier` to when started in `cwd`, under the given export conditions. */
function resolvesTo(cwd: string, specifier: string, conditions: string[] = []): string {
  const flags = conditions.map((condition) => `--conditions=${condition}`);
  const result = spawnSync(
    process.execPath,
    [
      ...flags,
      '--input-type=module',
      '-e',
      `process.stdout.write(import.meta.resolve(${JSON.stringify(specifier)}))`,
    ],
    { cwd, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

describe('Given the compile stage', () => {
  let outDir = '';

  before(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'pirc-compile-'));
  });

  after(async () => {
    await rm(outDir, { recursive: true, force: true });
  });

  for (const workspace of WORKSPACES) {
    it(`when ${workspace} compiles, then every source under src/ and test/ has its JavaScript in the emitted tree`, async () => {
      const cwd = join(REPO_ROOT, workspace);
      assert.equal((await scriptsOf(workspace)).compile, 'tsc -p tsconfig.build.json');
      const emitted = join(outDir, workspace);
      const result = spawnSync(
        process.execPath,
        [TSC, '-p', 'tsconfig.build.json', '--outDir', emitted],
        {
          cwd,
          encoding: 'utf8',
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const sources = [
        ...(await sourcesUnder(cwd, join(cwd, 'src'))),
        ...(await sourcesUnder(cwd, join(cwd, 'test'))),
      ];
      assert.ok(sources.length > 0);
      for (const source of sources) {
        const file = join(emitted, source.replace(/\.ts$/, '.js'));
        assert.ok((await stat(file)).isFile(), `${workspace}: ${source} is not emitted`);
      }
    });
  }

  it('when the root compiles, then one workspace compiles at a time, under a timeout, without mobile', async () => {
    assert.match(
      (await scriptsOf('.')).compile ?? '',
      /^timeout \d+ pnpm -r --workspace-concurrency=1 --filter '!mobile' run compile$/,
    );
  });

  for (const [workspace, scripts] of Object.entries(NODE_TEST_SCRIPTS)) {
    for (const script of scripts) {
      it(`when ${workspace} runs ${script}, then plain node runs the compiled specs and nothing transpiles`, async () => {
        const command = (await scriptsOf(workspace))[script] ?? '';
        assert.match(command, /^node --conditions=compiled --test --test-concurrency=\d+ /);
        assert.doesNotMatch(command, /vitest|tsx/);
      });
    }
  }
});

describe('Given the compiled export condition', () => {
  const CLIENT = join(REPO_ROOT, 'packages/client');

  it('when the client resolves @pirc/protocol under --conditions=compiled, then it points at the emitted module', () => {
    assert.match(
      resolvesTo(CLIENT, '@pirc/protocol', ['compiled']),
      /packages\/protocol\/build\/src\/index\.js$/,
    );
  });

  it('when the client resolves @pirc/protocol without it, then it points at the source', () => {
    assert.match(resolvesTo(CLIENT, '@pirc/protocol'), /packages\/protocol\/src\/index\.ts$/);
  });

  it('when the client resolves @pirc/bridge/test-support under --conditions=compiled, then it points at the emitted test support', () => {
    assert.match(
      resolvesTo(CLIENT, '@pirc/bridge/test-support', ['compiled']),
      /apps\/bridge\/build\/test\/support\/index\.js$/,
    );
  });
});
