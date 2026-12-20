/**
 * `pnpm --filter @pirc/bridge ws-request [--url URL] [--state-dir DIR] [--until-settled] REQUEST_JSON`
 *
 * Pairs itself on first use: it issues a code in the bridge's state dir
 * (`--state-dir`, default as the bridge's), redeems it through `POST /pair`,
 * and keeps its secret in `<state dir>/ws-request.secret` (0600). Delete that
 * file to pair it again after `pair --revoke`.
 *
 * Sends one protocol request to a running bridge, standing in for the phone
 * until the app speaks the protocol. Prints every frame the bridge sends to
 * stdout, one JSON object per line, and exits once the response arrives. With
 * `--until-settled` (for a `pi_command` prompt) it keeps printing that
 * session's frames until pi reports `agent_settled`. The request's `id`
 * defaults to `ws-request`. Structured logs go to stderr. See RUNBOOK.md.
 *
 * Exit codes: 0 success, 1 the request failed or the bridge could not be reached, 2 bad usage.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  AUTH_CHECK_PATH,
  authorizationHeader,
  isPairResponse,
  isServerMessage,
  PAIR_PATH,
  parseClientRequest,
  type ClientRequest,
} from '@pirc/protocol';
import {
  DEFAULT_BRIDGE_HOST,
  DEFAULT_BRIDGE_PORT,
  defaultStateDir,
} from '../config/bridge-config.js';
import { createLogger, type Logger } from '../logging/logger.js';
import { openNodeWebSocket } from '../net/node-websocket.js';
import { PairingStore } from '../pairing/pairing-store.js';

const USAGE = 'usage: ws-request [--url URL] [--state-dir DIR] [--until-settled] REQUEST_JSON';
const DEFAULT_URL = `ws://${DEFAULT_BRIDGE_HOST}:${DEFAULT_BRIDGE_PORT}`;

/** Parsed command line of ws-request. */
interface WsRequestArgs {
  readonly url: string;
  /** The bridge's state dir; holds the pairing files and `ws-request.secret`. */
  readonly stateDir: string;
  readonly untilSettled: boolean;
  readonly request: ClientRequest;
}

/**
 * Parses `argv` (without the node and script entries).
 *
 * @returns The arguments, or the reason they do not form a valid invocation.
 */
function parseWsRequestArgs(argv: readonly string[]): WsRequestArgs | { readonly invalid: string } {
  let values: { url?: string; 'state-dir'?: string; 'until-settled'?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        url: { type: 'string' },
        'state-dir': { type: 'string' },
        'until-settled': { type: 'boolean' },
      },
    }));
  } catch (error) {
    return { invalid: (error as Error).message };
  }
  if (positionals.length !== 1 || positionals[0] === undefined) {
    return { invalid: 'give exactly one request as JSON' };
  }
  let value: unknown;
  try {
    value = JSON.parse(positionals[0]);
  } catch (error) {
    return { invalid: `request is not valid JSON (${(error as Error).message})` };
  }
  const withId =
    typeof value === 'object' && value !== null && !('id' in value)
      ? { ...value, id: 'ws-request' }
      : value;
  const parsed = parseClientRequest(withId);
  if (!parsed.ok) return { invalid: parsed.reason };
  const untilSettled = values['until-settled'] === true;
  if (untilSettled && parsed.request.type !== 'pi_command') {
    return { invalid: '--until-settled needs a pi_command request' };
  }
  return {
    url: values.url ?? DEFAULT_URL,
    stateDir: values['state-dir'] ?? defaultStateDir(process.env),
    untilSettled,
    request: parsed.request,
  };
}

/** Base of the bridge's pairing endpoints, from its URL: `ws://` → `http://`, `wss://` → `https://`. */
function httpBase(url: string): string {
  return url.replace(/^ws(s?):/, 'http$1:');
}

/**
 * Returns ws-request's paired secret, pairing it first when it has none.
 *
 * @returns The secret, or `undefined` after logging why pairing failed.
 */
