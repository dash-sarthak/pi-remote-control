import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  HISTORY_IMAGE_MAX_EDGE,
  PROTOCOL_VERSION,
  type PiCommand,
  type PiEvent,
  type ServerMessage,
  type SessionSummary,
} from '@pirc/protocol';
import photon from '@silvia-odwyer/photon-node';
import { type Logger } from '../../src/logging/logger.js';
import { PairingStore } from '../../src/pairing/pairing-store.js';
import { BridgeServer } from '../../src/server/bridge-server.js';
import { LIVE_OUTPUT_LIMIT, SessionRegistry } from '../../src/sessions/session-registry.js';
import {
  createIsolatedPiHome,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
  type ScriptedTurn,
} from '../support/scripted-model-server.js';
import { pngOf } from '../support/images.js';
import {
  connectBridge,
  type BridgeTestClient,
  type ResponseMessage,
} from '../support/bridge-test-client.js';
import { testLogger } from '../support/log.js';
import { assertMatches, matches } from '../support/match.js';
import { pairTestClient } from '../support/pairing.js';

const REPLY = ['Hello ', 'from ', 'pi.'];

/** pi flags for bridge sessions: isolated from the developer's machine, but sessions persist. */
const SESSION_PI_ARGS = [
  ...SESSION_ISOLATION_FLAGS,
  '--provider',
  SCRIPTED_PROVIDER,
  '--model',
  SCRIPTED_MODEL,
];

let root: string;
let projectA: string;
let projectB: string;
let model: ScriptedModelServer | undefined;
let home: IsolatedPiHome | undefined;
let registry: SessionRegistry | undefined;
let server: BridgeServer | undefined;
let pairing: PairingStore | undefined;
let phoneSecret: string;
let clients: BridgeTestClient[];
let logLines: Record<string, unknown>[];
let logger: Logger;

// One bridge for the file (issue #69). Most cases share the scripted bridge
// and reset it between cases; the two that must run a different pi restart
// the fixture, since the registry fixes pi's command when it is built.
before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-bridge-')));
  projectA = join(root, 'project-a');
  projectB = join(root, 'project-b');
  await mkdir(projectA);
  await mkdir(projectB);
  clients = [];
  logLines = [];
  logger = testLogger((line) => logLines.push(line));
  await startScriptedBridge(REPLY);
});

after(async () => {
  for (const client of clients) await client.close();
  await server?.close();
  await registry?.closeAll();
  await model?.close();
  await home?.dispose();
  await rm(root, { recursive: true, force: true });
});

afterEach(async () => {
  for (const client of clients) await client.close();
  clients = [];
  await resetBridge();
});

/** Brings the shared bridge back to a clean state: no session live or stored, one paired phone, an empty log. */
async function resetBridge(): Promise<void> {
  await registry?.closeAll();
  const agentDir = home?.env.PI_CODING_AGENT_DIR;
  if (agentDir !== undefined)
    await rm(join(agentDir, 'sessions'), { recursive: true, force: true });
  if (pairing !== undefined) {
    for (const client of await pairing.listClients()) await pairing.revoke(client.id);
    phoneSecret = await pairTestClient(pairing);
  }
  logLines = [];
}

/** Whether the running bridge's sessions run the pinned pi against the scripted model (the fake-pi cases replace it). */
let runningScriptedPi = false;

/** The shared bridge, clean, with the model answering `script` on its next request. */
async function startScriptedBridge(
  script: readonly string[] | { readonly turns: readonly ScriptedTurn[] },
): Promise<void> {
  if (model === undefined) model = await startScriptedModelServer(script);
  else model.reset(script);
  home ??= await createIsolatedPiHome(model.baseUrl);
  if (!runningScriptedPi) {
    await stopBridge();
    await startBridgeWith(PINNED_PI_BIN, SESSION_PI_ARGS, home.env);
    runningScriptedPi = true;
    return;
  }
  await resetBridge();
}

