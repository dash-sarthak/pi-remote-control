import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AUTH_CHECK_PATH,
  PAIR_PATH,
  parsePairRequest,
  presentedSecret,
  type PairResponse,
} from '@pirc/protocol';
import type { Logger } from '../logging/logger.js';
import type { PairingStore } from '../pairing/pairing-store.js';

/** Largest `POST /pair` body accepted. */
export const MAX_PAIR_BODY_BYTES = 4096;

/**
 * Serves the bridge's plain-HTTP endpoints on the WebSocket port:
 *
 * - `POST /pair`: redeems a code. 200 `{ ok: true, clientId }`; 400
 *   `invalid_request` (not JSON, invalid body); 413 `invalid_request` (body
 *   over {@link MAX_PAIR_BODY_BYTES}); 403 `invalid_code`; 429 `pairing_locked`.
 *   Answers — and the `OPTIONS` preflight a browser sends first — carry CORS
 *   headers, because the shell's WebView page is on the shell's own origin
 *   (`http://127.0.0.1`, apps/android) and the bridge is a different origin.
 * - `GET /auth`: 204 when the bearer secret is paired, else 401. Its answers and its
 *   `OPTIONS` preflight (the page's check sends `Authorization`) carry CORS headers too, or
 *   the WebView could not read the 401 and a revoked shell would wait for the laptop forever.
 * - Anything else: 404, or 405 for a known path with the wrong method.
 *
 * @param request - Incoming HTTP request (never a WebSocket upgrade).
 * @param response - Where the answer is written.
 * @param pairing - Pairings to check and extend.
 * @param logger - Where pairing outcomes are logged.
 */
export async function handleBridgeHttp(
  request: IncomingMessage,
  response: ServerResponse,
  pairing: PairingStore,
  logger: Logger,
): Promise<void> {
  const path = (request.url ?? '/').split('?')[0];
  if (path === PAIR_PATH && request.method === 'OPTIONS') {
    response
      .writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '600',
      })
      .end();
    return;
  }
  if (path === AUTH_CHECK_PATH && request.method === 'OPTIONS') {
    response
      .writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET',
        'access-control-allow-headers': 'authorization',
        'access-control-max-age': '600',
      })
      .end();
    return;
  }
  if (path === AUTH_CHECK_PATH) {
    if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    const client = await pairing.authorize(presentedSecret(request.headers.authorization));
    response
      .writeHead(client === undefined ? 401 : 204, { 'access-control-allow-origin': '*' })
      .end();
    return;
  }
  if (path !== PAIR_PATH) {
    response.writeHead(404).end();
    return;
  }
  if (request.method !== 'POST') {
    response.writeHead(405).end();
    return;
  }
  const { status, body } = await pair(request, pairing, logger);
  response
    .writeHead(status, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
    })
    .end(JSON.stringify(body));
}

/** Redeems the code in a `POST /pair` request and returns the HTTP status and body to answer with. */
async function pair(
  request: IncomingMessage,
  pairing: PairingStore,
  logger: Logger,
): Promise<{ status: number; body: PairResponse }> {
  const text = await readBody(request, MAX_PAIR_BODY_BYTES);
  if (text === undefined) {
    return { status: 413, body: invalid(`body is over ${MAX_PAIR_BODY_BYTES} bytes`) };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { status: 400, body: invalid('body is not valid JSON') };
  }
  const parsed = parsePairRequest(value);
  if (!parsed.ok) return { status: 400, body: invalid(parsed.reason) };

  const result = await pairing.redeem(parsed.request);
  if (result.ok) {
    logger.info({ clientId: result.clientId, name: parsed.request.name }, 'phone paired');
    return { status: 200, body: { ok: true, clientId: result.clientId } };
  }
  logger.warn(
    { code: result.code, remoteAddress: request.socket.remoteAddress },
    'pairing refused',
  );
  if (result.code === 'pairing_locked') {
    return {
      status: 429,
      body: {
        ok: false,
        error: {
          code: 'pairing_locked',
          message: 'too many wrong codes; restart the bridge to pair again',
        },
      },
    };
  }
  return {
    status: 403,
    body: {
      ok: false,
      error: { code: 'invalid_code', message: 'the code is unknown, expired, or already used' },
    },
  };
}

function invalid(message: string): PairResponse {
  return { ok: false, error: { code: 'invalid_request', message } };
}

/** Reads the whole body as UTF-8, or resolves `undefined` once it exceeds `limit` bytes. */
function readBody(request: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        resolve(undefined);
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (size <= limit) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', reject);
  });
}
