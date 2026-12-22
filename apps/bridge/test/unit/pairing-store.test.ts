import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  MAX_PAIRING_FAILURES,
  PAIRING_CODE_TTL_MS,
  PairingStore,
} from '../../src/pairing/pairing-store.js';
import { assertMatches } from '../support/match.js';

let root: string;
let stateDir: string;
let clock: number;
const now = (): number => clock;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pirc-pairing-'));
  stateDir = join(root, 'state');
  clock = Date.parse('2026-12-18T12:00:00.000Z');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const newSecret = (): string => randomBytes(32).toString('hex');

function store(): PairingStore {
  return new PairingStore({ stateDir, now });
}

describe('Given a fresh pairing store', () => {
  it('when no one has paired, then no secret is authorized and no client is listed', async () => {
    const pairing = store();
    assert.equal(await pairing.authorize(newSecret()), undefined);
    assert.equal(await pairing.authorize(null), undefined);
    assert.deepEqual(await pairing.listClients(), []);
  });

  it('when a phone redeems an issued code, then its secret is authorized and it is listed by name', async () => {
    const pairing = store();
    const { code, expiresAt } = await pairing.issueCode();
    assert.equal(expiresAt, clock + PAIRING_CODE_TTL_MS);
    const secret = newSecret();

    const redeemed = await pairing.redeem({ code, secret, name: 'Pixel 9' });
    assert.equal(redeemed.ok, true);

    const client = { id: redeemed.clientId, name: 'Pixel 9', pairedAt: '2026-12-18T12:00:00.000Z' };
    assert.deepEqual(await pairing.authorize(secret), client);
    assert.equal(await pairing.authorize(newSecret()), undefined);
    assert.deepEqual(await pairing.listClients(), [client]);
    assert.equal(await pairing.isPaired(redeemed.clientId), true);
  });

  it('when the bridge restarts, then earlier pairings still hold', async () => {
    const { code } = await store().issueCode();
    const secret = newSecret();
    await store().redeem({ code, secret, name: 'phone' });
    assertMatches(await store().authorize(secret), { name: 'phone' });
  });

  it('when a code is used twice, then the second use is refused', async () => {
    const pairing = store();
    const { code } = await pairing.issueCode();
    await pairing.redeem({ code, secret: newSecret(), name: 'first' });
    assert.deepEqual(await pairing.redeem({ code, secret: newSecret(), name: 'second' }), {
      ok: false,
      code: 'invalid_code',
    });
  });

  it('when a code is redeemed after it expired, then it is refused', async () => {
    const pairing = store();
    const { code } = await pairing.issueCode();
    clock += PAIRING_CODE_TTL_MS + 1;
    assert.deepEqual(await pairing.redeem({ code, secret: newSecret(), name: 'late' }), {
      ok: false,
      code: 'invalid_code',
    });
  });

  it('when several codes are waiting, then each one works once', async () => {
    const pairing = store();
    const first = await pairing.issueCode();
    const second = await pairing.issueCode();
    assert.equal(
      (await pairing.redeem({ code: second.code, secret: newSecret(), name: 'b' })).ok,
      true,
    );
    assert.equal(
      (await pairing.redeem({ code: first.code, secret: newSecret(), name: 'a' })).ok,
      true,
    );
  });

  it(`when ${MAX_PAIRING_FAILURES} wrong codes arrive in a row, then pairing locks, even for a right code`, async () => {
    const pairing = store();
    const { code } = await pairing.issueCode();
    for (let attempt = 0; attempt < MAX_PAIRING_FAILURES; attempt++) {
      assert.deepEqual(
        await pairing.redeem({ code: `wrong-${attempt}`, secret: newSecret(), name: 'x' }),
        { ok: false, code: 'invalid_code' },
      );
    }
    assert.deepEqual(await pairing.redeem({ code, secret: newSecret(), name: 'x' }), {
      ok: false,
      code: 'pairing_locked',
    });
    assert.equal(
      (await store().redeem({ code, secret: newSecret(), name: 'after restart' })).ok,
      true,
    );
  });

  it('when a wrong code is followed by a right one, then the failure count starts over', async () => {
    const pairing = store();
    for (let round = 0; round < 2; round++) {
      for (let attempt = 0; attempt < MAX_PAIRING_FAILURES - 1; attempt++) {
        await pairing.redeem({ code: 'wrong', secret: newSecret(), name: 'x' });
      }
      const { code } = await pairing.issueCode();
      assert.equal((await pairing.redeem({ code, secret: newSecret(), name: 'x' })).ok, true);
    }
  });

  it('when a client is revoked, then its secret stops working and others keep working', async () => {
    const pairing = store();
    const keep = newSecret();
    const drop = newSecret();
    await pairing.redeem({ code: (await pairing.issueCode()).code, secret: keep, name: 'keep' });
    const dropped = await pairing.redeem({
      code: (await pairing.issueCode()).code,
      secret: drop,
      name: 'drop',
    });
    if (!dropped.ok) throw new Error('pairing failed');

    assert.equal(await pairing.revoke(dropped.clientId), true);
    assert.equal(await pairing.revoke(dropped.clientId), false);
    assert.equal(await pairing.authorize(drop), undefined);
    assert.equal(await pairing.isPaired(dropped.clientId), false);
    assertMatches(await pairing.authorize(keep), { name: 'keep' });
  });

  it('when pairings are stored, then only the owner can read them and no secret or code is written', async () => {
    const pairing = store();
    const secret = newSecret();
    const { code } = await pairing.issueCode();
    const pending = await pairing.issueCode();
    await pairing.redeem({ code, secret, name: 'phone' });

    assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
    const files = (await readdir(stateDir)).sort();
    assert.deepEqual(files, ['clients.json', 'pairing-codes.json']);
    for (const file of files) {
      const path = join(stateDir, file);
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      const text = await readFile(path, 'utf8');
      assert.equal(text.includes(secret), false, `${file} holds a secret`);
      assert.equal(text.includes(code), false, `${file} holds a code`);
      assert.equal(text.includes(pending.code), false, `${file} holds a pending code`);
    }
  });
});