/** Starts the bridge with the model answering `script`, as the first describe blocks need it. */
async function startBridge(): Promise<void> {
  await startScriptedBridge(REPLY);
}

async function startBridgeWith(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  registry = new SessionRegistry({
    projects: [projectA, projectB],
    pi: { command, args },
    env,
    logger,
    closeGraceMs: 1_000,
  });
  pairing = new PairingStore({ stateDir: join(root, 'state', `pairing-${String(Date.now())}`) });
  phoneSecret = await pairTestClient(pairing);
  server = await BridgeServer.start({ host: '127.0.0.1', port: 0, registry, pairing, logger });
}

async function stopBridge(): Promise<void> {
  await server?.close();
  await registry?.closeAll();
  server = undefined;
  registry = undefined;
}

/**
 * Replaces the running bridge with one whose sessions run `command`: for the
 * cases whose pi cannot run or crashes, which the shared bridge cannot do.
 */
async function restartBridgeWith(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await stopBridge();
  await startBridgeWith(command, args, env);
  runningScriptedPi = false;
}

async function connect(): Promise<BridgeTestClient> {
  if (server === undefined) throw new Error('start the bridge first');
  const client = await connectBridge(server.url, phoneSecret);
  clients.push(client);
  return client;
}

/** Returns the result of a response that must have succeeded. */
function resultOf(response: ResponseMessage): Record<string, unknown> {
  if (!response.ok) throw new Error(`request failed: ${JSON.stringify(response.error)}`);
  return response.result as Record<string, unknown>;
}

/** Returns the error code of a response that must have failed. */
function errorOf(response: ResponseMessage): { code: string; message: string } {
  if (response.ok) throw new Error(`request unexpectedly succeeded: ${JSON.stringify(response)}`);
  return response.error;
}

/** Whether the bridge logged a line carrying every property of `expected`. */
function logged(expected: Record<string, unknown>): boolean {
  return logLines.some((line) => matches(line, expected));
}

async function createSession(client: BridgeTestClient, cwd: string): Promise<SessionSummary> {
  return resultOf(await client.request({ type: 'create_session', cwd })).session as SessionSummary;
}

async function listSessions(client: BridgeTestClient, cwd: string): Promise<SessionSummary[]> {
  return resultOf(await client.request({ type: 'list_sessions', cwd }))
    .sessions as SessionSummary[];
}

/** Prompts a live session and waits for pi to settle; returns the session's text deltas. */
async function promptAndSettle(
  client: BridgeTestClient,
  sessionId: string,
  message: string,
  images: readonly { type: 'image'; data: string; mimeType: string }[] = [],
): Promise<string> {
  const before = client.messages.length;
  const command: PiCommand =
    images.length > 0 ? { type: 'prompt', message, images } : { type: 'prompt', message };
  const response = await client.request({ type: 'pi_command', sessionId, command });
  assert.deepEqual(resultOf(response), { data: { disposition: 'started' } });
  const isSettled = (frame: ServerMessage): boolean =>
    frame.type === 'event' && frame.sessionId === sessionId && frame.event.type === 'agent_settled';
  await client.waitFor((frame) => client.messages.indexOf(frame) >= before && isSettled(frame));
  return textDeltas(client.messages.slice(before), sessionId);
}

function textDeltas(frames: readonly ServerMessage[], sessionId: string): string {
  return frames
    .flatMap((frame) => {
      if (frame.type !== 'event' || frame.sessionId !== sessionId) return [];
      if (frame.event.type !== 'message_update') return [];
      const update = frame.event.assistantMessageEvent as { type?: string; delta?: string };
      return update.type === 'text_delta' && update.delta !== undefined ? [update.delta] : [];
    })
    .join('');
}

