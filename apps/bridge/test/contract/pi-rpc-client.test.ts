import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createLogger, type Logger } from '../../src/logging/logger.js';
import {
  PiRpcClient,
  PiRpcCommandError,
  PiRpcExitedError,
  PiRpcStartError,
  PiRpcTimeoutError,
} from '../../src/pi-rpc/client.js';
import type { RpcEvent } from '../../src/pi-rpc/records.js';
import { runPrompt } from '../../src/pi-rpc/prompt-run.js';
import {
  createIsolatedPiHome,
  ISOLATION_FLAGS,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';
import { assertMatches, matches, rejectionOf } from '../support/match.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
} from '../support/scripted-model-server.js';
import { untilEqual, untilTrue } from '../support/wait.js';

/** Log lines written by the client under test, parsed from JSON. */
let logLines: Record<string, unknown>[];
let logger: Logger;
let home: IsolatedPiHome | undefined;
let model: ScriptedModelServer | undefined;
let client: PiRpcClient | undefined;

beforeEach(() => {
  logLines = [];
  logger = createLogger({
    component: 'test',
    level: 'debug',
    write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>),
  });
});

afterEach(async () => {
  await client?.close();
  await model?.close();
  await home?.dispose();
  client = undefined;
  model = undefined;
  home = undefined;
});

/** Starts the pinned pi CLI in RPC mode with no access to the developer's pi configuration. */
async function startRealPi(replyChunks?: readonly string[]): Promise<PiRpcClient> {
  const modelArgs: string[] = [];
  if (replyChunks !== undefined) {
    model = await startScriptedModelServer(replyChunks);
    modelArgs.push('--provider', SCRIPTED_PROVIDER, '--model', SCRIPTED_MODEL);
  }
  home = await createIsolatedPiHome(model?.baseUrl);
  client = await PiRpcClient.start({
    command: PINNED_PI_BIN,
    args: ['--mode', 'rpc', ...ISOLATION_FLAGS, ...modelArgs],
    cwd: home.workspaceDir,
    env: home.env,
    logger,
  });
  return client;
}

/** Starts a Node child that runs `script`, standing in for a misbehaving pi. */
async function startFakePi(script: string, requestTimeoutMs?: number): Promise<PiRpcClient> {
  client = await PiRpcClient.start({
    command: process.execPath,
    args: ['-e', script],
    logger,
    closeGraceMs: 100,
    ...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }),
  });
  return client;
}

/** Whether the client logged a line carrying every property of `expected`. */
function logged(expected: Record<string, unknown>): boolean {
  return logLines.some((line) => matches(line, expected));
}

describe('Given a real pi process in RPC mode', () => {
  it('when the bridge asks for state, then it receives the session state', async () => {
    const pi = await startRealPi();
    const response = await pi.request({ type: 'get_state' });
    assertMatches(response, { type: 'response', command: 'get_state', success: true });
    const data = (
      response as { data?: { isStreaming?: unknown; messageCount?: unknown; sessionId?: unknown } }
    ).data;
    assert.deepEqual(
      { isStreaming: data?.isStreaming, messageCount: data?.messageCount },
      { isStreaming: false, messageCount: 0 },
    );
    assert.equal(typeof data?.sessionId, 'string');
  });

  it('when a command names its id and has no deadline, then its events carry that id and it may outlast the default deadline', async () => {
    const pi = await startFakePi(
      `process.stdin.once('data', (line) => {
        const { id } = JSON.parse(line);
        console.log(JSON.stringify({ type: 'bash_execution_update', id, delta: 'x' }));
        setTimeout(() => console.log(JSON.stringify({ type: 'response', id, command: 'bash', success: true })), 200);
        process.stdin.on('end', () => process.exit());
      });`,
      50,
    );
    const ids: unknown[] = [];
    pi.onEvent((event) => ids.push(event.id));
    const response = await pi.request(
      { type: 'bash', command: 'sleep' },
      { id: 'mine', timeoutMs: null },
    );
    assert.equal(response.id, 'mine');
    assert.deepEqual(ids, ['mine']);
  });

  it('when several commands are in flight, then each caller receives its own response', async () => {
    const pi = await startRealPi();
    const [state, commands, stats] = await Promise.all([
      pi.request({ type: 'get_state' }),
      pi.request({ type: 'get_commands' }),
      pi.request({ type: 'get_session_stats' }),
    ]);
    assert.deepEqual(
      [state.command, commands.command, stats.command],
      ['get_state', 'get_commands', 'get_session_stats'],
    );
  });

  it('when pi rejects a command, then the request fails with pi’s error message', async () => {
    const pi = await startRealPi();
    const error = await rejectionOf(pi.request({ type: 'no_such_command' }));
    assert.ok(error instanceof PiRpcCommandError, `a PiRpcCommandError, not ${String(error)}`);
    assert.ok(error.message.includes('Unknown command: no_such_command'), error.message);
  });

  it('when a prompt runs, then text deltas stream in order and the settled text is the assistant’s full reply', async () => {
    const pi = await startRealPi(['Hello', ', ', 'phone\u2028!']);
    const deltas: string[] = [];
    const result = await runPrompt(pi, 'Say hello', { onTextDelta: (delta) => deltas.push(delta) });
    assert.deepEqual(deltas, ['Hello', ', ', 'phone\u2028!']);
    assert.deepEqual(result, {
      disposition: 'started',
      text: 'Hello, phone\u2028!',
      aborted: false,
      errorMessage: undefined,
    });
    assert.equal(model?.requestCount(), 1);
  });

  it('when a prompt runs, then subscribed listeners see the run lifecycle events in order', async () => {
    const pi = await startRealPi(['ok']);
    const lifecycle: string[] = [];
    const unsubscribe = pi.onEvent((event: RpcEvent) => {
      if (['agent_start', 'agent_end', 'agent_settled'].includes(event.type))
        lifecycle.push(event.type);
    });
    await runPrompt(pi, 'go');
    unsubscribe();
    assert.deepEqual(lifecycle, ['agent_start', 'agent_end', 'agent_settled']);
  });

  it('when the bridge closes the client, then pi exits cleanly with code 0', async () => {
    const pi = await startRealPi();
    await pi.request({ type: 'get_state' });
    assert.deepEqual(await pi.close(), { code: 0, signal: null });
  });

  it('when pi is killed, then later requests fail with an exit error naming the signal', async () => {
    const pi = await startRealPi();
    process.kill(pi.pid, 'SIGKILL');
    assert.deepEqual(await pi.exited, { code: null, signal: 'SIGKILL' });
    await assert.rejects(pi.request({ type: 'get_state' }), PiRpcExitedError);
    assert.ok(
      logged({ level: 'warn', msg: 'pi process exited', signal: 'SIGKILL' }),
      'the exit is logged with its signal',
    );
  });
});

