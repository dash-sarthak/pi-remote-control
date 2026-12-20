import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  HISTORY_IMAGE_MAX_EDGE,
  PROTOCOL_VERSION,
  type ServerMessage,
  type SessionSummary,
} from '@pirc/protocol';
import photon from '@silvia-odwyer/photon-node';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger, type Logger } from '../src/logging/logger.js';
import { PairingStore } from '../src/pairing/pairing-store.js';
import { BridgeServer } from '../src/server/bridge-server.js';
import { SessionRegistry } from '../src/sessions/session-registry.js';
import {
  createIsolatedPiHome,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  type IsolatedPiHome,
} from './support/isolated-pi.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
  type ScriptedTurn,
} from './support/scripted-model-server.js';
import { pngOf } from './support/images.js';
import {
  connectBridge,
  type BridgeTestClient,
  type ResponseMessage,
} from './support/bridge-test-client.js';
import { pairTestClient } from './support/pairing.js';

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
let phoneSecret: string;
let clients: BridgeTestClient[];
let logLines: Record<string, unknown>[];
let logger: Logger;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-bridge-')));
  projectA = join(root, 'project-a');
  projectB = join(root, 'project-b');
  await mkdir(projectA);
  await mkdir(projectB);
  clients = [];
  logLines = [];
  logger = createLogger({
    component: 'test',
    level: 'debug',
    write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>),
  });
});

afterEach(async () => {
  for (const client of clients) await client.close();
  await server?.close();
  await registry?.closeAll();
  await model?.close();
  await home?.dispose();
  await rm(root, { recursive: true, force: true });
  server = undefined;
  registry = undefined;
  model = undefined;
  home = undefined;
});

/** Starts a bridge whose sessions run the pinned pi against the scripted model. */
async function startBridge(): Promise<void> {
  await startScriptedBridge(REPLY);
}