describe('Given a bridge with two allowlisted projects', () => {
  it('when a phone connects, then the first frame is hello with the protocol version', async () => {
    await startBridge();
    const client = await connect();
    assert.deepEqual(await client.waitFor(() => true), {
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
    });
  });

  it('when the phone lists projects, then both allowlisted projects are returned', async () => {
    await startBridge();
    const client = await connect();
    assert.deepEqual(resultOf(await client.request({ type: 'list_projects' })), {
      projects: [
        { cwd: projectA, name: basename(projectA) },
        { cwd: projectB, name: basename(projectB) },
      ],
    });
  });

  it('when the phone sends a heartbeat, then it is answered with an empty result and the socket stays usable', async () => {
    await startBridge();
    const client = await connect();
    assert.deepEqual(resultOf(await client.request({ type: 'heartbeat' })), {});
    assert.equal((await client.request({ type: 'list_projects' })).ok, true);
  });

  it('when the phone names a directory outside the allowlist, then listing and creating are refused', async () => {
    await startBridge();
    const client = await connect();
    const outside = join(root, 'elsewhere');
    assert.equal(
      errorOf(await client.request({ type: 'list_sessions', cwd: outside })).code,
      'project_not_allowed',
    );
    assert.equal(
      errorOf(await client.request({ type: 'create_session', cwd: outside })).code,
      'project_not_allowed',
    );
  });

  it('when a session is created, then it is live, listed, and answers pi commands under its id', async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    assertMatches(session, { cwd: projectA, title: 'New session', live: true });
    assert.ok(session.id.length > 0);

    assert.deepEqual(await listSessions(client, projectA), [session]);
    assert.deepEqual(await listSessions(client, projectB), []);

    const state = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_state' },
      }),
    );
    assertMatches(state.data, { sessionId: session.id, isStreaming: false });
  });

  it("when two sessions are prompted at once, then each one's events carry its own sessionId", async () => {
    await startBridge();
    const client = await connect();
    const [a, b] = await Promise.all([
      createSession(client, projectA),
      createSession(client, projectB),
    ]);
    const [textA, textB] = await Promise.all([
      promptAndSettle(client, a.id, 'First task\nwith details'),
      promptAndSettle(client, b.id, 'Second task'),
    ]);
    assert.equal(textA, REPLY.join(''));
    assert.equal(textB, REPLY.join(''));

    const [listedA] = await listSessions(client, projectA);
    assertMatches(listedA, { id: a.id, title: 'First task', live: true });
  });

  it('when a session is closed, then every phone is told, it stays stored, and pi commands are refused', async () => {
    await startBridge();
    const client = await connect();
    const watcher = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'Remember me');

    assert.deepEqual(
      resultOf(await client.request({ type: 'close_session', sessionId: session.id })),
      {},
    );
    const closed = { type: 'session_closed', sessionId: session.id, reason: 'closed' };
    assert.deepEqual(await client.waitFor((frame) => frame.type === 'session_closed'), closed);
    assert.deepEqual(await watcher.waitFor((frame) => frame.type === 'session_closed'), closed);

    const command = await client.request({
      type: 'pi_command',
      sessionId: session.id,
      command: { type: 'get_state' },
    });
    assert.equal(errorOf(command).code, 'session_not_live');
    assert.equal(
      errorOf(await client.request({ type: 'close_session', sessionId: session.id })).code,
      'session_not_live',
    );
    const listed = await listSessions(client, projectA);
    assert.equal(listed.length, 1);
    assertMatches(listed[0], { id: session.id, title: 'Remember me', live: false });
  });

  it('when a stored session is resumed, then it is live again with its earlier messages', async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'Remember me');
    await client.request({ type: 'close_session', sessionId: session.id });

    const resumed = resultOf(
      await client.request({ type: 'resume_session', sessionId: session.id }),
    );
    assertMatches(resumed.session, { id: session.id, title: 'Remember me', live: true });

    const again = resultOf(await client.request({ type: 'resume_session', sessionId: session.id }));
    assert.deepEqual(again.session, resumed.session);

    const messages = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_messages' },
      }),
    );
    assert.ok(JSON.stringify(messages.data).includes('Remember me'));
  });

  it('when a session id is unknown, then resuming it fails with session_not_found', async () => {
    await startBridge();
    const client = await connect();
    assert.equal(
      errorOf(await client.request({ type: 'resume_session', sessionId: 'no-such-session' })).code,
      'session_not_found',
    );
  });

  it('when the phone disconnects, then its sessions keep running and a new connection can drive them', async () => {
    await startBridge();
    const first = await connect();
    const session = await createSession(first, projectA);
    await first.close();

    const second = await connect();
    const listed = await listSessions(second, projectA);
    assert.equal(listed.length, 1);
    assertMatches(listed[0], { id: session.id, live: true });
    assert.equal(await promptAndSettle(second, session.id, 'Still there?'), REPLY.join(''));
  });

  it('when a pi command would switch the session behind the bridge, then it is refused', async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    for (const type of ['new_session', 'switch_session', 'fork', 'clone']) {
      const response = await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type },
      });
      assert.equal(errorOf(response).code, 'command_not_allowed');
    }
  });

  it("when pi rejects a command, then the response is pi_rejected with pi's reason", async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    const response = await client.request({
      type: 'pi_command',
      sessionId: session.id,
      command: { type: 'set_model', provider: 'nowhere', modelId: 'nothing' },
    });
    const error = errorOf(response);
    assert.equal(error.code, 'pi_rejected');
    assert.ok(error.message.includes('nothing'), error.message);
  });

  it('when a frame is not a valid request, then the phone gets invalid_request and the socket stays usable', async () => {
    await startBridge();
    const client = await connect();
    client.sendRaw('{ not json');
    const parseError = await client.waitFor(
      (frame) => frame.type === 'response' && frame.id === null,
    );
    assert.equal(errorOf(parseError as ResponseMessage).code, 'invalid_request');

    client.sendRaw(JSON.stringify({ type: 'reboot', id: 'x1' }));
    const unknown = await client.waitFor((frame) => frame.type === 'response' && frame.id === 'x1');
    const unknownError = errorOf(unknown as ResponseMessage);
    assert.equal(unknownError.code, 'invalid_request');
    assert.ok(unknownError.message.includes('reboot'), unknownError.message);

    assert.equal((await client.request({ type: 'list_projects' })).ok, true);
  });
});

