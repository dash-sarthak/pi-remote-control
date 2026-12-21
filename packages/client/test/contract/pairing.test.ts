import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { isClientSecret } from '@pirc/protocol';
import { BridgeClient, pairWithBridge, PairingError } from '../../src/index.js';
import {
  nodeRandom,
  nodeSocket,
  startTestBridge,
  type TestBridge,
} from '../support/test-bridge.js';
import { untilEqual } from '../support/wait.js';

let bridge: TestBridge;
let client: BridgeClient | undefined;

// One bridge for the file (issue #68); each case resets it on the way out, so
// the pairing store it inspects holds only its own phones.
before(async () => {
  bridge = await startTestBridge();
});

after(async () => {
  await bridge.dispose();
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await bridge.reset();
});

const options = { name: 'Test phone', fetch, getRandomValues: nodeRandom };

describe('Given a pairing link from a running bridge', () => {
  it('when the phone redeems it, then it gets a fresh secret that opens a connection', async () => {
    const paired = await pairWithBridge(await bridge.pairingLink(), options);

    assert.equal(paired.bridgeUrl, bridge.url);
    assert.equal(isClientSecret(paired.secret), true);
    const clients = await bridge.pairing.listClients();
    assert.equal(clients.length, 1);
    const [only] = clients;
    assert.ok(only !== undefined);
    assert.equal(only.id, paired.clientId);
    assert.equal(only.name, 'Test phone');

    client = new BridgeClient({
      url: paired.bridgeUrl,
      secret: paired.secret,
      openSocket: nodeSocket,
      fetch,
    });
    await untilEqual(() => client?.state.status, 'open');
  });

  it('when two phones pair, then each gets its own secret', async () => {
    const first = await pairWithBridge(await bridge.pairingLink(), options);
    const second = await pairWithBridge(await bridge.pairingLink(), options);
    assert.notEqual(first.secret, second.secret);
  });

  it('when the same link is used twice, then the second attempt fails with invalid_code', async () => {
    const link = await bridge.pairingLink();
    await pairWithBridge(link, options);
    const error = await pairWithBridge(link, options).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    assert.ok(error instanceof PairingError, `a PairingError, not ${String(error)}`);
    assert.equal(error.code, 'invalid_code');
  });
});
