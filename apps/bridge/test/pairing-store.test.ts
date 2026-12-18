import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_PAIRING_FAILURES,
  PAIRING_CODE_TTL_MS,
  PairingStore,
} from '../src/pairing/pairing-store.js';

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
    await expect(pairing.authorize(newSecret())).resolves.toBeUndefined();
    await expect(pairing.authorize(null)).resolves.toBeUndefined();
    await expect(pairing.listClients()).resolves.toEqual([]);
  });

  it('when a phone redeems an issued code, then its secret is authorized and it is listed by name', async () => {
    const pairing = store();
    const { code, expiresAt } = await pairing.issueCode();
    expect(expiresAt).toBe(clock + PAIRING_CODE_TTL_MS);
    const secret = newSecret();

    const redeemed = await pairing.redeem({ code, secret, name: 'Pixel 9' });
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;

    const client = { id: redeemed.clientId, name: 'Pixel 9', pairedAt: '2026-12-18T12:00:00.000Z' };
    await expect(pairing.authorize(secret)).resolves.toEqual(client);
    await expect(pairing.authorize(newSecret())).resolves.toBeUndefined();
    await expect(pairing.listClients()).resolves.toEqual([client]);
    await expect(pairing.isPaired(redeemed.clientId)).resolves.toBe(true);
  });

  it('when the bridge restarts, then earlier pairings still hold', async () => {
    const { code } = await store().issueCode();
    const secret = newSecret();
    await store().redeem({ code, secret, name: 'phone' });
    await expect(store().authorize(secret)).resolves.toMatchObject({ name: 'phone' });
  });

  it('when a code is used twice, then the second use is refused', async () => {
    const pairing = store();
    const { code } = await pairing.issueCode();
    await pairing.redeem({ code, secret: newSecret(), name: 'first' });
    await expect(pairing.redeem({ code, secret: newSecret(), name: 'second' })).resolves.toEqual({
      ok: false,
      code: 'invalid_code',
    });
  });

  it('when a code is redeemed after it expired, then it is refused', async () => {
    const pairing = store();
    const { code } = await pairing.issueCode();
    clock += PAIRING_CODE_TTL_MS + 1;
    await expect(pairing.redeem({ code, secret: newSecret(), name: 'late' })).resolves.toEqual({
      ok: false,
      code: 'invalid_code',
    });
  });

  it('when several codes are waiting, then each one works once', async () => {
    const pairing = store();
    const first = await pairing.issueCode();
    const second = await pairing.issueCode();
    expect((await pairing.redeem({ code: second.code, secret: newSecret(), name: 'b' })).ok).toBe(
      true,
    );
    expect((await pairing.redeem({ code: first.code, secret: newSecret(), name: 'a' })).ok).toBe(
      true,
    );
  });

  it(`when ${MAX_PAIRING_FAILURES} wrong codes arrive in a row, then pairing locks, even for a right code`, async () => {
    const pairing = store();
    const { code } = await pairing.issueCode();
    for (let attempt = 0; attempt < MAX_PAIRING_FAILURES; attempt++) {
      await expect(
        pairing.redeem({ code: `wrong-${attempt}`, secret: newSecret(), name: 'x' }),
      ).resolves.toEqual({ ok: false, code: 'invalid_code' });
    }
    await expect(pairing.redeem({ code, secret: newSecret(), name: 'x' })).resolves.toEqual({
      ok: false,
      code: 'pairing_locked',
    });
    expect((await store().redeem({ code, secret: newSecret(), name: 'after restart' })).ok).toBe(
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
      expect((await pairing.redeem({ code, secret: newSecret(), name: 'x' })).ok).toBe(true);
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

    await expect(pairing.revoke(dropped.clientId)).resolves.toBe(true);
    await expect(pairing.revoke(dropped.clientId)).resolves.toBe(false);
    await expect(pairing.authorize(drop)).resolves.toBeUndefined();
    await expect(pairing.isPaired(dropped.clientId)).resolves.toBe(false);
    await expect(pairing.authorize(keep)).resolves.toMatchObject({ name: 'keep' });
  });

  it('when pairings are stored, then only the owner can read them and no secret or code is written', async () => {
    const pairing = store();
    const secret = newSecret();
    const { code } = await pairing.issueCode();
    const pending = await pairing.issueCode();
    await pairing.redeem({ code, secret, name: 'phone' });

    expect((await stat(stateDir)).mode & 0o777).toBe(0o700);
    const files = await readdir(stateDir);
    expect(files.sort()).toEqual(['clients.json', 'pairing-codes.json']);
    for (const file of files) {
      const path = join(stateDir, file);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const text = await readFile(path, 'utf8');
      expect(text).not.toContain(secret);
      expect(text).not.toContain(code);
      expect(text).not.toContain(pending.code);
    }
  });
});
