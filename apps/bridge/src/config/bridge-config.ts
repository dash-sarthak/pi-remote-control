import { access, constants, readFile, realpath, stat } from 'node:fs/promises';
import { homedir, networkInterfaces as osNetworkInterfaces } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** Interface the bridge listens on unless the config names another. */
export const DEFAULT_BRIDGE_HOST = '127.0.0.1';

/** Port the bridge listens on unless the config names another. */
export const DEFAULT_BRIDGE_PORT = 7778;

/** Loopback hosts, for development on this machine (emulator via `10.0.2.2`, phone via `adb reverse`). */
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

/** `host` value that means "this machine's Tailscale IPv4 address". */
export const TAILSCALE_HOST = 'tailscale';

/**
 * True for an address Tailscale assigns: IPv4 in 100.64.0.0/10 or IPv6 in
 * fd7a:115c:a1e0::/48. Traffic to these is WireGuard-encrypted between
 * tailnet devices, which is why the bridge may speak plain `ws://` on them
 * and on no other non-loopback address.
 *
 * @param address - An IP address.
 */
export function isTailscaleAddress(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length === 4 && octets.every((octet) => Number.isInteger(octet))) {
    const [first, second] = octets as [number, number, number, number];
    return first === 100 && second >= 64 && second <= 127;
  }
  return address.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

/** The part of `os.networkInterfaces()` the config reads. */
export type NetworkInterfaces = () => Record<
  string,
  | readonly {
      readonly address: string;
      readonly family: string | number;
      readonly internal: boolean;
    }[]
  | undefined
>;

/** Test seams for {@link loadBridgeConfig}. */
export interface LoadBridgeConfigOptions {
  /** Defaults to `os.networkInterfaces`. */
  readonly networkInterfaces?: NetworkInterfaces;
}

/**
 * Default state directory (pairings): `PIRC_STATE_DIR`, else
 * `$XDG_STATE_HOME/pirc`, else `~/.local/state/pirc`.
 *
 * @param env - Environment to read.
 */
export function defaultStateDir(env: NodeJS.ProcessEnv): string {
  if (env.PIRC_STATE_DIR !== undefined && env.PIRC_STATE_DIR.length > 0) return env.PIRC_STATE_DIR;
  if (env.XDG_STATE_HOME !== undefined && env.XDG_STATE_HOME.length > 0) {
    return join(env.XDG_STATE_HOME, 'pirc');
  }
  return join(env.HOME ?? homedir(), '.local', 'state', 'pirc');
}

/**
 * pi flags the bridge sets itself. Passing them through `pi.args` would let a
 * child open a different session than the one the bridge tracks, or change
 * the fixed toolset (tools, extensions, MCP, project trust; PLAN.md "Tool policy").
 */
const MANAGED_PI_FLAGS: readonly string[] = [
  '--mode',
  '--session',
  '--session-id',
  '--no-session',
  '--continue',
  '-c',
  '--resume',
  '-r',
  '--fork',
  '--tools',
  '-t',
  '--no-tools',
  '-nt',
  '--exclude-tools',
  '-xt',
  '--extension',
  '-e',
  '--no-extensions',
  '-ne',
  '--no-mcp',
  '--approve',
  '-a',
  '--no-approve',
  '-na',
];

/** Validated bridge configuration. */
export interface BridgeConfig {
  /** Absolute, symlink-resolved project directories sessions may run in; no duplicates. */
  readonly projects: readonly string[];
  /** Address to bind: loopback or a Tailscale address (`"tailscale"` is resolved to one). */
  readonly host: string;
  /** TCP port; `0` picks a free one (the chosen port is logged). */
  readonly port: number;
  /** Private directory holding pairings (see `PairingStore`). */
  readonly stateDir: string;
  readonly pi: {
    /** Executable for session processes. */
    readonly command: string;
    /** Extra arguments after the bridge's own flags, for example `--provider`. */
    readonly args: readonly string[];
  };
  /**
   * Serve `wss://` and `https://` with this certificate and key (readable when the config
   * loaded). Absent: plain `ws://` and `http://`, which `host` keeps to loopback or the tailnet.
   */
  readonly tls?: {
    /** Absolute path of the PEM certificate chain. */
    readonly certFile: string;
    /** Absolute path of the PEM private key. */
    readonly keyFile: string;
  };
  /**
   * `wss://` URL phones pair with when it differs from `host` and `port`: the relay's public
   * address, which forwards bytes to this loopback listener (PLAN.md, Decisions: Transport).
   * Only with {@link BridgeConfig.tls}, so the route that crosses the internet is TLS from the
   * phone to the bridge.
   */
  readonly publicUrl?: string;
}

/** The config file is missing, unreadable, or invalid. The message names the file and the problem. */
export class BridgeConfigError extends Error {
  /**
   * @param path - Config file the problem was found in.
   * @param problem - What is wrong, phrased for the person editing the file.
   */
  constructor(
    readonly path: string,
    problem: string,
  ) {
    super(`bridge config ${path}: ${problem}`);
    this.name = 'BridgeConfigError';
  }
}