/** The images of a transcript's messages of `role`, decoded to their size and type. */
function imagesOfRole(
  messages: unknown,
  role: string,
): { width: number; height: number; mimeType: string }[] {
  const list = messages as { role: string; content: unknown }[];
  return list
    .filter((message) => message.role === role && Array.isArray(message.content))
    .flatMap((message) => message.content as { type: string; data: string; mimeType: string }[])
    .filter((block) => block.type === 'image')
    .map((block) => {
      const image = photon.PhotonImage.new_from_byteslice(Buffer.from(block.data, 'base64'));
      const size = {
        width: image.get_width(),
        height: image.get_height(),
        mimeType: block.mimeType,
      };
      image.free();
      return size;
    });
}

describe('Given a phone that already holds part of a session', () => {
  it('when it asks for the history since its mark, then only the messages after the mark come back', async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'First');
    const whole = resultOf(await client.request({ type: 'get_history', sessionId: session.id }));
    const held = whole.count as number;
    assert.equal(whole.from, 0);
    assert.equal((whole.messages as unknown[]).length, held);
    const mark = { count: held, fingerprint: whole.fingerprint as string };

    const unchanged = resultOf(
      await client.request({ type: 'get_history', sessionId: session.id, since: mark }),
    );
    assert.deepEqual(unchanged, { ...mark, from: held, messages: [], runningCommands: [] });

    await promptAndSettle(client, session.id, 'Second');
    const grown = resultOf(
      await client.request({ type: 'get_history', sessionId: session.id, since: mark }),
    );
    assertMatches(grown, { from: held, count: held + 2 });
    assert.deepEqual(
      (grown.messages as { role: string }[]).map((message) => message.role),
      ['user', 'assistant'],
    );
    assert.ok(JSON.stringify(grown.messages).includes('Second'));
    assert.ok(
      logged({
        msg: 'history sent',
        sessionId: session.id,
        from: held,
        count: held + 2,
        sent: 2,
      }),
      'the history answer is logged',
    );
  });

  it('when its mark does not match what pi holds, then the whole history comes back', async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'First');
    const whole = resultOf(await client.request({ type: 'get_history', sessionId: session.id }));
    const answer = resultOf(
      await client.request({
        type: 'get_history',
        sessionId: session.id,
        since: { count: whole.count as number, fingerprint: 'not-what-pi-holds' },
      }),
    );
    assert.deepEqual(answer, { ...whole, from: 0 });
  });
});

