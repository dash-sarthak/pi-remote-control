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
  openTlsWebSocket,
  testCertificate,
  tlsFetch,
  type IsolatedPiHome,
  type ScriptedModelServer,
  type ScriptedTurn,
} from '@pirc/bridge/test-support';
import { formatPairingLink } from '@pirc/protocol';
import type { WebSocketLike } from '../../src/index.js';

/** One `get_history` answer, as the bridge logged it. */
export interface HistorySent {
  readonly sessionId: string;
  readonly from: number;
  readonly count: number;
  readonly sent: number;
}

/** A real bridge for client tests: pinned pi, scripted model, pairing, one project. */
export interface TestBridge {
  /** `ws://127.0.0.1:<port>` */
  readonly url: string;
  /** The one allowlisted project. */
  readonly project: string;
  /** The scripted model every session talks to; `release` lets held replies finish. */
  readonly model: ScriptedModelServer;
  readonly pairing: PairingStore;
  /** Pairs a client directly and returns its secret. */
  readonly pairedSecret: (name?: string) => Promise<string>;
  /** Issues a code and returns the pairing link a phone would scan. */
  readonly pairingLink: () => Promise<string>;
  /**
   * Brings the bridge back to the state it had just after
   * {@link startTestBridge}, armed with `script`: the server listens again
   * if a case stopped it, every session is closed (its pi child with it) and
   * forgotten as stored, every pairing is revoked, the model's counters start
   * over, and the logged requests are forgotten. A spec file starts one
   * bridge and calls this between its cases, so each case meets a clean
   * bridge without a new process tree.
   */
  readonly reset: (script?: ScriptedModelScript) => Promise<void>;
  /** Stops the WebSocket server (sessions keep running) and starts it again on the same port. */
  readonly restartServer: () => Promise<void>;
  /** Stops the WebSocket server only; `restartServer` or `reset` brings it back. */
  readonly stopServer: () => Promise<void>;
  /**
   * The type of every request the bridge has received since the last
   * {@link TestBridge.forgetRequests}, in order, read from the bridge's log;
   * a pi command reads `pi_command:<its type>`.
   */
  readonly requests: () => string[];
  /**
   * Every `get_history` answer since the last {@link TestBridge.forgetRequests}:
   * where it started, how long the history was, and how many messages it sent.
   */
  readonly historiesSent: () => HistorySent[];
  readonly forgetRequests: () => void;
  readonly dispose: () => Promise<void>;
}

const silent = createLogger({ component: 'test', level: 'fatal', write: () => undefined });

/** What the scripted model answers: text fragments on every request, or one turn per request (see `startScriptedModelServer`). */
export type ScriptedModelScript = readonly string[] | { readonly turns: readonly ScriptedTurn[] };

/** What {@link startTestBridge} arms the model with unless a case says otherwise. */
const DEFAULT_SCRIPT: ScriptedModelScript = ['Hello ', 'there.'];

/**
 * A debug logger that hands the type of each request the server receives
 * to `heard`, and each history it sends to `sent`. With `PIRC_TEST_BRIDGE_LOG`
 * set, it also copies every line to stderr, to count boots (`bridge listening`)
 * or follow a case.
 */
function requestLogger(
  heard: (type: string) => void,
  sent: (history: HistorySent) => void,
): ReturnType<typeof createLogger> {
  const tee = process.env.PIRC_TEST_BRIDGE_LOG !== undefined;
  return createLogger({
    component: 'test',
    level: 'debug',
    write: (line) => {
      if (tee) process.stderr.write(`${line}\n`);
      const record = JSON.parse(line) as {
        msg?: unknown;
        requestType?: unknown;
        commandType?: unknown;
        sessionId?: unknown;
        from?: unknown;
        count?: unknown;
        sent?: unknown;
      };
      if (record.msg === 'history sent') {
        sent({
          sessionId: String(record.sessionId),
          from: Number(record.from),
          count: Number(record.count),
          sent: Number(record.sent),
        });
        return;
      }
      if (record.msg !== 'request received' || typeof record.requestType !== 'string') return;
      heard(
        typeof record.commandType === 'string'
          ? `${record.requestType}:${record.commandType}`
          : record.requestType,
      );
    },
  });
}

