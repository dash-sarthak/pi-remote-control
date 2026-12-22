import { createLogger, type Logger } from '../../src/logging/logger.js';

/**
 * A test logger at debug level that hands every line, parsed, to `sink`.
 * With `PIRC_TEST_BRIDGE_LOG` set it also copies each line to stderr, to
 * count boots (`bridge listening`) or follow a case.
 */
export function testLogger(sink?: (line: Record<string, unknown>) => void): Logger {
  const tee = process.env.PIRC_TEST_BRIDGE_LOG !== undefined;
  return createLogger({
    component: 'test',
    level: 'debug',
    write: (line) => {
      if (tee) process.stderr.write(`${line}\n`);
      sink?.(JSON.parse(line) as Record<string, unknown>);
    },
  });
}
