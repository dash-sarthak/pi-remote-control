import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { BridgeClient, pairWithBridge } from '../../src/index.js';
import {
  nodeRandom,
  startTestBridge,
  tlsSocket,
  tlsTestFetch,
  type TestBridge,
} from '../support/test-bridge.js';
import { untilEqual } from '../support/wait.js';

let bridge: TestBridge;
let client: BridgeClient | undefined;

// One bridge for the file, serving TLS: the only case here needs a TLS server,
// which the plain-bridge pairing spec cannot share (issue #68).
before(async () => {
  bridge = await startTestBridge(undefined, { tls: true });
});

after(async () => {
  client?.close();
  await bridge.dispose();
});

const options = { name: 'Test phone', fetch: tlsTestFetch, getRandomValues: nodeRandom };

describe('Given a bridge serving TLS (the relay route, PLAN.md phase 11)', () => {
  it('when the phone redeems its wss:// link, then it pairs over https:// and connects over wss://', async () => {
    const link = await bridge.pairingLink();
    assert.ok(link.includes(encodeURIComponent('wss://127.0.0.1:')));

    const paired = await pairWithBridge(link, options);
    assert.equal(paired.bridgeUrl, bridge.url);

    client = new BridgeClient({
      url: paired.bridgeUrl,
      secret: paired.secret,
      openSocket: tlsSocket,
      fetch: tlsTestFetch,
    });
    await untilEqual(() => client?.state.status, 'open');
  });
});
