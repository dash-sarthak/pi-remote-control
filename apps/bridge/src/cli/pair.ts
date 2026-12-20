/**
 * `pnpm --filter @pirc/bridge pair [--config PATH] [--url URL] [--list] [--revoke ID]`
 *
 * Manages which phones may connect to the bridge, using the config's
 * `stateDir` (`--config`, else `PIRC_BRIDGE_CONFIG`). The bridge need not be
 * running to issue or revoke; it reads the same files.
 *
 * - Default: issues a one-time pairing code (valid five minutes) and prints a
 *   QR code of the pairing link, then the link itself, to stdout. The link
 *   points at `--url`, else the config's `publicUrl`, else its host and port
 *   (`wss://` when the config has `tls`, `ws://` otherwise).
 * - `--list`: prints each paired client as one JSON line `{ id, name, pairedAt }`.
 * - `--revoke ID`: unpairs that client; a running bridge disconnects it within seconds.
 *
 * Structured logs go to stderr and never contain a code or secret. See RUNBOOK.md.
 *
 * Exit codes: 0 success, 1 unknown client id, 2 bad usage or config.
 */
import { parseArgs } from 'node:util';
import { formatPairingLink } from '@pirc/protocol';
import QRCode from 'qrcode';
import { BridgeConfigError, loadBridgeConfig, type BridgeConfig } from '../config/bridge-config.js';
import { createLogger, type Logger } from '../logging/logger.js';
import { PairingStore } from '../pairing/pairing-store.js';

const USAGE = 'usage: pair [--config PATH] [--url URL] [--list] [--revoke ID]';
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

/** Parsed command line of pair. */
interface PairArgs {
  readonly configPath: string;
  readonly url: string | undefined;
  readonly list: boolean;
  readonly revoke: string | undefined;
}

/**
 * Parses `argv` (without the node and script entries).
 *
 * @returns The arguments, or the reason they do not form a valid invocation.
 */
function parsePairArgs(argv: readonly string[]): PairArgs | { readonly invalid: string } {
  let values: { config?: string; url?: string; list?: boolean; revoke?: string };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        config: { type: 'string' },
        url: { type: 'string' },
        list: { type: 'boolean' },
        revoke: { type: 'string' },
      },
    }));
  } catch (error) {
    return { invalid: (error as Error).message };
  }
  const configPath = values.config ?? process.env.PIRC_BRIDGE_CONFIG;
  if (configPath === undefined || configPath.length === 0) return { invalid: 'no config given' };
  if (values.list === true && values.revoke !== undefined) {
    return { invalid: '--list and --revoke cannot be combined' };
  }
  if (values.url !== undefined && !/^wss?:\/\//.test(values.url)) {
    return { invalid: '--url must start with ws:// or wss://' };
  }
  return {
    configPath,
    url: values.url,
    list: values.list === true,
    revoke: values.revoke,
  };
}

/** The bridge URL a phone should use, or the reason none can be given. */
function bridgeUrlFor(
  config: BridgeConfig,
  override: string | undefined,
): string | { invalid: string } {
  if (override !== undefined) return override;
  if (config.publicUrl !== undefined) return config.publicUrl;
  if (config.port === 0) {
    return { invalid: 'the config has no fixed "port"; set one or pass --url' };
  }
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  const scheme = config.tls === undefined ? 'ws' : 'wss';
  return `${scheme}://${host}:${String(config.port)}`;
}

/** The link a phone would get from the config's own host and port, or `undefined` when its port is random. */
function loopbackUrlOf(config: BridgeConfig): string | undefined {
  const url = bridgeUrlFor({ ...config, publicUrl: undefined }, undefined);
  return typeof url === 'string' ? url : undefined;
}

/** Issues a code and prints the QR code and link. */
async function issue(store: PairingStore, url: string, config: BridgeConfig, logger: Logger) {
  const { code, expiresAt } = await store.issueCode();
  const link = formatPairingLink({ bridgeUrl: url, code });
  const qr = await QRCode.toString(link, { type: 'terminal', small: true });
  process.stdout.write(`${qr}\n${link}\n`);
  logger.info(
    { bridgeUrl: url, expiresAt: new Date(expiresAt).toISOString() },
    'pairing code issued; scan the QR code with the phone within five minutes (single use)',
  );
  if (LOOPBACK_HOSTS.includes(config.host) && url === loopbackUrlOf(config)) {
    logger.warn(
      { host: config.host },
      'the bridge listens on loopback: a phone reaches it only through `adb reverse` or an emulator (10.0.2.2); set "host": "tailscale" for a real phone',
    );
  }
}

/** Runs pair and returns the process exit code. */
async function main(argv: readonly string[]): Promise<number> {
  const logger = createLogger({ component: 'pair' });
  const args = parsePairArgs(argv);
  if ('invalid' in args) {
    logger.error({ argv, reason: args.invalid }, USAGE);
    return 2;
  }
  let config: BridgeConfig;
  try {
    config = await loadBridgeConfig(args.configPath);
  } catch (error) {
    if (!(error instanceof BridgeConfigError)) throw error;
    logger.error({ err: error }, 'invalid bridge config');
    return 2;
  }
  const store = new PairingStore({ stateDir: config.stateDir });

  if (args.list) {
    for (const client of await store.listClients()) {
      process.stdout.write(`${JSON.stringify(client)}\n`);
    }
    return 0;
  }
  if (args.revoke !== undefined) {
    if (!(await store.revoke(args.revoke))) {
      logger.error({ clientId: args.revoke }, 'no paired client has that id');
      return 1;
    }
    logger.info({ clientId: args.revoke }, 'pairing revoked');
    return 0;
  }
  const url = bridgeUrlFor(config, args.url);
  if (typeof url !== 'string') {
    logger.error({ reason: url.invalid }, USAGE);
    return 2;
  }
  await issue(store, url, config, logger);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
