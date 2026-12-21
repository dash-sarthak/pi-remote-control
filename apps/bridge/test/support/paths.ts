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
 * This package's directory, found from this file's own location. It holds
 * alike for the sources under `test/support/` and for the compiled copy
 * under `build/test/support/`, which sits one directory deeper: the
 * compiled `@pirc/bridge/test-support` that the client specs load must find
 * the pinned pi binary and the committed certificates just as the sources do.
 */
export const BRIDGE_DIR = nearestDirHolding(
  dirname(fileURLToPath(import.meta.url)),
  'package.json',
);
