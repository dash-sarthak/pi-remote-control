/**
 * Platform-neutral phone client for the bridge: connection, pairing, and
 * session transcripts. Used by `apps/mobile`; see README.md.
 */
export {
  BridgeClient,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_RETRY_DELAYS_MS,
  type BridgeClientOptions,
  type ConnectionState,
  type RequestWithoutId,
} from './bridge-client.js';
export {
  BridgeRequestError,
  ConnectionLostError,
  NotConnectedError,
  ProtocolError,
  RequestTimeoutError,
} from './errors.js';
export {
  httpBaseOf,
  type FetchLike,
  type GetRandomValues,
  type OpenSocket,
  type WebSocketLike,
} from './platform.js';
export {
  pairWithBridge,
  PairingError,
  type PairedBridge,
  type PairingFailure,
  type PairOptions,
} from './pairing.js';
export {
  applyEvent,
  EMPTY_TRANSCRIPT,
  transcriptFromMessages,
  type AssistantBlock,
  type ToolStatus,
  type Transcript,
  type TranscriptItem,
} from './transcript.js';
export {
  SessionMirror,
  type MirrorStatus,
  type SessionMirrorOptions,
  type WhileRunning,
} from './session-mirror.js';
export {
  createThinkingTimer,
  modelInfo,
  thinkingLevelsOf,
  usageOf,
  wireEvent,
  wireMessage,
  type ChatUsage,
  type ModelInfo,
  type PiContextUsage,
  type PiSessionStats,
  type WireBlock,
  type WireEvent,
  type WireImage,
  type WireMessage,
} from './pichat-wire.js';
export { MemoryStore, type LocalStore } from './local-store.js';
export {
  ChatStore,
  type ChatStoreOptions,
  type StoredChat,
  type StoredHit,
  type StoredMark,
} from './chat-store.js';
export {
  ChatBackend,
  type ChatBackendOptions,
  type ModelChoice,
  type RecentChat,
  type SearchHit,
  type Workspaces,
} from './chat-backend.js';