async function ensureSecret(args: WsRequestArgs, logger: Logger): Promise<string | undefined> {
  const secretFile = join(args.stateDir, 'ws-request.secret');
  try {
    return (await readFile(secretFile, 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const { code } = await new PairingStore({ stateDir: args.stateDir }).issueCode();
  const secret = randomBytes(32).toString('hex');
  let answer: unknown;
  try {
    const response = await fetch(`${httpBase(args.url)}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, secret, name: `ws-request (${hostname()})` }),
    });
    answer = await response.json();
  } catch {
    logger.error({ url: args.url }, 'ws-request failed: cannot reach the bridge');
    return undefined;
  }
  if (!isPairResponse(answer) || !answer.ok) {
    logger.error(
      { answer, stateDir: args.stateDir },
      "ws-request failed: pairing was refused (is --state-dir the bridge's state dir?)",
    );
    return undefined;
  }
  await mkdir(args.stateDir, { recursive: true, mode: 0o700 });
  await writeFile(secretFile, `${secret}\n`, { mode: 0o600 });
  logger.info({ clientId: answer.clientId, secretFile }, 'ws-request paired with the bridge');
  return secret;
}

/** Logs why a connection was refused: unpaired (the bridge answers 401) or unreachable. */
async function explainRefusal(args: WsRequestArgs, secret: string, logger: Logger): Promise<void> {
  let status: number | undefined;
  try {
    const response = await fetch(`${httpBase(args.url)}${AUTH_CHECK_PATH}`, {
      headers: { authorization: authorizationHeader(secret) },
    });
    status = response.status;
  } catch {
    status = undefined;
  }
  if (status === 401) {
    const secretFile = join(args.stateDir, 'ws-request.secret');
    logger.error(
      { secretFile },
      `ws-request is not paired with this bridge; delete ${secretFile} to pair it again`,
    );
  } else {
    logger.error({ url: args.url }, 'ws-request failed: cannot reach the bridge');
  }
}

/** Sends the request, prints frames until done, and resolves with the exit code. */
function exchange(args: WsRequestArgs, secret: string, logger: Logger): Promise<number> {
  const { request } = args;
  const sessionId = request.type === 'pi_command' ? request.sessionId : undefined;
  return new Promise((resolve) => {
    const socket = openNodeWebSocket(args.url, { authorization: authorizationHeader(secret) });
    let opened = false;
    let done = false;
    const finish = (code: number): void => {
      if (done) return;
      done = true;
      resolve(code);
      socket.close();
    };
    socket.addEventListener('open', () => {
      opened = true;
      socket.send(JSON.stringify(request));
    });
    socket.addEventListener('error', () => {
      if (done) return;
      if (opened) {
        logger.error({ url: args.url }, 'ws-request failed: the connection broke');
        finish(1);
        return;
      }
      done = true;
      void explainRefusal(args, secret, logger).then(() => {
        resolve(1);
      });
    });
    socket.addEventListener('close', (event) => {
      if (!done)
        logger.error({ code: event.code }, 'ws-request failed: the bridge closed the socket');
      finish(1);
    });
    socket.addEventListener('message', (event) => {
      const text = String(event.data);
      const frame: unknown = JSON.parse(text);
      if (!isServerMessage(frame)) {
        logger.error({ frame: text }, 'ws-request failed: the bridge sent an invalid frame');
        finish(1);
        return;
      }
      if (sessionId !== undefined && 'sessionId' in frame && frame.sessionId !== sessionId) return;
      process.stdout.write(`${JSON.stringify(frame)}\n`);
      if (frame.type === 'response' && frame.id === request.id) {
        if (!frame.ok) finish(1);
        else if (!args.untilSettled || startedNoRun(frame.result)) finish(0);
      } else if (
        args.untilSettled &&
        frame.type === 'event' &&
        frame.event.type === 'agent_settled'
      ) {
        finish(0);
      } else if (args.untilSettled && frame.type === 'session_closed') {
        logger.error({ reason: frame.reason }, 'ws-request failed: the session stopped');
        finish(1);
      }
    });
  });
}

/** True when a pi_command result says pi started no run, so no `agent_settled` will follow. */
function startedNoRun(result: unknown): boolean {
  const data = (result as { data?: { disposition?: unknown } } | null)?.data;
  return data?.disposition !== 'started';
}

/** Runs ws-request and returns the process exit code. */
async function main(argv: readonly string[]): Promise<number> {
  const logger = createLogger({ component: 'ws-request' });
  const args = parseWsRequestArgs(argv);
  if ('invalid' in args) {
    logger.error({ argv, reason: args.invalid }, USAGE);
    return 2;
  }
  const secret = await ensureSecret(args, logger);
  if (secret === undefined) return 1;
  return exchange(args, secret, logger);
}

process.exitCode = await main(process.argv.slice(2));
