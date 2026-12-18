import { randomBytes } from 'node:crypto';
import type { PairingStore } from '../../src/pairing/pairing-store.js';

/**
 * Pairs a new client directly through `store` (the same path `POST /pair`
 * takes) and returns its secret, for tests whose subject is not pairing.
 */
export async function pairTestClient(store: PairingStore, name = 'test phone'): Promise<string> {
  const secret = randomBytes(32).toString('hex');
  const { code } = await store.issueCode();
  const result = await store.redeem({ code, secret, name });
  if (!result.ok) throw new Error(`test pairing failed: ${result.code}`);
  return secret;
}
