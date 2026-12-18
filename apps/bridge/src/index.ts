/**
 * Public surface of the bridge daemon: the pi RPC transport (Phase 1), and
 * the config, session registry, and phone-facing WebSocket server (Phase 2).
 * Pairing and auth arrive in Phase 4 (PLAN.md).
 */
export {
  BridgeConfigError,
  DEFAULT_BRIDGE_HOST,
  DEFAULT_BRIDGE_PORT,
  loadBridgeConfig,
  type BridgeConfig,
} from './config/bridge-config.js';
export {
  createLogger,
  forComponent,
  isLogLevel,
  LOG_LEVELS,
  type Logger,
  type LoggerOptions,
  type LogLevel,
} from './logging/logger.js';
export {
  DEFAULT_CLOSE_GRACE_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  PiRpcClient,
  type PiRpcClientOptions,
  type RequestOptions,
} from './pi-rpc/client.js';
export {
  describeExit,
  PiRpcCommandError,
  PiRpcExitedError,
  PiRpcStartError,
  PiRpcTimeoutError,
  type PiRpcExit,
} from './pi-rpc/errors.js';
export { encodeJsonl, JsonlDecoder, type DecodedLine } from './pi-rpc/jsonl.js';
export {
  runPrompt,
  type PromptDisposition,
  type PromptRunHooks,
  type PromptRunResult,
} from './pi-rpc/prompt-run.js';
export {
  classifyRecord,
  isRpcResponse,
  type ClassifiedRecord,
  type RpcCommand,
  type RpcEvent,
  type RpcResponse,
} from './pi-rpc/records.js';
export {
  BridgeServer,
  CLOSE_CODE_SHUTDOWN,
  type BridgeServerOptions,
} from './server/bridge-server.js';
export { BridgeRequestError } from './sessions/errors.js';
export {
  DIALOG_METHODS,
  FIXED_TOOLS,
  SESSION_PI_FLAGS,
  SESSION_SWITCHING_COMMANDS,
  SessionRegistry,
  type SessionRegistryOptions,
} from './sessions/session-registry.js';
export {
  listStoredSessions,
  sessionDirFor,
  UNTITLED_SESSION,
  type StoredSession,
} from './sessions/session-store.js';
