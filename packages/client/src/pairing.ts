import { isPairResponse, PAIR_PATH, parsePairingLink, type PairingErrorCode } from '@pirc/protocol';
import { httpBaseOf, type FetchLike, type GetRandomValues } from './platform.js';

/** A successful pairing: everything the phone must store to connect later. */
export interface PairedBridge {
  /** `ws://host:port` of the bridge. */
  readonly bridgeUrl: string;
  /** The phone's new secret. Store it in secure storage; it is shown nowhere. */
  readonly secret: string;
  /** The bridge's id for this pairing, as `pair --list` shows it. */
  readonly clientId: string;
}

/**
 * Why pairing failed: a bridge {@link PairingErrorCode}, or
 * `invalid_link` (the text is not a pairing link), `unreachable` (no answer
 * from the bridge address), `unexpected_response` (the answer is not a
 * pairing answer).
 */
export type PairingFailure =
  PairingErrorCode | 'invalid_link' | 'unreachable' | 'unexpected_response';

/** Pairing did not succeed; `code` says why. */
export class PairingError extends Error {
  /**
   * @param code - Why pairing failed.
   * @param message - Human-readable detail, safe to show.
   */
  constructor(
    readonly code: PairingFailure,
    message: string,
  ) {
    super(message);
    this.name = 'PairingError';
  }
}

/** Options for {@link pairWithBridge}. */
export interface PairOptions {
  /** Device label the bridge shows in `pair --list`, 1–100 characters. */
  readonly name: string;
  readonly fetch: FetchLike;
  /** Source of the secret's 32 random bytes. */
  readonly getRandomValues: GetRandomValues;
}

/**
 * Pairs this phone with the bridge named in a scanned pairing link: makes a
 * new 32-byte secret, redeems the link's one-time code with it through
 * `POST /pair`, and returns what to store.
 *
 * @param link - The scanned or pasted `pirc://pair?…` text.
 * @param options - Device name and platform facilities.
 * @throws {PairingError} When the link is unusable or the bridge refuses.
 */
export async function pairWithBridge(link: string, options: PairOptions): Promise<PairedBridge> {
  const parsed = parsePairingLink(link.trim());
  if (parsed === null) {
    throw new PairingError('invalid_link', 'this is not a pi-remote-control pairing code');
  }
  const secret = toHex(options.getRandomValues(new Uint8Array(32)));
  let status: number;
  let body: unknown;
  try {
    const response = await options.fetch(`${httpBaseOf(parsed.bridgeUrl)}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: parsed.code, secret, name: options.name }),
    });
    status = response.status;
    body = await response.json();
  } catch {
    throw new PairingError(
      'unreachable',
      `cannot reach the bridge at ${parsed.bridgeUrl}; is the laptop on, and is this phone online?`,
    );
  }
  if (!isPairResponse(body)) {
    throw new PairingError(
      'unexpected_response',
      `${parsed.bridgeUrl} answered (${status}) but not as a bridge`,
    );
  }
  if (!body.ok) throw new PairingError(body.error.code, body.error.message);
  return { bridgeUrl: parsed.bridgeUrl, secret, clientId: body.clientId };
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