/** Starts a bridge whose sessions run the pinned pi against a model scripted with `script`. */
async function startScriptedBridge(
  script: readonly string[] | { readonly turns: readonly ScriptedTurn[] },
): Promise<void> {
  model = await startScriptedModelServer(script);
  home = await createIsolatedPiHome(model.baseUrl);
  await startBridgeWith(PINNED_PI_BIN, SESSION_PI_ARGS, home.env);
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
  const pairing = new PairingStore({ stateDir: join(root, 'state') });
  phoneSecret = await pairTestClient(pairing);
  server = await BridgeServer.start({ host: '127.0.0.1', port: 0, registry, pairing, logger });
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
): Promise<string> {
  const before = client.messages.length;
  const response = await client.request({
    type: 'pi_command',
    sessionId,
    command: { type: 'prompt', message },
  });
  expect(resultOf(response)).toEqual({ data: { disposition: 'started' } });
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
  beforeEach(startBridge);

  it('when a phone connects, then the first frame is hello with the protocol version', async () => {
    const client = await connect();
    await expect(client.waitFor(() => true)).resolves.toEqual({
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
    });
  });

  it('when the phone lists projects, then both allowlisted projects are returned', async () => {
    const client = await connect();
    expect(resultOf(await client.request({ type: 'list_projects' }))).toEqual({
      projects: [
        { cwd: projectA, name: basename(projectA) },
        { cwd: projectB, name: basename(projectB) },
      ],
    });
  });

  it('when the phone names a directory outside the allowlist, then listing and creating are refused', async () => {
    const client = await connect();
    const outside = join(root, 'elsewhere');
    expect(errorOf(await client.request({ type: 'list_sessions', cwd: outside })).code).toBe(
      'project_not_allowed',
    );
    expect(errorOf(await client.request({ type: 'create_session', cwd: outside })).code).toBe(
      'project_not_allowed',
    );
  });

  it('when a session is created, then it is live, listed, and answers pi commands under its id', async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    expect(session).toMatchObject({ cwd: projectA, title: 'New session', live: true });
    expect(session.id.length).toBeGreaterThan(0);

    expect(await listSessions(client, projectA)).toEqual([session]);
    expect(await listSessions(client, projectB)).toEqual([]);

    const state = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_state' },
      }),
    );
    expect(state.data).toMatchObject({ sessionId: session.id, isStreaming: false });
  });

  it("when two sessions are prompted at once, then each one's events carry its own sessionId", async () => {
    const client = await connect();
    const [a, b] = await Promise.all([
      createSession(client, projectA),
      createSession(client, projectB),
    ]);
    const [textA, textB] = await Promise.all([
      promptAndSettle(client, a.id, 'First task\nwith details'),
      promptAndSettle(client, b.id, 'Second task'),
    ]);
    expect(textA).toBe(REPLY.join(''));
    expect(textB).toBe(REPLY.join(''));

    const [listedA] = await listSessions(client, projectA);
    expect(listedA).toMatchObject({ id: a.id, title: 'First task', live: true });
  });

  it('when a session is closed, then every phone is told, it stays stored, and pi commands are refused', async () => {
    const client = await connect();
    const watcher = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'Remember me');

    expect(
      resultOf(await client.request({ type: 'close_session', sessionId: session.id })),
    ).toEqual({});
    const closed = { type: 'session_closed', sessionId: session.id, reason: 'closed' };
    await expect(client.waitFor((frame) => frame.type === 'session_closed')).resolves.toEqual(
      closed,
    );
    await expect(watcher.waitFor((frame) => frame.type === 'session_closed')).resolves.toEqual(
      closed,
    );

    const command = await client.request({
      type: 'pi_command',
      sessionId: session.id,
      command: { type: 'get_state' },
    });
    expect(errorOf(command).code).toBe('session_not_live');
    expect(
      errorOf(await client.request({ type: 'close_session', sessionId: session.id })).code,
    ).toBe('session_not_live');
    expect(await listSessions(client, projectA)).toMatchObject([
      { id: session.id, title: 'Remember me', live: false },
    ]);
  });

  it('when a stored session is resumed, then it is live again with its earlier messages', async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'Remember me');
    await client.request({ type: 'close_session', sessionId: session.id });

    const resumed = resultOf(
      await client.request({ type: 'resume_session', sessionId: session.id }),
    );
    expect(resumed.session).toMatchObject({ id: session.id, title: 'Remember me', live: true });

    const again = resultOf(await client.request({ type: 'resume_session', sessionId: session.id }));
    expect(again.session).toEqual(resumed.session);

    const messages = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_messages' },
      }),
    );
    expect(JSON.stringify(messages.data)).toContain('Remember me');
  });

  it('when a session id is unknown, then resuming it fails with session_not_found', async () => {
    const client = await connect();
    expect(
      errorOf(await client.request({ type: 'resume_session', sessionId: 'no-such-session' })).code,
    ).toBe('session_not_found');
  });

  it('when the phone disconnects, then its sessions keep running and a new connection can drive them', async () => {
    const first = await connect();
    const session = await createSession(first, projectA);
    await first.close();

    const second = await connect();
    expect(await listSessions(second, projectA)).toMatchObject([{ id: session.id, live: true }]);
    expect(await promptAndSettle(second, session.id, 'Still there?')).toBe(REPLY.join(''));
  });

  it('when a pi command would switch the session behind the bridge, then it is refused', async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    for (const type of ['new_session', 'switch_session', 'fork', 'clone']) {
      const response = await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type },
      });
      expect(errorOf(response).code).toBe('command_not_allowed');
    }
  });

  it("when pi rejects a command, then the response is pi_rejected with pi's reason", async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    const response = await client.request({
      type: 'pi_command',
      sessionId: session.id,
      command: { type: 'set_model', provider: 'nowhere', modelId: 'nothing' },
    });
    expect(errorOf(response)).toMatchObject({
      code: 'pi_rejected',
      message: expect.stringContaining('nothing') as string,
    });
  });

  it('when a frame is not a valid request, then the phone gets invalid_request and the socket stays usable', async () => {
    const client = await connect();
    client.sendRaw('{ not json');
    const parseError = await client.waitFor(
      (frame) => frame.type === 'response' && frame.id === null,
    );
    expect(errorOf(parseError as ResponseMessage).code).toBe('invalid_request');

    client.sendRaw(JSON.stringify({ type: 'reboot', id: 'x1' }));
    const unknown = await client.waitFor((frame) => frame.type === 'response' && frame.id === 'x1');
    expect(errorOf(unknown as ResponseMessage)).toMatchObject({
      code: 'invalid_request',
      message: expect.stringContaining('reboot') as string,
    });

    expect((await client.request({ type: 'list_projects' })).ok).toBe(true);
  });
});

