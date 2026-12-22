import { join } from 'node:path';
import { BRIDGE_DIR } from './paths.js';

/** The CLIs under `src/cli/`, as the contract specs run them. */
export type CliName = 'pair' | 'rpc-spike' | 'serve' | 'ws-request';

/**
 * The command line that runs one of the compiled CLIs: plain node, with the
 * `compiled` condition so its `@pirc/protocol` import resolves to emitted
 * JS. The flag is not inherited, so every spec child carries it (#66, #69).
 */
export function compiledCli(name: CliName): { command: string; args: string[] } {
  return {
    command: process.execPath,
    args: ['--conditions=compiled', join(BRIDGE_DIR, 'build', 'src', 'cli', `${name}.js`)],
  };
}
