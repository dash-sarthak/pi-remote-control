import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The nearest directory at or above `start` that holds `marker`; throws when
 * none does, so a misplaced file fails loudly instead of pointing elsewhere.
 */
function nearestDirHolding(start: string, marker: string): string {
  let dir = start;
  while (!existsSync(join(dir, marker))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no ${marker} at or above ${start}`);
    dir = parent;
  }
  return dir;
}

/**
 * The repository root, the directory holding `pnpm-workspace.yaml`, found
 * from this file's own location. It holds alike for the sources under
 * `test/` and for the compiled specs under `build/test/`, which sit one
 * directory deeper; a counted `../..` would not.
 */
export const REPO_ROOT = nearestDirHolding(
  dirname(fileURLToPath(import.meta.url)),
  'pnpm-workspace.yaml',
);