/** The images of a transcript's tool results, decoded to their size and type. */
function toolImagesOf(messages: unknown): { width: number; height: number; mimeType: string }[] {
  const list = messages as { role: string; content: unknown }[];
  return list
    .filter((message) => message.role === 'toolResult' && Array.isArray(message.content))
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
  beforeEach(startBridge);

  it('when it asks for the history since its mark, then only the messages after the mark come back', async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'First');
    const whole = resultOf(await client.request({ type: 'get_history', sessionId: session.id }));
    const held = whole.count as number;
    expect(whole.from).toBe(0);
    expect(whole.messages).toHaveLength(held);
    const mark = { count: held, fingerprint: whole.fingerprint as string };

    const unchanged = resultOf(
      await client.request({ type: 'get_history', sessionId: session.id, since: mark }),
    );
    expect(unchanged).toEqual({ ...mark, from: held, messages: [] });

    await promptAndSettle(client, session.id, 'Second');
    const grown = resultOf(
      await client.request({ type: 'get_history', sessionId: session.id, since: mark }),
    );
    expect(grown).toMatchObject({ from: held, count: held + 2 });
    expect((grown.messages as { role: string }[]).map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(JSON.stringify(grown.messages)).toContain('Second');
    expect(logLines).toContainEqual(
      expect.objectContaining({
        msg: 'history sent',
        sessionId: session.id,
        from: held,
        count: held + 2,
        sent: 2,
      }),
    );
  });

  it('when its mark does not match what pi holds, then the whole history comes back', async () => {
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
    expect(answer).toEqual({ ...whole, from: 0 });
  });
});

describe('Given a session whose agent read a screenshot larger than a phone screen', () => {
  beforeEach(async () => {
    await startScriptedBridge({
      turns: [{ toolCall: { name: 'read', arguments: { path: 'shot.png' } } }, { text: ['Seen.'] }],
    });
    await writeFile(join(projectA, 'shot.png'), Buffer.from(pngOf(2000, 1000), 'base64'));
  });

  it('when the phone asks for its history, then the screenshot comes back scaled to the phone edge', async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    await promptAndSettle(client, session.id, 'Look at shot.png');

    const history = resultOf(await client.request({ type: 'get_history', sessionId: session.id }));
    expect(toolImagesOf(history.messages)).toEqual([
      { width: HISTORY_IMAGE_MAX_EDGE, height: HISTORY_IMAGE_MAX_EDGE / 2, mimeType: 'image/jpeg' },
    ]);
    expect(JSON.stringify(history.messages)).toContain('Look at shot.png');
    expect(JSON.stringify(history.messages)).toContain('Seen.');

    const raw = resultOf(
      await client.request({
        type: 'pi_command',
        sessionId: session.id,
        command: { type: 'get_messages' },
      }),
    ).data as { messages: unknown };
    expect(toolImagesOf(raw.messages)).toEqual([
      { width: 2000, height: 1000, mimeType: 'image/png' },
    ]);
  });

  it('when the session is not live, then get_history fails with session_not_live', async () => {
    const client = await connect();
    const session = await createSession(client, projectA);
    await client.request({ type: 'close_session', sessionId: session.id });
    expect(errorOf(await client.request({ type: 'get_history', sessionId: session.id })).code).toBe(
      'session_not_live',
    );
  });
});

describe('Given a bridge whose pi cannot run', () => {
  it('when a session is created, then the response is pi_unavailable', async () => {
    await startBridgeWith(join(root, 'no-such-pi'), [], process.env);
    const client = await connect();
    const response = await client.request({ type: 'create_session', cwd: projectA });
    expect(errorOf(response).code).toBe('pi_unavailable');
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
    await startBridgeWith(fakePi, [], process.env);
    const client = await connect();
    const session = await createSession(client, projectA);
    expect(session.id).toBe('crash-1');

    const response = await client.request({
      type: 'pi_command',
      sessionId: 'crash-1',
      command: { type: 'prompt', message: 'crash now' },
    });
    expect(errorOf(response).code).toBe('pi_unavailable');
    await expect(client.waitFor((frame) => frame.type === 'session_closed')).resolves.toEqual({
      type: 'session_closed',
      sessionId: 'crash-1',
      reason: 'exited',
    });
    expect(await listSessions(client, projectA)).toEqual([]);
  });
});