describe('Given a session whose agent read a screenshot larger than a phone screen', () => {
  /** The model reads the screenshot first, then answers; the file is written for pi to read. */
  async function startScreenshotBridge(): Promise<void> {
    await startScriptedBridge({
      turns: [{ toolCall: { name: 'read', arguments: { path: 'shot.png' } } }, { text: ['Seen.'] }],
    });
    await writeFile(join(projectA, 'shot.png'), Buffer.from(pngOf(2000, 1000), 'base64'));
  }

  it('when the phone asks for its history, then the screenshot comes back scaled to the phone edge', async () => {
    await startScreenshotBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'Look at shot.png');

    const history = resultOf(await client.request({ type: 'get_history', sessionId: session.id }));
    assert.deepEqual(imagesOfRole(history.messages, 'toolResult'), [
      { width: HISTORY_IMAGE_MAX_EDGE, height: HISTORY_IMAGE_MAX_EDGE / 2, mimeType: 'image/jpeg' },
    ]);
    assert.ok(JSON.stringify(history.messages).includes('Look at shot.png'));
    assert.ok(JSON.stringify(history.messages).includes('Seen.'));

    const raw = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_messages' },
      }),
    ).data as { messages: unknown };
    assert.deepEqual(imagesOfRole(raw.messages, 'toolResult'), [
      { width: 2000, height: 1000, mimeType: 'image/png' },
    ]);
  });

  it('when the session is not live, then get_history fails with session_not_live', async () => {
    await startScreenshotBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    await client.request({ type: 'close_session', sessionId: session.id });
    assert.equal(
      errorOf(await client.request({ type: 'get_history', sessionId: session.id })).code,
      'session_not_live',
    );
  });
});

describe('Given a session where the user attached a photo larger than a phone screen', () => {
  const photo = { type: 'image', data: pngOf(2000, 1000), mimeType: 'image/png' } as const;

  it('when the phone asks for its history, then the photo comes back scaled to the phone edge', async () => {
    await startBridge();
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'What is in this photo?', [photo]);

    const history = resultOf(await client.request({ type: 'get_history', sessionId: session.id }));
    assert.deepEqual(imagesOfRole(history.messages, 'user'), [
      { width: HISTORY_IMAGE_MAX_EDGE, height: HISTORY_IMAGE_MAX_EDGE / 2, mimeType: 'image/jpeg' },
    ]);
    assert.ok(JSON.stringify(history.messages).includes('What is in this photo?'));

    const raw = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_messages' },
      }),
    ).data as { messages: unknown };
    assert.deepEqual(imagesOfRole(raw.messages, 'user'), [
      { width: 2000, height: 1000, mimeType: 'image/png' },
    ]);
  });
});

/** The events of one command the user ran, in the order they arrived. */
function commandEvents(client: BridgeTestClient, sessionId: string): PiEvent[] {
  return client.messages.flatMap((frame) =>
    frame.type === 'event' &&
    frame.sessionId === sessionId &&
    frame.event.type.startsWith('bash_execution_')
      ? [frame.event]
      : [],
  );
}