/** Options for {@link startTestBridge}. */
export interface TestBridgeOptions {
  /**
   * Serve `wss://` and `https://` with the `first` test certificate
   * (`@pirc/bridge/test-support`, `testCertificate`), as the relay route does.
   */
  readonly tls?: boolean;
}

/**
 * Starts a bridge whose sessions run the pinned pi against a scripted model.
 * A spec file starts one and {@link TestBridge.reset}s it between cases.
 *
 * @param script - Scripted model replies (see `startScriptedModelServer`).
 * @param options - Whether it serves TLS.
 */
export async function startTestBridge(
  script: ScriptedModelScript = DEFAULT_SCRIPT,
  options: TestBridgeOptions = {},
): Promise<TestBridge> {
  const certificate = testCertificate('first');
  const tls =
    options.tls === true
      ? { tls: { certFile: certificate.certFile, keyFile: certificate.keyFile } }
      : {};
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
  let received: string[] = [];
  let histories: HistorySent[] = [];
  const serverLogger = requestLogger(
    (type) => received.push(type),
    (history) => histories.push(history),
  );
  const serverOptions = { registry, pairing, logger: serverLogger, revocationCheckMs: 50, ...tls };
  let server: BridgeServer | undefined = await BridgeServer.start({
    host: '127.0.0.1',
    port: 0,
    ...serverOptions,
  });
  const port = server.port;
  const url = `${options.tls === true ? 'wss' : 'ws'}://127.0.0.1:${String(port)}`;
  const startServer = async (): Promise<void> => {
    server = await BridgeServer.start({ host: '127.0.0.1', port, ...serverOptions });
  };
  const stopServer = async (): Promise<void> => {
    await server?.close();
    server = undefined;
  };
  return {
    url,
    project,
    model,
    pairing,
    pairedSecret: (name) => pairTestClient(pairing, name),
    pairingLink: async () =>
      formatPairingLink({ bridgeUrl: url, code: (await pairing.issueCode()).code }),
    stopServer,
    requests: () => [...received],
    historiesSent: () => [...histories],
    forgetRequests: () => {
      received = [];
      histories = [];
    },
    reset: async (next = DEFAULT_SCRIPT) => {
      if (server === undefined) await startServer();
      await registry.closeAll();
      const agentDir = home.env.PI_CODING_AGENT_DIR;
      if (agentDir === undefined) throw new Error('the isolated pi home names no agent directory');
      await rm(join(agentDir, 'sessions'), { recursive: true, force: true });
      for (const client of await pairing.listClients()) await pairing.revoke(client.id);
      model.reset(next);
      received = [];
      histories = [];
    },
    restartServer: async () => {
      await stopServer();
      await startServer();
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

/**
 * Opens `wss://` sockets that trust the `first` test certificate, for a bridge
 * started with `{ tls: true }`.
 */
export function tlsSocket(url: string, headers: Readonly<Record<string, string>>): WebSocketLike {
  return openTlsWebSocket(url, headers, testCertificate('first').cert) as unknown as WebSocketLike;
}

/** A `fetch` that trusts the `first` test certificate, for a bridge started with `{ tls: true }`. */
export const tlsTestFetch = tlsFetch(testCertificate('first').cert);

/** Opens sockets with Node's built-in WebSocket, as the app does with React Native's. */
export function nodeSocket(url: string, headers: Readonly<Record<string, string>>): WebSocketLike {
  return openNodeWebSocket(url, headers) as unknown as WebSocketLike;
}

/** Fills `bytes` from Node's CSPRNG, as the app does with expo-crypto. */
export function nodeRandom(bytes: Uint8Array): Uint8Array {
  return randomFillSync(bytes);
}
