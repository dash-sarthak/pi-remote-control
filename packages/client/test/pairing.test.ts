import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { formatPairingLink, isClientSecret } from '@pirc/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { BridgeClient, httpBaseOf, pairWithBridge, PairingError } from '../src/index.js';
import {
  nodeRandom,
  nodeSocket,
  startTestBridge,
  tlsSocket,
  tlsTestFetch,
  type TestBridge,
} from './support/test-bridge.js';

let bridge: TestBridge | undefined;
let client: BridgeClient | undefined;
let junk: Server | undefined;

afterEach(async () => {
  client?.close();
  await bridge?.dispose();
  await new Promise<void>((resolve) => {
    if (junk === undefined) resolve();
    else
      junk.close(() => {
        resolve();
      });
  });
  bridge = undefined;
  client = undefined;
  junk = undefined;
});

const options = { name: 'Test phone', fetch, getRandomValues: nodeRandom };

async function expectPairingError(pairing: Promise<unknown>, code: string): Promise<void> {
  await expect(pairing).rejects.toBeInstanceOf(PairingError);
  await expect(pairing).rejects.toMatchObject({ code });
}

describe('Given a pairing link from a running bridge', () => {
  it('when the phone redeems it, then it gets a fresh secret that opens a connection', async () => {
    bridge = await startTestBridge();
    const paired = await pairWithBridge(await bridge.pairingLink(), options);

    expect(paired.bridgeUrl).toBe(bridge.url);
    expect(isClientSecret(paired.secret)).toBe(true);
    await expect(bridge.pairing.listClients()).resolves.toEqual([
      expect.objectContaining({ id: paired.clientId, name: 'Test phone' }),
    ]);

    client = new BridgeClient({
      url: paired.bridgeUrl,
      secret: paired.secret,
      openSocket: nodeSocket,
      fetch,
    });
    await expect.poll(() => client?.state.status).toBe('open');
  });

  it('when two phones pair, then each gets its own secret', async () => {
    bridge = await startTestBridge();
    const first = await pairWithBridge(await bridge.pairingLink(), options);
    const second = await pairWithBridge(await bridge.pairingLink(), options);
    expect(first.secret).not.toBe(second.secret);
  });

  it('when the same link is used twice, then the second attempt fails with invalid_code', async () => {
    bridge = await startTestBridge();
    const link = await bridge.pairingLink();
    await pairWithBridge(link, options);
    await expectPairingError(pairWithBridge(link, options), 'invalid_code');
  });
});

describe('Given something that is not a usable pairing link', () => {
  it.each([
    ['plain text', 'hello'],
    ['another app', 'https://example.com/pair?code=x'],
  ])(
    'when it is %s, then pairing fails with invalid_link before any request',
    async (_case, text) => {
      await expectPairingError(pairWithBridge(text, options), 'invalid_link');
    },
  );

  it('when the bridge in the link is unreachable, then pairing fails with unreachable', async () => {
    const link = formatPairingLink({ bridgeUrl: 'ws://127.0.0.1:1', code: 'c0de' });
    await expectPairingError(pairWithBridge(link, options), 'unreachable');
  });

  it('when the address answers with something that is not a pairing answer, then pairing fails with unexpected_response', async () => {
    junk = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"hello":"world"}');
    });
    await new Promise<void>((resolve) => junk?.listen(0, '127.0.0.1', resolve));
    const port = (junk.address() as AddressInfo).port;
    const link = formatPairingLink({ bridgeUrl: `ws://127.0.0.1:${port}`, code: 'c0de' });
    await expectPairingError(pairWithBridge(link, options), 'unexpected_response');
  });
});

describe('Given a bridge serving TLS (the relay route, PLAN.md phase 11)', () => {
  it('when the phone redeems its wss:// link, then it pairs over https:// and connects over wss://', async () => {
    bridge = await startTestBridge(undefined, { tls: true });
    const link = await bridge.pairingLink();
    expect(link).toContain(encodeURIComponent('wss://127.0.0.1:'));

    const paired = await pairWithBridge(link, { ...options, fetch: tlsTestFetch });
    expect(paired.bridgeUrl).toBe(bridge.url);

    client = new BridgeClient({
      url: paired.bridgeUrl,
      secret: paired.secret,
      openSocket: tlsSocket,
      fetch: tlsTestFetch,
    });
    await expect.poll(() => client?.state.status).toBe('open');
  });

  it.each([
    ['ws://127.0.0.1:7778', 'http://127.0.0.1:7778'],
    ['wss://5.223.36.55', 'https://5.223.36.55'],
    ['wss://5.223.36.55:8443', 'https://5.223.36.55:8443'],
  ])('when the bridge URL is %s, then its HTTP endpoints are at %s', (bridgeUrl, httpBase) => {
    expect(httpBaseOf(bridgeUrl)).toBe(httpBase);
  });
});
