import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';
import { formatPairingLink } from '@pirc/protocol';
import { httpBaseOf, pairWithBridge, PairingError } from '../../src/index.js';

/** The phone as `pairWithBridge` sees it, without a bridge: Node's fetch and CSPRNG. */
const options = { name: 'Test phone', fetch, getRandomValues: randomFillSync };

let junk: Server | undefined;

after(async () => {
  if (junk !== undefined) {
    await new Promise<void>((resolve) => {
      junk?.close(() => {
        resolve();
      });
    });
  }
  junk = undefined;
});

/** Asserts that `pairing` fails with a `PairingError` carrying `code`. */
async function assertPairingError(pairing: Promise<unknown>, code: string): Promise<void> {
  const error = await pairing.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof PairingError, `a PairingError, not ${String(error)}`);
  assert.equal(error.code, code);
}

describe('Given something that is not a usable pairing link', () => {
  const notLinks: [string, string][] = [
    ['plain text', 'hello'],
    ['another app', 'https://example.com/pair?code=x'],
  ];
  for (const [kind, text] of notLinks) {
    it(`when it is ${kind}, then pairing fails with invalid_link before any request`, async () => {
      await assertPairingError(pairWithBridge(text, options), 'invalid_link');
    });
  }

  it('when the bridge in the link is unreachable, then pairing fails with unreachable', async () => {
    const link = formatPairingLink({ bridgeUrl: 'ws://127.0.0.1:1', code: 'c0de' });
    await assertPairingError(pairWithBridge(link, options), 'unreachable');
  });

  it('when the address answers with something that is not a pairing answer, then pairing fails with unexpected_response', async () => {
    junk = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"hello":"world"}');
    });
    await new Promise<void>((resolve) => junk?.listen(0, '127.0.0.1', resolve));
    const port = (junk.address() as AddressInfo).port;
    const link = formatPairingLink({ bridgeUrl: `ws://127.0.0.1:${port}`, code: 'c0de' });
    await assertPairingError(pairWithBridge(link, options), 'unexpected_response');
  });
});

describe('Given a bridge URL', () => {
  const endpoints: [string, string][] = [
    ['ws://127.0.0.1:7778', 'http://127.0.0.1:7778'],
    ['wss://5.223.36.55', 'https://5.223.36.55'],
    ['wss://5.223.36.55:8443', 'https://5.223.36.55:8443'],
  ];
  for (const [bridgeUrl, httpBase] of endpoints) {
    it(`when it is ${bridgeUrl}, then its HTTP endpoints are at ${httpBase}`, () => {
      assert.equal(httpBaseOf(bridgeUrl), httpBase);
    });
  }
});
