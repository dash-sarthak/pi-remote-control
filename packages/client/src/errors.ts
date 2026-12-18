import type { ErrorCode } from '@pirc/protocol';

/** The bridge answered a request with `ok: false`. */
export class BridgeRequestError extends Error {
  /**
   * @param code - The protocol error code (see `ERROR_CODES` in `@pirc/protocol`).
   * @param message - The bridge's human-readable detail, safe to show.
   */
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeRequestError';
  }
}

/** A request was made while the connection is not open; nothing was sent. */
export class NotConnectedError extends Error {
  /** @param status - The connection status at the time. */
  constructor(readonly status: string) {
    super(`not connected to the bridge (${status})`);
    this.name = 'NotConnectedError';
  }
}

/** The connection dropped after the request was sent; whether the bridge acted on it is unknown. */
export class ConnectionLostError extends Error {
  /** @param requestType - The type of the request that was in flight. */
  constructor(readonly requestType: string) {
    super(`the connection dropped before "${requestType}" was answered`);
    this.name = 'ConnectionLostError';
  }
}

/** The bridge did not answer within the request timeout. */
export class RequestTimeoutError extends Error {
  /**
   * @param requestType - The type of the request.
   * @param timeoutMs - The deadline that passed.
   */
  constructor(
    readonly requestType: string,
    readonly timeoutMs: number,
  ) {
    super(`the bridge did not answer "${requestType}" within ${timeoutMs} ms`);
    this.name = 'RequestTimeoutError';
  }
}

/** The bridge sent something the protocol does not allow, such as a malformed result. */
export class ProtocolError extends Error {
  /** @param message - What was wrong. */
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}
