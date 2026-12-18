/**
 * `pnpm --filter @pirc/bridge ws-request [--url URL] [--until-settled] REQUEST_JSON`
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
import { parseArgs } from 'node:util';
import { isServerMessage, parseClientRequest, type ClientRequest } from '@pirc/protocol';
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT } from '../config/bridge-config.js';
import { createLogger, type Logger } from '../logging/logger.js';

const USAGE = 'usage: ws-request [--url URL] [--until-settled] REQUEST_JSON';
const DEFAULT_URL = `ws://${DEFAULT_BRIDGE_HOST}:${DEFAULT_BRIDGE_PORT}`;

/** Parsed command line of ws-request. */
interface WsRequestArgs {
  readonly url: string;
  readonly untilSettled: boolean;
  readonly request: ClientRequest;
}

/**
 * Parses `argv` (without the node and script entries).
 *
 * @returns The arguments, or the reason they do not form a valid invocation.
 */
function parseWsRequestArgs(argv: readonly string[]): WsRequestArgs | { readonly invalid: string } {
  let values: { url?: string; 'until-settled'?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: { url: { type: 'string' }, 'until-settled': { type: 'boolean' } },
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
  return { url: values.url ?? DEFAULT_URL, untilSettled, request: parsed.request };
}

/** Sends the request, prints frames until done, and resolves with the exit code. */
function exchange(args: WsRequestArgs, logger: Logger): Promise<number> {
  const { request } = args;
  const sessionId = request.type === 'pi_command' ? request.sessionId : undefined;
  return new Promise((resolve) => {
    const socket = new WebSocket(args.url);
    let done = false;
    const finish = (code: number): void => {
      if (done) return;
      done = true;
      resolve(code);
      socket.close();
    };
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify(request));
    });
    socket.addEventListener('error', () => {
      if (done) return;
      logger.error({ url: args.url }, 'ws-request failed: cannot reach the bridge');
      finish(1);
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
  return exchange(args, logger);
}

process.exitCode = await main(process.argv.slice(2));
