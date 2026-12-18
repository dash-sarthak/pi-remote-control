/**
 * Pairing and authentication between a phone and the bridge.
 *
 * 1. On the laptop, `pair` issues a one-time code and shows it as a
 *    {@link formatPairingLink | pairing link} (a QR code).
 * 2. The phone generates its own {@link isClientSecret | client secret},
 *    keeps it in private storage, and sends `POST` {@link PAIR_PATH} with the
 *    code, the secret, and a device name ({@link PairRequest}).
 * 3. Every WebSocket connection then carries the secret as
 *    {@link authorizationHeader | `Authorization: Bearer <secret>`}. The
 *    bridge stores only a hash of each secret.
 */

/** URL scheme of pairing links, so the phone's camera can hand them to the app. */
export const PAIRING_LINK_SCHEME = 'pirc';

/** HTTP path (on the bridge's port) that redeems a pairing code; method `POST`, JSON body {@link PairRequest}. */
export const PAIR_PATH = '/pair';

/**
 * HTTP path (method `GET`) that answers 204 when the request's bearer secret
 * is paired and 401 otherwise, so a phone can tell "pair again" from
 * "bridge unreachable" after a refused WebSocket.
 */
export const AUTH_CHECK_PATH = '/auth';

/** WebSocket close code sent when a connected phone's pairing is revoked. */
export const CLOSE_CODE_UNPAIRED = 4401;

/** WebSocket close code sent to phones when the bridge shuts down ("going away"). */
export const CLOSE_CODE_SHUTDOWN = 1001;

/** Longest device name accepted in a {@link PairRequest}. */
export const MAX_DEVICE_NAME_LENGTH = 100;

/** The parts of a pairing link. */
export interface PairingLink {
  /** `ws://host:port` of the bridge. */
  readonly bridgeUrl: string;
  /** One-time pairing code. */
  readonly code: string;
}

/**
 * Formats `pirc://pair?bridge=<ws url>&code=<code>`.
 *
 * @param link - Bridge URL and one-time code.
 */
export function formatPairingLink(link: PairingLink): string {
  const bridge = encodeURIComponent(link.bridgeUrl);
  const code = encodeURIComponent(link.code);
  return `${PAIRING_LINK_SCHEME}://pair?bridge=${bridge}&code=${code}`;
}

/**
 * Reads a scanned or pasted pairing link. Parsed by hand rather than with
 * `URL`, whose `searchParams` React Native does not fully implement.
 *
 * @param text - Untrusted text, typically a decoded QR code.
 * @returns The link's parts, or `null` when `text` is not a pairing link with a `ws://` bridge.
 */
export function parsePairingLink(text: string): PairingLink | null {
  const prefix = `${PAIRING_LINK_SCHEME}://pair?`;
  if (!text.startsWith(prefix)) return null;
  const fields = new Map<string, string>();
  for (const pair of text.slice(prefix.length).split('&')) {
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    try {
      fields.set(pair.slice(0, separator), decodeURIComponent(pair.slice(separator + 1)));
    } catch {
      return null;
    }
  }
  const bridgeUrl = fields.get('bridge');
  const code = fields.get('code');
  if (bridgeUrl === undefined || code === undefined || code.length === 0) return null;
  if (!bridgeUrl.startsWith('ws://')) return null;
  return { bridgeUrl, code };
}

/**
 * Returns true when `value` is a client secret: 32 random bytes as 64 lowercase hex characters.
 *
 * @param value - Untrusted input.
 */
export function isClientSecret(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/**
 * Value of the `Authorization` header a paired client sends on every connection.
 *
 * @param secret - The client's secret.
 */
export function authorizationHeader(secret: string): string {
  return `Bearer ${secret}`;
}

/**
 * Reads the bearer secret from an `Authorization` header value.
 *
 * @param header - Header value, or `undefined` when absent.
 * @returns The presented secret, or `null` when the header is not a bearer credential.
 */
export function presentedSecret(header: string | undefined): string | null {
  if (header?.startsWith('Bearer ') !== true) return null;
  const secret = header.slice('Bearer '.length).trim();
  return secret.length > 0 ? secret : null;
}

/** JSON body of `POST` {@link PAIR_PATH}. */
export interface PairRequest {
  /** One-time code from the pairing link. */
  readonly code: string;
  /** The phone's new secret (see {@link isClientSecret}). */
  readonly secret: string;
  /** Device label shown in `pair --list`, 1–{@link MAX_DEVICE_NAME_LENGTH} characters. */
  readonly name: string;
}

/**
 * Every pairing error code:
 * `invalid_request` the body is not a valid {@link PairRequest};
 * `invalid_code` the code is unknown, expired, or already used;
 * `pairing_locked` too many wrong codes in a row; pairing is refused until the bridge restarts.
 */
export const PAIRING_ERROR_CODES = ['invalid_request', 'invalid_code', 'pairing_locked'] as const;

/** One of {@link PAIRING_ERROR_CODES}. */
export type PairingErrorCode = (typeof PAIRING_ERROR_CODES)[number];

/** JSON body of the answer to `POST` {@link PAIR_PATH}. */
export type PairResponse =
  | {
      readonly ok: true;
      /** Identifier of the new pairing, as `pair --list` and `pair --revoke` use it. */
      readonly clientId: string;
    }
  | {
      readonly ok: false;
      readonly error: { readonly code: PairingErrorCode; readonly message: string };
    };

/** Outcome of {@link parsePairRequest}. */
export type ParsedPairRequest =
  | { readonly ok: true; readonly request: PairRequest }
  | { readonly ok: false; readonly reason: string };

/**
 * Validates an untrusted `POST` {@link PAIR_PATH} body.
 *
 * @param value - Output of `JSON.parse` on the request body.
 */
export function parsePairRequest(value: unknown): ParsedPairRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'body is not a JSON object' };
  }
  const v = value as Record<string, unknown>;
  if (typeof v.code !== 'string' || v.code.length === 0) {
    return { ok: false, reason: 'needs a non-empty string "code"' };
  }
  if (!isClientSecret(v.secret)) {
    return { ok: false, reason: '"secret" must be 64 lowercase hex characters' };
  }
  if (typeof v.name !== 'string' || v.name.length === 0 || v.name.length > MAX_DEVICE_NAME_LENGTH) {
    return { ok: false, reason: `"name" must be 1–${MAX_DEVICE_NAME_LENGTH} characters` };
  }
  return { ok: true, request: { code: v.code, secret: v.secret, name: v.name } };
}

/**
 * Returns true when `value` is a well-formed {@link PairResponse}.
 *
 * @param value - Output of `JSON.parse` on the response body.
 */
export function isPairResponse(value: unknown): value is PairResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.ok === true) return typeof v.clientId === 'string' && v.clientId.length > 0;
  if (v.ok !== false || typeof v.error !== 'object' || v.error === null) return false;
  const error = v.error as Record<string, unknown>;
  return (
    (PAIRING_ERROR_CODES as readonly unknown[]).includes(error.code) &&
    typeof error.message === 'string'
  );
}