describe('Given a pi executable that cannot be started', () => {
  it('when the bridge starts it, then start fails with an error naming the command', async () => {
    const start = PiRpcClient.start({ command: '/nonexistent/pi', args: [], logger });
    const error = await rejectionOf(start);
    assert.ok(error instanceof PiRpcStartError, `a PiRpcStartError, not ${String(error)}`);
    assert.ok(error.message.includes('/nonexistent/pi'), error.message);
  });
});

describe('Given a pi process that misbehaves', () => {
  it('when it never answers, then the request times out instead of hanging', async () => {
    const pi = await startFakePi('setInterval(() => {}, 1000)', 200);
    const error = await rejectionOf(pi.request({ type: 'get_state' }));
    assert.ok(error instanceof PiRpcTimeoutError, `a PiRpcTimeoutError, not ${String(error)}`);
    assert.ok(error.message.includes('get_state'), error.message);
  });

  it('when it exits with a request in flight, then that request fails with the exit code', async () => {
    const pi = await startFakePi("process.stdin.once('data', () => process.exit(3))");
    await assert.rejects(pi.request({ type: 'get_state' }), /exited with code 3/);
  });

  it('when it exits while a command too large for the pipe is still being written, then that request fails with the exit code', async () => {
    const pi = await startFakePi('setTimeout(() => process.exit(4), 200)');
    const large = { type: 'prompt', message: 'x'.repeat(8 * 1024 * 1024) };
    await assert.rejects(pi.request(large), /exited with code 4/);
  });

  it('when it writes a non-JSON line, then the bridge logs a protocol error and keeps serving', async () => {
    const script = [
      "process.stdout.write('garbage\\n');",
      "process.stdin.on('data', (chunk) => {",
      '  const { id } = JSON.parse(String(chunk));',
      "  process.stdout.write(JSON.stringify({ id, type: 'response', command: 'get_state', success: true, data: {} }) + '\\r\\n');",
      '});',
    ].join('\n');
    const pi = await startFakePi(script);
    assertMatches(await pi.request({ type: 'get_state' }), { success: true });
    assert.ok(
      logged({ level: 'error', msg: 'pi wrote a malformed RPC record', line: 'garbage' }),
      'the malformed record is logged',
    );
  });

  it('when it writes diagnostics to stderr, then they are logged and never parsed as protocol', async () => {
    const pi = await startFakePi(
      "console.error('diagnostic from pi'); setInterval(() => {}, 1000)",
    );
    await untilTrue(
      () => logLines.some((line) => line.stderr === 'diagnostic from pi'),
      "pi's diagnostic to be logged",
    );
    await pi.close();
  });
});

describe('Given a record that expects no response', () => {
  it('when it is sent, then pi receives exactly that record on one line, without an id', async () => {
    const echo = [
      "let buffer = '';",
      "process.stdin.on('data', (chunk) => {",
      '  buffer += chunk;',
      "  const end = buffer.indexOf('\\n');",
      '  if (end < 0) return;',
      "  process.stdout.write(JSON.stringify({ type: 'echo', line: buffer.slice(0, end) }) + '\\n');",
      '});',
    ].join('\n');
    const pi = await startFakePi(echo);
    const events: RpcEvent[] = [];
    pi.onEvent((event) => events.push(event));
    await pi.send({ type: 'extension_ui_response', id: 'dialog-1', cancelled: true });
    await untilEqual(() => events.length, 1);
    assert.deepEqual(events, [
      { type: 'echo', line: '{"type":"extension_ui_response","id":"dialog-1","cancelled":true}' },
    ]);
  });

  it('when pi has exited, then sending fails with PiRpcExitedError', async () => {
    const pi = await startFakePi('process.exit(0)');
    await pi.exited;
    await assert.rejects(
      pi.send({ type: 'extension_ui_response', id: 'x', cancelled: true }),
      PiRpcExitedError,
    );
  });
});
