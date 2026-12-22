import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ServerMessage } from '@pirc/protocol';
import { PiRpcClient } from '../../src/pi-rpc/client.js';
import { runPrompt } from '../../src/pi-rpc/prompt-run.js';
import { PairingStore } from '../../src/pairing/pairing-store.js';
import { BridgeServer } from '../../src/server/bridge-server.js';
import { FIXED_TOOLS, SessionRegistry } from '../../src/sessions/session-registry.js';
import { connectBridge, type BridgeTestClient } from '../support/bridge-test-client.js';
import { testLogger } from '../support/log.js';
import {
  createIsolatedPiHome,
  PINNED_PI_BIN,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  SESSION_ISOLATION_FLAGS,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';
import { pairTestClient } from '../support/pairing.js';
import {
  startScriptedModelServer,
  type ScriptedModelServer,
} from '../support/scripted-model-server.js';

const MODEL_ARGS = ['--provider', SCRIPTED_PROVIDER, '--model', SCRIPTED_MODEL];

/** A pi extension that registers one extra tool (pi's `docs/extensions.md`). */
function extraToolExtension(toolName: string): string {
  return [
    'export default function (pi) {',
    '  pi.registerTool({',
    `    name: '${toolName}',`,
    `    label: '${toolName}',`,
    "    description: 'An extra tool the bridge must not offer.',",
    "    parameters: { type: 'object', properties: {} },",
    "    async execute() { return { content: [{ type: 'text', text: 'extra' }] }; },",
    '  });',
    '}',
  ].join('\n');
}

let root: string;
let project: string;
let model: ScriptedModelServer | undefined;
let home: IsolatedPiHome | undefined;
let registry: SessionRegistry | undefined;
let server: BridgeServer | undefined;
let client: BridgeTestClient | undefined;
let direct: PiRpcClient | undefined;
const logger = testLogger();

// Each case starts its own bridge (issue #69 allows this with a reason): the
// registry fixes pi's command and environment when it is built, and every
// case here runs a different pi, the pinned one in its own home or a fake
// that asks the user something.
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-toolset-')));
  project = join(root, 'project');
  await mkdir(join(project, '.pi', 'extensions'), { recursive: true });
  await writeFile(
    join(project, '.pi', 'extensions', 'project-extra.ts'),
    extraToolExtension('project_extra'),
  );
});

afterEach(async () => {
  await client?.close();
  await server?.close();
  await registry?.closeAll();
  await direct?.close();
  await model?.close();
  await home?.dispose();
  await rm(root, { recursive: true, force: true });
  client = undefined;
  server = undefined;
  registry = undefined;
  direct = undefined;
  model = undefined;
  home = undefined;
});

/** Starts the scripted model and an isolated pi home holding a user-level extra-tool extension. */
async function startHomeWithExtensions(): Promise<IsolatedPiHome> {
  model = await startScriptedModelServer(['done']);
  home = await createIsolatedPiHome(model.baseUrl);
  const agentDir = home.env.PI_CODING_AGENT_DIR ?? '';
  await mkdir(join(agentDir, 'extensions'), { recursive: true });
  await writeFile(join(agentDir, 'extensions', 'user-extra.ts'), extraToolExtension('user_extra'));
  return home;
}

/** Names of the tools pi declared to the model in its most recent request. */
function offeredTools(): string[] {
  const bodies = model?.requestBodies() ?? [];
  const last = bodies.at(-1) as { tools?: { function?: { name?: string } }[] } | undefined;
  return (last?.tools ?? []).map((tool) => tool.function?.name ?? '?').sort();
}

async function startBridge(command: string, args: readonly string[], env: NodeJS.ProcessEnv) {
  registry = new SessionRegistry({ projects: [project], pi: { command, args }, env, logger });
  const pairing = new PairingStore({ stateDir: join(root, 'state') });
  const secret = await pairTestClient(pairing);
  server = await BridgeServer.start({ host: '127.0.0.1', port: 0, registry, pairing, logger });
  client = await connectBridge(server.url, secret);
  return client;
}

