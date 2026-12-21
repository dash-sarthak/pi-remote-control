import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const TSC = join(REPO_ROOT, 'node_modules/typescript/bin/tsc');

/** The workspaces the compile stage covers: their `src/` and `test/` are emitted into `build/` as one tree. */
const WORKSPACES = ['packages/protocol', 'packages/tooling', 'packages/client', 'apps/bridge'];

/** The spec scripts the unit stage runs with plain node: the runner, the condition, and nothing that transpiles. */
const NODE_TEST_WORKSPACES = ['packages/protocol', 'packages/tooling'];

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
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

describe('Given the compile stage', () => {
  let outDir: string | undefined;

  beforeAll(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'pirc-compile-'));
  });

  afterAll(async () => {
    await rm(outDir ?? '', { recursive: true, force: true });
  });

  it.each(WORKSPACES)(
    'when %s compiles, then every source under src/ and test/ has its JavaScript in the emitted tree',
    async (workspace) => {
      const cwd = join(REPO_ROOT, workspace);
      expect((await scriptsOf(workspace)).compile).toBe('tsc -p tsconfig.build.json');
      const emitted = join(outDir ?? '', workspace);
      const result = spawnSync(
        process.execPath,
        [TSC, '-p', 'tsconfig.build.json', '--outDir', emitted],
        {
          cwd,
          encoding: 'utf8',
        },
      );
      expect(result.status, result.stderr).toBe(0);
      const sources = [
        ...(await sourcesUnder(cwd, join(cwd, 'src'))),
        ...(await sourcesUnder(cwd, join(cwd, 'test'))),
      ];
      expect(sources.length).toBeGreaterThan(0);
      for (const source of sources) {
        const file = join(emitted, source.replace(/\.ts$/, '.js'));
        expect((await stat(file)).isFile(), `${workspace}: ${source} is not emitted`).toBe(true);
      }
    },
  );

  it('when the root compiles, then turbo runs one tsc process at a time', async () => {
    expect((await scriptsOf('.')).compile).toBe('turbo run compile --concurrency=1');
  });

  it.each(NODE_TEST_WORKSPACES)(
    'when %s runs its tests, then plain node runs the compiled specs and nothing transpiles',
    async (workspace) => {
      const test = (await scriptsOf(workspace)).test ?? '';
      expect(test).toMatch(/^node --conditions=compiled --test --test-concurrency=\d+ /);
      expect(test).not.toMatch(/vitest|tsx/);
    },
  );
});

describe('Given the compiled export condition', () => {
  const CLIENT = join(REPO_ROOT, 'packages/client');

  it('when the client resolves @pirc/protocol under --conditions=compiled, then it points at the emitted module', () => {
    expect(resolvesTo(CLIENT, '@pirc/protocol', ['compiled'])).toMatch(
      /packages\/protocol\/build\/src\/index\.js$/,
    );
  });

  it('when the client resolves @pirc/protocol without it, then it points at the source', () => {
    expect(resolvesTo(CLIENT, '@pirc/protocol')).toMatch(/packages\/protocol\/src\/index\.ts$/);
  });

  it('when the client resolves @pirc/bridge/test-support under --conditions=compiled, then it points at the emitted test support', () => {
    expect(resolvesTo(CLIENT, '@pirc/bridge/test-support', ['compiled'])).toMatch(
      /apps\/bridge\/build\/test\/support\/index\.js$/,
    );
  });
});
