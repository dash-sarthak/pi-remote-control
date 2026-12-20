import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeServer, createLogger, PairingStore, SessionRegistry } from '../../src/index.js';
import {
  createIsolatedPiHome,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
} from './isolated-pi.js';
import { pairTestClient } from './pairing.js';
import { startScriptedModelServer, type ScriptedTurn } from './scripted-model-server.js';

/**
 * A real bridge with one finished conversation, for checks that drive the
 * phone app against it (apps/android's visual check). Pinned pi, a scripted
 * model, an isolated pi home and one temporary project; one phone paired.
 *
 * Usage: `tsx test/support/scripted-bridge-cli.ts <conversation.json>`, where
 * the file holds `{ "turns": ScriptedTurn[], "prompts": string[] }`: each
 * prompt runs to `agent_settled` in one session, against the scripted turns.
 *
 * Prints one JSON line on stdout once the conversation is done: `url`,
 * `secret` (the paired phone's), `project`, `sessionId`, and pi's own
 * `messages`, `stats` and `state` for the session plus the bridge's
 * `sessions` listing. Keeps serving until stdin closes, then cleans up.
 */

interface Conversation {
  readonly turns: readonly ScriptedTurn[];
  readonly prompts: readonly string[];
}

const silent = createLogger({
  component: 'scripted-bridge',
  level: 'fatal',
  write: () => undefined,
});

async function main(): Promise<void> {
  const file = process.argv[2];
  if (file === undefined) throw new Error('usage: scripted-bridge-cli.ts <conversation.json>');
  const conversation = JSON.parse(await readFile(file, 'utf8')) as Conversation;

  const root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-scripted-bridge-')));
  const project = join(root, 'project');
  await mkdir(project);
  const model = await startScriptedModelServer({ turns: conversation.turns });
  const home = await createIsolatedPiHome(model.baseUrl);
  const pairing = new PairingStore({ stateDir: join(root, 'state') });
  const registry = new SessionRegistry({
    projects: [project],
    pi: {
      command: PINNED_PI_BIN,
      args: [
        ...SESSION_ISOLATION_FLAGS,
        '--provider',
        SCRIPTED_PROVIDER,
        '--model',
        SCRIPTED_MODEL,
      ],
    },
    env: home.env,
    logger: silent,
    closeGraceMs: 1_000,
  });
  const server = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    logger: silent,
  });
  const cleanUp = async (): Promise<void> => {
    await server.close();
    await registry.closeAll();
    await model.close();
    await home.dispose();
    await rm(root, { recursive: true, force: true });
  };

  try {
    const secret = await pairTestClient(pairing, 'visual check');
    const session = await registry.create(project);
    for (const prompt of conversation.prompts) {
      const settled = new Promise<void>((resolve) => {
        const stop = registry.onEvent((sessionId, event) => {
          if (sessionId !== session.id || event.type !== 'agent_settled') return;
          stop();
          resolve();
        });
      });
      await registry.command(session.id, { type: 'prompt', message: prompt });
      await settled;
    }
    const read = (type: string): Promise<unknown> => registry.command(session.id, { type });
    const messages = ((await read('get_messages')) as { messages?: unknown[] }).messages ?? [];
    process.stdout.write(
      `${JSON.stringify({
        url: `ws://127.0.0.1:${server.port}`,
        secret,
        project,
        sessionId: session.id,
        messages,
        stats: await read('get_session_stats'),
        state: await read('get_state'),
        sessions: await registry.listSessions(project),
      })}\n`,
    );
  } catch (error) {
    await cleanUp();
    throw error;
  }

  process.stdin.resume();
  await new Promise<void>((resolve) => {
    process.stdin.on('end', resolve);
    process.on('SIGTERM', resolve);
    process.on('SIGINT', resolve);
  });
  await cleanUp();
  process.exit(0);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