/** Waits for the session's first event of `type` and returns it. */
async function eventOf(
  client: BridgeTestClient,
  sessionId: string,
  type: string,
): Promise<PiEvent> {
  const frame = await client.waitFor(
    (each) => each.type === 'event' && each.sessionId === sessionId && each.event.type === type,
  );
  return (frame as Extract<ServerMessage, { type: 'event' }>).event;
}

describe('Given a user who runs a command of their own in a session', () => {
  it("when it finishes, then every phone heard its start, output and end, it ran in the project, and it is in the session's history", async () => {
    await startBridge();
    const client = await connect();
    const other = await connect();
    const { id } = await createSession(client, projectA);
    const answer = await client.request({ type: 'run_command', sessionId: id, command: 'pwd' });
    assert.deepEqual(resultOf(answer), {});
    for (const phone of [client, other]) {
      const end = await eventOf(phone, id, 'bash_execution_end');
      const events = commandEvents(phone, id);
      assert.deepEqual(
        events.map((event) => event.type),
        ['bash_execution_start', 'bash_execution_update', 'bash_execution_end'],
      );
      assertMatches(events[0], { command: 'pwd', excludeFromContext: false });
      assertMatches(events[1], { delta: `${projectA}\n` });
      assertMatches(end, { exitCode: 0, cancelled: false });
      assert.equal(String(end.output).trim(), projectA);
      assert.equal(new Set(events.map((event) => event.id)).size, 1);
    }
    const history = resultOf(await client.request({ type: 'get_history', sessionId: id }));
    assert.deepEqual(history.runningCommands, []);
    assertMatches((history.messages as unknown[]).at(-1), {
      role: 'bashExecution',
      command: 'pwd',
      exitCode: 0,
    });
  });

  it('when it is excluded, then the model gets the other commands with the next prompt but not that one', async () => {
    await startBridge();
    const client = await connect();
    const { id } = await createSession(client, projectA);
    for (const [command, excludeFromContext] of [
      ['echo shared-output', false],
      ['echo private-output', true],
    ] as const) {
      const ends = commandEvents(client, id).length;
      await client.request({ type: 'run_command', sessionId: id, command, excludeFromContext });
      await client.waitFor(() =>
        commandEvents(client, id)
          .slice(ends)
          .some((event) => event.type === 'bash_execution_end'),
      );
    }
    await promptAndSettle(client, id, 'What did I run?');
    const asked = JSON.stringify(model?.requestBodies());
    assert.ok(asked.includes('shared-output'));
    assert.ok(!asked.includes('private-output'));
  });

  it('when a phone asks for the history while it runs, then the command is listed as running with its output so far, until it is stopped', async () => {
    await startBridge();
    const client = await connect();
    const { id } = await createSession(client, projectA);
    const command = 'echo started; sleep 60';
    await client.request({ type: 'run_command', sessionId: id, command });
    const { id: commandId } = await eventOf(client, id, 'bash_execution_update');
    const during = resultOf(await client.request({ type: 'get_history', sessionId: id }));
    assert.deepEqual(during.runningCommands, [
      { id: commandId, command, excludeFromContext: false, output: 'started\n' },
    ]);
    await client.request({
      type: 'pi_command',
      sessionId: id,
      command: { type: 'abort_bash' },
    });
    assertMatches(await eventOf(client, id, 'bash_execution_end'), {
      id: commandId,
      cancelled: true,
    });
    const after = resultOf(await client.request({ type: 'get_history', sessionId: id }));
    assert.deepEqual(after.runningCommands, []);
    assertMatches((after.messages as unknown[]).at(-1), { command, cancelled: true });
  });

  it('when it prints more than the live limit, then the phone hears the limit and gets the end of the output with the end event', async () => {
    await startBridge();
    const client = await connect();
    const { id } = await createSession(client, projectA);
    const command = `head -c ${String(LIVE_OUTPUT_LIMIT * 2)} /dev/zero | tr '\\0' x; echo; echo last-line`;
    await client.request({ type: 'run_command', sessionId: id, command });
    const end = await eventOf(client, id, 'bash_execution_end');
    const heard = commandEvents(client, id)
      .filter((event) => event.type === 'bash_execution_update')
      .reduce((sum, event) => sum + String(event.delta).length, 0);
    assert.equal(heard, LIVE_OUTPUT_LIMIT);
    assert.ok(String(end.output).trimEnd().endsWith('last-line'));
  });

  it('when the session is closed under it, then the phone hears the command end before the session does', async () => {
    await startBridge();
    const client = await connect();
    const { id } = await createSession(client, projectA);
    await client.request({ type: 'run_command', sessionId: id, command: 'echo hi; sleep 60' });
    await eventOf(client, id, 'bash_execution_update');
    await client.request({ type: 'close_session', sessionId: id });
    const closed = await client.waitFor((frame) => frame.type === 'session_closed');
    const end = await client.waitFor(
      (frame) => frame.type === 'event' && frame.event.type === 'bash_execution_end',
    );
    assert.ok(client.messages.indexOf(end) < client.messages.indexOf(closed));
  });

  it('when the session is not live, then run_command fails with session_not_live', async () => {
    await startBridge();
    const client = await connect();
    const { id } = await createSession(client, projectA);
    await client.request({ type: 'close_session', sessionId: id });
    const answer = await client.request({ type: 'run_command', sessionId: id, command: 'ls' });
    assert.equal(errorOf(answer).code, 'session_not_live');
  });
});