describe('Given a project and a pi home that both add extra tools through extensions', () => {
  it('when pi runs as a terminal would (trusting the project), then it offers the extra tools', async () => {
    const pi = await startHomeWithExtensions();
    direct = await PiRpcClient.start({
      command: PINNED_PI_BIN,
      args: ['--mode', 'rpc', '--no-session', '--offline', '--approve', ...MODEL_ARGS],
      cwd: project,
      env: pi.env,
      logger,
    });
    await runPrompt(direct, 'hello', {});
    const offered = offeredTools();
    assert.ok(offered.includes('project_extra'), `project_extra among ${offered.join(', ')}`);
    assert.ok(offered.includes('user_extra'), `user_extra among ${offered.join(', ')}`);
  });

  it('when the bridge runs a session there, then the model is offered exactly read, bash, edit, and write', async () => {
    const pi = await startHomeWithExtensions();
    const phone = await startBridge(
      PINNED_PI_BIN,
      [...SESSION_ISOLATION_FLAGS, ...MODEL_ARGS],
      pi.env,
    );
    const created = await phone.request({ type: 'create_session', cwd: project });
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    const { session } = created.result as { session: { id: string } };
    const prompted = await phone.request({
      type: 'pi_command',
      sessionId: session.id,
      command: { type: 'prompt', message: 'hello' },
    });
    assert.equal(prompted.ok, true);
    await phone.waitFor((frame) => frame.type === 'event' && frame.event.type === 'agent_settled');

    assert.deepEqual(FIXED_TOOLS, ['read', 'bash', 'edit', 'write']);
    assert.deepEqual(offeredTools(), [...FIXED_TOOLS].sort());
  });
});

describe('Given a pi process that asks the user something through an extension dialog', () => {
  it('when the dialog arrives, then the bridge cancels it at once and the phone still sees the request', async () => {
    const fakePi = join(root, 'asking-pi');
    await writeFile(
      fakePi,
      [
        '#!/usr/bin/env node',
        "let buffer = '';",
        'const out = (record) => process.stdout.write(JSON.stringify(record) + "\\n");',
        "process.stdin.on('data', (chunk) => {",
        '  buffer += chunk;',
        '  let end;',
        "  while ((end = buffer.indexOf('\\n')) >= 0) {",
        '    const record = JSON.parse(buffer.slice(0, end));',
        '    buffer = buffer.slice(end + 1);',
        "    if (record.type === 'get_state') {",
        "      out({ id: record.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'asking-1' } });",
        "    } else if (record.type === 'prompt') {",
        "      out({ id: record.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });",
        "      out({ type: 'extension_ui_request', id: 'dialog-1', method: 'confirm', title: 'Allow?', message: 'rm -rf build' });",
        "      out({ type: 'extension_ui_request', id: 'note-1', method: 'notify', message: 'fyi' });",
        "    } else if (record.type === 'extension_ui_response') {",
        "      out({ type: 'dialog_answered', response: record });",
        '    }',
        '  }',
        '});',
      ].join('\n'),
    );
    await chmod(fakePi, 0o755);
    const phone = await startBridge(fakePi, [], process.env);
    await phone.request({ type: 'create_session', cwd: project });
    await phone.request({
      type: 'pi_command',
      sessionId: 'asking-1',
      command: { type: 'prompt', message: 'clean up' },
    });

    assert.deepEqual(
      await phone.waitFor(
        (frame) => frame.type === 'event' && frame.event.type === 'dialog_answered',
      ),
      {
        type: 'event',
        sessionId: 'asking-1',
        event: {
          type: 'dialog_answered',
          response: { type: 'extension_ui_response', id: 'dialog-1', cancelled: true },
        },
      },
    );
    const forwarded = phone.messages.filter(
      (frame): frame is Extract<ServerMessage, { type: 'event' }> =>
        frame.type === 'event' && frame.event.type === 'extension_ui_request',
    );
    assert.deepEqual(
      forwarded.map((frame) => frame.event.id),
      ['dialog-1', 'note-1'],
    );
    const answers = phone.messages.filter(
      (frame) => frame.type === 'event' && frame.event.type === 'dialog_answered',
    );
    assert.equal(answers.length, 1);
  });
});
