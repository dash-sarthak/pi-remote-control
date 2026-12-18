import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

/** Interface the bridge listens on unless the config names another. */
export const DEFAULT_BRIDGE_HOST = '127.0.0.1';

/** Port the bridge listens on unless the config names another. */
export const DEFAULT_BRIDGE_PORT = 7778;

/**
 * Hosts the bridge may bind to. Until pairing tokens exist (PLAN.md Phase 4)
 * the socket is unauthenticated, so it must not be reachable from other machines.
 */
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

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
  readonly host: string;
  /** TCP port; `0` picks a free one (the chosen port is logged). */
  readonly port: number;
  readonly pi: {
    /** Executable for session processes. */
    readonly command: string;
    /** Extra arguments after the bridge's own flags, for example `--provider`. */
    readonly args: readonly string[];
  };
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
 * `{ "projects": [abs dir, …], "host"?: loopback host, "port"?: 0–65535,
 *    "pi"?: { "command"?: string, "args"?: string[] } }`.
 * The pi command defaults to `PIRC_PI_COMMAND`, then `pi`.
 *
 * @param path - Config file to read.
 * @param env - Environment consulted for `PIRC_PI_COMMAND`.
 * @throws {BridgeConfigError} When the file cannot be read or any field is invalid.
 */
export async function loadBridgeConfig(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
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

  const host = raw.host ?? DEFAULT_BRIDGE_HOST;
  if (typeof host !== 'string' || !LOOPBACK_HOSTS.includes(host)) {
    return fail(
      `"host" must be a loopback address (${LOOPBACK_HOSTS.join(', ')}) until pairing exists`,
    );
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

  return { projects, host, port, pi: { command, args } };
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