describe('Given a bridge whose pi cannot run', () => {
  it('when a session is created, then the response is pi_unavailable', async () => {
    // The shared bridge runs the pinned pi; this case needs one whose pi is missing.
    await restartBridgeWith(join(root, 'no-such-pi'), [], process.env);
    const client = await connect();
    const response = await client.request({ type: 'create_session', cwd: projectA });
    assert.equal(errorOf(response).code, 'pi_unavailable');
  });
});

describe('Given a pi process that crashes after starting', () => {
  it('when it exits on its own, then phones get session_closed "exited" and the session is no longer live', async () => {
    const fakePi = join(root, 'crashing-pi');
    await writeFile(
      fakePi,
      [
        '#!/usr/bin/env node',
        "let buffer = '';",
        "process.stdin.on('data', (chunk) => {",
        '  buffer += chunk;',
        '  let end;',
        "  while ((end = buffer.indexOf('\\n')) >= 0) {",
        '    const command = JSON.parse(buffer.slice(0, end));',
        '    buffer = buffer.slice(end + 1);',
        "    if (command.type !== 'get_state') process.exit(3);",
        "    const data = { sessionId: 'crash-1', sessionFile: '/nowhere/crash-1.jsonl' };",
        "    process.stdout.write(JSON.stringify({ id: command.id, type: 'response', command: 'get_state', success: true, data }) + '\\n');",
        '  }',
        '});',
      ].join('\n'),
    );
    await chmod(fakePi, 0o755);
    // The shared bridge runs the pinned pi; this case needs one that crashes.
    await restartBridgeWith(fakePi, [], process.env);
    const client = await connect();
    const session = await createSession(client, projectA);
    assert.equal(session.id, 'crash-1');

    const response = await client.request({
      type: 'pi_command',
      sessionId: 'crash-1',
      command: { type: 'prompt', message: 'crash now' },
    });
    assert.equal(errorOf(response).code, 'pi_unavailable');
    assert.deepEqual(await client.waitFor((frame) => frame.type === 'session_closed'), {
      type: 'session_closed',
      sessionId: 'crash-1',
      reason: 'exited',
    });
    assert.deepEqual(await listSessions(client, projectA), []);
  });
});
