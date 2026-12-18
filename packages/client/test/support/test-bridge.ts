import { randomFillSync } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BridgeServer,
  createLogger,
  openNodeWebSocket,
  PairingStore,
  SessionRegistry,
} from '@pirc/bridge';
import {
  createIsolatedPiHome,
  pairTestClient,
  SCRIPTED_MODEL,
  SCRIPTED_PROVIDER,
  SESSION_ISOLATION_FLAGS,
  PINNED_PI_BIN,
  startScriptedModelServer,
  type IsolatedPiHome,
  type ScriptedModelServer,
  type ScriptedTurn,
} from '@pirc/bridge/test-support';
import { formatPairingLink } from '@pirc/protocol';
import type { WebSocketLike } from '../../src/index.js';

/** A real bridge for client tests: pinned pi, scripted model, pairing, one project. */
export interface TestBridge {
  /** `ws://127.0.0.1:<port>` */
  readonly url: string;
  /** The one allowlisted project. */
  readonly project: string;
  readonly pairing: PairingStore;
  /** Pairs a client directly and returns its secret. */
  readonly pairedSecret: (name?: string) => Promise<string>;
  /** Issues a code and returns the pairing link a phone would scan. */
  readonly pairingLink: () => Promise<string>;
  /** Stops the WebSocket server (sessions keep running) and starts it again on the same port. */
  readonly restartServer: () => Promise<void>;
  /** Stops the WebSocket server only; `restartServer` brings it back. */
  readonly stopServer: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

const silent = createLogger({ component: 'test', level: 'fatal', write: () => undefined });

/**
 * Starts a bridge whose sessions run the pinned pi against a scripted model.
 *
 * @param script - Scripted model replies (see `startScriptedModelServer`).
 */
export async function startTestBridge(
  script: readonly string[] | { readonly turns: readonly ScriptedTurn[] } = ['Hello ', 'there.'],
): Promise<TestBridge> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-client-')));
  const project = join(root, 'project');
  await mkdir(project);
  const model: ScriptedModelServer = await startScriptedModelServer(script);
  const home: IsolatedPiHome = await createIsolatedPiHome(model.baseUrl);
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
  let server: BridgeServer | undefined = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    registry,
    pairing,
    logger: silent,
    revocationCheckMs: 50,
  });
  const port = server.port;
  const url = `ws://127.0.0.1:${port}`;
  const stopServer = async (): Promise<void> => {
    await server?.close();
    server = undefined;
  };
  return {
    url,
    project,
    pairing,
    pairedSecret: (name) => pairTestClient(pairing, name),
    pairingLink: async () =>
      formatPairingLink({ bridgeUrl: url, code: (await pairing.issueCode()).code }),
    stopServer,
    restartServer: async () => {
      await stopServer();
      server = await BridgeServer.start({
        host: '127.0.0.1',
        port,
        registry,
        pairing,
        logger: silent,
        revocationCheckMs: 50,
      });
    },
    dispose: async () => {
      await stopServer();
      await registry.closeAll();
      await model.close();
      await home.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** Opens sockets with Node's built-in WebSocket, as the app does with React Native's. */
export function nodeSocket(url: string, headers: Readonly<Record<string, string>>): WebSocketLike {
  return openNodeWebSocket(url, headers) as unknown as WebSocketLike;
}

/** Fills `bytes` from Node's CSPRNG, as the app does with expo-crypto. */
export function nodeRandom(bytes: Uint8Array): Uint8Array {
  return randomFillSync(bytes);
}