/**
 * Reads and validates the bridge config file (JSON):
 * `{ "projects": [abs dir, …], "host"?: loopback | Tailscale address | "tailscale",
 *    "port"?: 0–65535, "stateDir"?: abs dir, "pi"?: { "command"?: string, "args"?: string[] },
 *    "tls"?: { "cert": abs file, "key": abs file }, "publicUrl"?: "wss://…" (needs "tls") }`.
 * The pi command defaults to `PIRC_PI_COMMAND`, then `pi`; the state dir to {@link defaultStateDir}.
 *
 * @param path - Config file to read.
 * @param env - Environment consulted for `PIRC_PI_COMMAND` and the default state dir.
 * @param options - Test seams.
 * @throws {BridgeConfigError} When the file cannot be read or any field is invalid.
 */
export async function loadBridgeConfig(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
  options: LoadBridgeConfigOptions = {},
): Promise<BridgeConfig> {
  const fail = (problem: string): never => {
    throw new BridgeConfigError(path, problem);
  };
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    return fail(`cannot be read (${(error as Error).message})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return fail(`is not valid JSON (${(error as Error).message})`);
  }
  if (!isObject(raw)) return fail('must be a JSON object');

  const projects = await resolveProjects(raw.projects, fail);

  const host = resolveHost(raw.host ?? DEFAULT_BRIDGE_HOST, options.networkInterfaces, fail);

  const stateDir = raw.stateDir ?? defaultStateDir(env);
  if (typeof stateDir !== 'string' || !isAbsolute(stateDir)) {
    return fail('"stateDir" must be an absolute path');
  }

  const port = raw.port ?? DEFAULT_BRIDGE_PORT;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65_535) {
    return fail('"port" must be an integer from 0 to 65535');
  }

  const pi = raw.pi ?? {};
  if (!isObject(pi)) return fail('"pi" must be an object');
  const command = pi.command ?? env.PIRC_PI_COMMAND ?? 'pi';
  if (typeof command !== 'string' || command.length === 0) {
    return fail('"pi.command" must be a non-empty string');
  }
  const args = pi.args ?? [];
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) {
    return fail('"pi.args" must be an array of strings');
  }
  for (const arg of args) {
    const flag = arg.split('=')[0] ?? arg;
    if (MANAGED_PI_FLAGS.includes(flag)) return fail(`"${flag}" is managed by the bridge`);
  }

  const tls = await resolveTls(raw.tls, fail);
  const publicUrl = resolvePublicUrl(raw.publicUrl, tls !== undefined, fail);

  return {
    projects,
    host,
    port,
    stateDir,
    pi: { command, args },
    ...(tls === undefined ? {} : { tls }),
    ...(publicUrl === undefined ? {} : { publicUrl }),
  };
}

async function resolveTls(
  value: unknown,
  fail: (problem: string) => never,
): Promise<BridgeConfig['tls']> {
  if (value === undefined) return undefined;
  if (!isObject(value)) return fail('"tls" must be an object { "cert": path, "key": path }');
  const { cert, key } = value;
  if (typeof cert !== 'string' || !isAbsolute(cert)) {
    return fail('"tls.cert" must be an absolute path');
  }
  if (typeof key !== 'string' || !isAbsolute(key)) {
    return fail('"tls.key" must be an absolute path');
  }
  for (const [field, path] of [
    ['cert', cert],
    ['key', key],
  ] as const) {
    try {
      await access(path, constants.R_OK);
    } catch (error) {
      return fail(`"tls.${field}" cannot be read (${(error as Error).message})`);
    }
  }
  return { certFile: cert, keyFile: key };
}

function resolvePublicUrl(
  value: unknown,
  hasTls: boolean,
  fail: (problem: string) => never,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^wss:\/\/[^/?#]+/.test(value)) {
    return fail('"publicUrl" must be a wss:// URL, for example "wss://203.0.113.7"');
  }
  if (!hasTls) {
    return fail(
      '"publicUrl" needs "tls": the route through the relay crosses the internet, so it must be TLS to the bridge',
    );
  }
  return value;
}

function resolveHost(
  value: unknown,
  networkInterfaces: NetworkInterfaces = osNetworkInterfaces,
  fail: (problem: string) => never,
): string {
  if (value === TAILSCALE_HOST) {
    for (const addresses of Object.values(networkInterfaces())) {
      const found = addresses?.find(
        (entry) => !entry.internal && isIpv4(entry.family) && isTailscaleAddress(entry.address),
      );
      if (found !== undefined) return found.address;
    }
    return fail(
      '"host" is "tailscale" but this machine has no Tailscale address; run `tailscale up`',
    );
  }
  if (typeof value === 'string' && (LOOPBACK_HOSTS.includes(value) || isTailscaleAddress(value))) {
    return value;
  }
  return fail(
    `"host" must be a loopback address, a Tailscale address, or "${TAILSCALE_HOST}" (loopback: ${LOOPBACK_HOSTS.join(', ')})`,
  );
}

function isIpv4(family: string | number): boolean {
  return family === 'IPv4' || family === 4;
}

async function resolveProjects(
  value: unknown,
  fail: (problem: string) => never,
): Promise<string[]> {
  if (!Array.isArray(value) || value.length === 0) {
    return fail('"projects" must be a non-empty array of absolute directory paths');
  }
  const resolved: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !isAbsolute(entry)) {
      return fail(`project ${JSON.stringify(entry)} must be an absolute path`);
    }
    let real: string;
    try {
      real = await realpath(entry);
    } catch {
      return fail(`project ${entry} does not exist`);
    }
    if (!(await stat(real)).isDirectory()) return fail(`project ${entry} is not a directory`);
    if (!resolved.includes(real)) resolved.push(real);
  }
  return resolved;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
