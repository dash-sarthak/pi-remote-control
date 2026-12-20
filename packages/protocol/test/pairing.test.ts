import { describe, expect, it } from 'vitest';
import {
  authorizationHeader,
  CLOSE_CODE_UNPAIRED,
  formatPairingLink,
  isClientSecret,
  isPairResponse,
  PAIRING_ERROR_CODES,
  PAIRING_LINK_SCHEME,
  parsePairingLink,
  parsePairRequest,
  presentedSecret,
  PROTOCOL_VERSION,
  secretFromUrlQuery,
  webSocketUrlWithSecret,
} from '../src/index.js';

const SECRET = 'a'.repeat(64);

describe('Given a pairing link', () => {
  it('when one is formatted, then it uses the pirc scheme and parses back to the same parts', () => {
    const link = formatPairingLink({ bridgeUrl: 'ws://100.101.102.103:7778', code: 'Xy_9-abc' });
    expect(PAIRING_LINK_SCHEME).toBe('pirc');
    expect(link).toBe('pirc://pair?bridge=ws%3A%2F%2F100.101.102.103%3A7778&code=Xy_9-abc');
    expect(parsePairingLink(link)).toEqual({
      bridgeUrl: 'ws://100.101.102.103:7778',
      code: 'Xy_9-abc',
    });
  });

  it('when the bridge address is IPv6, then it survives the round trip', () => {
    const link = formatPairingLink({ bridgeUrl: 'ws://[fd7a:115c:a1e0::1]:7778', code: 'c0de' });
    expect(parsePairingLink(link)?.bridgeUrl).toBe('ws://[fd7a:115c:a1e0::1]:7778');
  });

  it('when the bridge is a wss:// URL (the relay route), then it survives the round trip', () => {
    const link = formatPairingLink({ bridgeUrl: 'wss://5.223.36.55', code: 'c0de' });
    expect(parsePairingLink(link)).toEqual({ bridgeUrl: 'wss://5.223.36.55', code: 'c0de' });
  });

  it.each([
    ['another scheme', 'https://pair?bridge=ws%3A%2F%2Fh%3A1&code=c'],
    ['another action', 'pirc://unpair?bridge=ws%3A%2F%2Fh%3A1&code=c'],
    ['no code', 'pirc://pair?bridge=ws%3A%2F%2Fh%3A1'],
    ['no bridge', 'pirc://pair?code=c'],
    ['a bridge that is neither ws:// nor wss://', 'pirc://pair?bridge=http%3A%2F%2Fh%3A1&code=c'],
    ['a bridge that only starts like wss', 'pirc://pair?bridge=wssx%3A%2F%2Fh%3A1&code=c'],
    ['text that is not a URL', 'scan me'],
  ])('when it has %s, then it is not a pairing link', (_case, text) => {
    expect(parsePairingLink(text)).toBeNull();
  });
});

describe('Given a client secret', () => {
  it('when it is 64 lowercase hex characters (32 bytes), then it is accepted', () => {
    expect(isClientSecret(SECRET)).toBe(true);
  });

  it.each([
    ['too short', 'ab'],
    ['uppercase', 'A'.repeat(64)],
    ['not a string', 7],
  ])('when it is %s, then it is refused', (_case, value) => {
    expect(isClientSecret(value)).toBe(false);
  });

  it('when it is sent, then it travels as a bearer Authorization header and reads back', () => {
    expect(authorizationHeader(SECRET)).toBe(`Bearer ${SECRET}`);
    expect(presentedSecret(authorizationHeader(SECRET))).toBe(SECRET);
    expect(presentedSecret(undefined)).toBeNull();
    expect(presentedSecret(`Basic ${SECRET}`)).toBeNull();
  });
});

describe('Given a pair request body', () => {
  it('when it has a code, a secret, and a device name, then it parses', () => {
    expect(parsePairRequest({ code: 'c0de', secret: SECRET, name: 'Pixel 9' })).toEqual({
      ok: true,
      request: { code: 'c0de', secret: SECRET, name: 'Pixel 9' },
    });
  });

  it.each([
    ['no code', { secret: SECRET, name: 'n' }],
    ['a malformed secret', { code: 'c', secret: 'short', name: 'n' }],
    ['no name', { code: 'c', secret: SECRET }],
    ['a name over 100 characters', { code: 'c', secret: SECRET, name: 'x'.repeat(101) }],
    ['an array', []],
  ])('when it has %s, then it is refused with a reason', (_case, value) => {
    const result = parsePairRequest(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
  });
});

describe('Given a pair response body', () => {
  it.each<[unknown]>([
    [{ ok: true, clientId: 'k3j2' }],
    ...PAIRING_ERROR_CODES.map((code): [unknown] => [{ ok: false, error: { code, message: 'm' } }]),
  ])('when it is %j, then it is accepted', (value) => {
    expect(isPairResponse(value)).toBe(true);
  });

  it.each([[{ ok: true }], [{ ok: false, error: { code: 'nope', message: 'm' } }], [null]])(
    'when it is %j, then it is refused',
    (value) => {
      expect(isPairResponse(value)).toBe(false);
    },
  );
});

describe('Given the protocol constants', () => {
  it('when pairing was added, then the protocol version became at least 2 and unpaired sockets close with 4401', () => {
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(2);
    expect(CLOSE_CODE_UNPAIRED).toBe(4401);
  });
});

describe('Given a secret an upgrade URL must carry for a WebView', () => {
  it('when the url has no query, then the secret is appended as the only parameter', () => {
    expect(webSocketUrlWithSecret('ws://100.72.3.4:8787', SECRET)).toBe(
      `ws://100.72.3.4:8787?secret=${SECRET}`,
    );
  });

  it('when the url already has a query, then the secret joins it', () => {
    expect(webSocketUrlWithSecret('ws://100.72.3.4:8787/?x=1', SECRET)).toBe(
      `ws://100.72.3.4:8787/?x=1&secret=${SECRET}`,
    );
  });

  it('when the url is read back, then the same secret comes out', () => {
    expect(secretFromUrlQuery(webSocketUrlWithSecret('ws://b:1', SECRET))).toBe(SECRET);
  });

  it('when the request target is only a path and query, then the secret still comes out', () => {
    expect(secretFromUrlQuery(`/?secret=${SECRET}`)).toBe(SECRET);
  });

  it('when there is no secret parameter, then nothing is presented', () => {
    expect(secretFromUrlQuery('ws://b:1/?other=1')).toBeNull();
    expect(secretFromUrlQuery('ws://b:1/')).toBeNull();
    expect(secretFromUrlQuery(undefined)).toBeNull();
    expect(secretFromUrlQuery('ws://b:1/?secret=')).toBeNull();
    expect(secretFromUrlQuery('ws://b:1/?secret=%20%20')).toBeNull();
  });

  it('when a secret holds characters that need escaping, then the round trip survives', () => {
    const odd = 'a&b=c?d'.padEnd(64, '0');
    expect(secretFromUrlQuery(webSocketUrlWithSecret('ws://b:1', odd))).toBe(odd);
  });
});
