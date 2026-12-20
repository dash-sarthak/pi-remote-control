/**
 * `pnpm --filter @pirc/bridge serve [--config PATH]`
 *
 * Runs the bridge: loads the config (`--config`, else `PIRC_BRIDGE_CONFIG`),
 * listens for paired phones on its WebSocket (pairing via `pair`; only over
 * TLS when the config has `tls`), and runs pi sessions for them. On
 * SIGINT or SIGTERM it disconnects phones, closes every live session, and
 * exits. Structured logs go to stderr. See RUNBOOK.md.
 *
 * Exit codes: 0 clean shutdown, 1 the bridge failed, 2 bad usage or config.
 */
import { parseArgs } from 'node:util';
import { BridgeConfigError, loadBridgeConfig } from '../config/bridge-config.js';
import { createLogger } from '../logging/logger.js';
import { PairingStore } from '../pairing/pairing-store.js';
import { BridgeServer } from '../server/bridge-server.js';
import { SessionRegistry } from '../sessions/session-registry.js';

const USAGE = 'usage: serve [--config PATH]   (or set PIRC_BRIDGE_CONFIG)';

/** Resolves with the first termination signal the process receives. */
function nextTerminationSignal(): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        resolve(signal);
      });
    }
  });
}

/** Runs the bridge until a termination signal and returns the process exit code. */
async function main(argv: readonly string[]): Promise<number> {
  const logger = createLogger({ component: 'serve' });
  let configPath: string | undefined;
  try {
    const { values } = parseArgs({ args: [...argv], options: { config: { type: 'string' } } });
    configPath = values.config ?? process.env.PIRC_BRIDGE_CONFIG;
  } catch (error) {
    logger.error({ argv, reason: (error as Error).message }, USAGE);
    return 2;
  }
  if (configPath === undefined || configPath.length === 0) {
    logger.error({ argv, reason: 'no config given' }, USAGE);
    return 2;
  }

  let config;
  try {
    config = await loadBridgeConfig(configPath);
  } catch (error) {
    if (!(error instanceof BridgeConfigError)) throw error;
    logger.error({ err: error }, 'invalid bridge config');
    return 2;
  }

  const shutdown = nextTerminationSignal();
  const registry = new SessionRegistry({
    projects: config.projects,
    pi: config.pi,
    env: process.env,
    logger,
  });
  const pairing = new PairingStore({ stateDir: config.stateDir });
  let server: BridgeServer;
  try {
    server = await BridgeServer.start({
      host: config.host,
      port: config.port,
      registry,
      pairing,
      logger,
      ...(config.tls === undefined ? {} : { tls: config.tls }),
    });
  } catch (error) {
    logger.error({ err: error, host: config.host, port: config.port }, 'bridge failed to start');
    return 1;
  }
  const pairedClients = (await pairing.listClients()).length;
  logger.info(
    {
      projects: config.projects,
      piCommand: config.pi.command,
      stateDir: config.stateDir,
      pairedClients,
      ...(config.publicUrl === undefined ? {} : { publicUrl: config.publicUrl }),
    },
    'bridge ready',
  );
  if (pairedClients === 0) {
    logger.warn('no phone is paired yet; run `pnpm --filter @pirc/bridge pair` to pair one');
  }

  const signal = await shutdown;
  logger.info({ signal }, 'bridge shutting down');
  await server.close();
  await registry.closeAll();
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
