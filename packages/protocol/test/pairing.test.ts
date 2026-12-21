import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
    assert.equal(PAIRING_LINK_SCHEME, 'pirc');
    assert.equal(link, 'pirc://pair?bridge=ws%3A%2F%2F100.101.102.103%3A7778&code=Xy_9-abc');
    assert.deepEqual(parsePairingLink(link), {
      bridgeUrl: 'ws://100.101.102.103:7778',
      code: 'Xy_9-abc',
    });
  });

  it('when the bridge address is IPv6, then it survives the round trip', () => {
    const link = formatPairingLink({ bridgeUrl: 'ws://[fd7a:115c:a1e0::1]:7778', code: 'c0de' });
    assert.equal(parsePairingLink(link)?.bridgeUrl, 'ws://[fd7a:115c:a1e0::1]:7778');
  });

  it('when the bridge is a wss:// URL (the relay route), then it survives the round trip', () => {
    const link = formatPairingLink({ bridgeUrl: 'wss://5.223.36.55', code: 'c0de' });
    assert.deepEqual(parsePairingLink(link), { bridgeUrl: 'wss://5.223.36.55', code: 'c0de' });
  });

  const notLinks: [string, string][] = [
    ['another scheme', 'https://pair?bridge=ws%3A%2F%2Fh%3A1&code=c'],
    ['another action', 'pirc://unpair?bridge=ws%3A%2F%2Fh%3A1&code=c'],
    ['no code', 'pirc://pair?bridge=ws%3A%2F%2Fh%3A1'],
    ['no bridge', 'pirc://pair?code=c'],
    ['a bridge that is neither ws:// nor wss://', 'pirc://pair?bridge=http%3A%2F%2Fh%3A1&code=c'],
    ['a bridge that only starts like wss', 'pirc://pair?bridge=wssx%3A%2F%2Fh%3A1&code=c'],
    ['text that is not a URL', 'scan me'],
  ];
  for (const [fault, text] of notLinks) {
    it(`when it has ${fault}, then it is not a pairing link`, () => {
      assert.equal(parsePairingLink(text), null);
    });
  }
});

describe('Given a client secret', () => {
  it('when it is 64 lowercase hex characters (32 bytes), then it is accepted', () => {
    assert.equal(isClientSecret(SECRET), true);
  });

  const refused: [string, unknown][] = [
    ['too short', 'ab'],
    ['uppercase', 'A'.repeat(64)],
    ['not a string', 7],
  ];
  for (const [fault, value] of refused) {
    it(`when it is ${fault}, then it is refused`, () => {
      assert.equal(isClientSecret(value), false);
    });
  }

  it('when it is sent, then it travels as a bearer Authorization header and reads back', () => {
    assert.equal(authorizationHeader(SECRET), `Bearer ${SECRET}`);
    assert.equal(presentedSecret(authorizationHeader(SECRET)), SECRET);
    assert.equal(presentedSecret(undefined), null);
    assert.equal(presentedSecret(`Basic ${SECRET}`), null);
  });
});

describe('Given a pair request body', () => {
  it('when it has a code, a secret, and a device name, then it parses', () => {
    assert.deepEqual(parsePairRequest({ code: 'c0de', secret: SECRET, name: 'Pixel 9' }), {
      ok: true,
      request: { code: 'c0de', secret: SECRET, name: 'Pixel 9' },
    });
  });

  const refused: [string, unknown][] = [
    ['no code', { secret: SECRET, name: 'n' }],
    ['a malformed secret', { code: 'c', secret: 'short', name: 'n' }],
    ['no name', { code: 'c', secret: SECRET }],
    ['a name over 100 characters', { code: 'c', secret: SECRET, name: 'x'.repeat(101) }],
    ['an array', []],
  ];
  for (const [fault, value] of refused) {
    it(`when it has ${fault}, then it is refused with a reason`, () => {
      const result = parsePairRequest(value);
      assert.equal(result.ok, false);
      assert.ok(result.reason.length > 0);
    });
  }
});

describe('Given a pair response body', () => {
  const accepted: unknown[] = [
    { ok: true, clientId: 'k3j2' },
    ...PAIRING_ERROR_CODES.map((code) => ({ ok: false, error: { code, message: 'm' } })),
  ];
  for (const value of accepted) {
    it(`when it is ${JSON.stringify(value)}, then it is accepted`, () => {
      assert.equal(isPairResponse(value), true);
    });
  }

  const refused: unknown[] = [
    { ok: true },
    { ok: false, error: { code: 'nope', message: 'm' } },
    null,
  ];
  for (const value of refused) {
    it(`when it is ${JSON.stringify(value)}, then it is refused`, () => {
      assert.equal(isPairResponse(value), false);
    });
  }
});

describe('Given the protocol constants', () => {
  it('when pairing was added, then the protocol version became at least 2 and unpaired sockets close with 4401', () => {
    const version: number = PROTOCOL_VERSION;
    assert.ok(version >= 2);
    assert.equal(CLOSE_CODE_UNPAIRED, 4401);
  });
});

describe('Given a secret an upgrade URL must carry for a WebView', () => {
  it('when the url has no query, then the secret is appended as the only parameter', () => {
    assert.equal(
      webSocketUrlWithSecret('ws://100.72.3.4:8787', SECRET),
      `ws://100.72.3.4:8787?secret=${SECRET}`,
    );
  });

  it('when the url already has a query, then the secret joins it', () => {
    assert.equal(
      webSocketUrlWithSecret('ws://100.72.3.4:8787/?x=1', SECRET),
      `ws://100.72.3.4:8787/?x=1&secret=${SECRET}`,
    );
  });

  it('when the url is read back, then the same secret comes out', () => {
    assert.equal(secretFromUrlQuery(webSocketUrlWithSecret('ws://b:1', SECRET)), SECRET);
  });

  it('when the request target is only a path and query, then the secret still comes out', () => {
    assert.equal(secretFromUrlQuery(`/?secret=${SECRET}`), SECRET);
  });

  it('when there is no secret parameter, then nothing is presented', () => {
    assert.equal(secretFromUrlQuery('ws://b:1/?other=1'), null);
    assert.equal(secretFromUrlQuery('ws://b:1/'), null);
    assert.equal(secretFromUrlQuery(undefined), null);
    assert.equal(secretFromUrlQuery('ws://b:1/?secret='), null);
    assert.equal(secretFromUrlQuery('ws://b:1/?secret=%20%20'), null);
  });

  it('when a secret holds characters that need escaping, then the round trip survives', () => {
    const odd = 'a&b=c?d'.padEnd(64, '0');
    assert.equal(secretFromUrlQuery(webSocketUrlWithSecret('ws://b:1', odd)), odd);
  });
});
