import type { ErrorCode } from '@pirc/protocol';

/**
 * A request the bridge refuses for a reason the phone can act on. The
 * server sends `code` and `message` to the phone as the response's error.
 */
export class BridgeRequestError extends Error {
  /**
   * @param code - Protocol error code (see `ERROR_CODES` in `@pirc/protocol`).
   * @param message - Human-readable detail, safe to show to the user.
   */
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeRequestError';
  }
}
