import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePairingLink } from '@pirc/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PairingStore } from '../src/pairing/pairing-store.js';
import { pairTestClient } from './support/pairing.js';
import { testCertificate } from './support/tls.js';

const certificate = testCertificate('first');
const tlsFields = { cert: certificate.certFile, key: certificate.keyFile };

const BRIDGE_DIR = fileURLToPath(new URL('..', import.meta.url));

let root: string;
let stateDir: string;
let config: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-pair-cli-')));
  stateDir = join(root, 'state');
  await mkdir(join(root, 'project'));
  config = await writeConfig({ port: 7790 });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeConfig(fields: Record<string, unknown>): Promise<string> {
  const path = join(root, 'bridge.json');
  await writeFile(path, JSON.stringify({ projects: [join(root, 'project')], stateDir, ...fields }));
  return path;
}

/** Runs `pnpm pair` exactly as RUNBOOK.md documents it. */
async function pair(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        'pnpm',
        ['--silent', 'pair', ...args],
        { cwd: BRIDGE_DIR, env, timeout: 60_000 },
        (error, stdout, stderr) => {
          const status = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
          resolve({ status, stdout, stderr });
        },
      );
    },
  );
  const logs = result.stderr
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr, logs };
}

function linkIn(stdout: string): string {
  const line = stdout.split('\n').find((text) => text.startsWith('pirc://pair?'));
  if (line === undefined) throw new Error(`no pairing link in:\n${stdout}`);
  return line;
}

describe('pair: let a phone pair with the bridge', () => {
  it('when run with a config, then it prints a QR code and a one-time link that pairs a phone', async () => {
    const run = await pair(['--config', config]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/[▀▄█]/);
    const link = parsePairingLink(linkIn(run.stdout));
    expect(link?.bridgeUrl).toBe('ws://127.0.0.1:7790');

    const store = new PairingStore({ stateDir });
    const secret = randomBytes(32).toString('hex');
    const redeemed = await store.redeem({ code: link?.code ?? '', secret, name: 'phone' });
    expect(redeemed.ok).toBe(true);
    expect(run.stderr).not.toContain(link?.code);
  });

  it('when the bridge listens on loopback, then it warns that a phone needs adb reverse or an emulator', async () => {
    const run = await pair(['--config', config]);
    expect(run.logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        msg: expect.stringContaining('adb reverse') as unknown,
      }),
    );
  });

  it('when --url is given, then the link points there instead', async () => {
    const run = await pair(['--config', config, '--url', 'ws://100.101.102.103:7790']);
    expect(parsePairingLink(linkIn(run.stdout))?.bridgeUrl).toBe('ws://100.101.102.103:7790');
  });

  it('when --url is a wss:// URL, then the link points there', async () => {
    const run = await pair(['--config', config, '--url', 'wss://5.223.36.55']);
    expect(run.exitCode).toBe(0);
    expect(parsePairingLink(linkIn(run.stdout))?.bridgeUrl).toBe('wss://5.223.36.55');
  });

  it('when --url is neither ws:// nor wss://, then it exits 2 saying so', async () => {
    const run = await pair(['--config', config, '--url', 'https://5.223.36.55']);
    expect(run.exitCode).toBe(2);
    expect(run.logs).toContainEqual(
      expect.objectContaining({
        reason: expect.stringContaining('ws:// or wss://') as unknown,
      }),
    );
  });

  it('when the config has a publicUrl, then the link points there and no loopback warning is given', async () => {
    const run = await pair([
      '--config',
      await writeConfig({ port: 7790, tls: tlsFields, publicUrl: 'wss://5.223.36.55' }),
    ]);
    expect(run.exitCode).toBe(0);
    expect(parsePairingLink(linkIn(run.stdout))?.bridgeUrl).toBe('wss://5.223.36.55');
    expect(run.logs.filter((line) => line.level === 'warn')).toEqual([]);
  });

  it('when the config has tls but no publicUrl, then the link is the wss:// address of host and port', async () => {
    const run = await pair(['--config', await writeConfig({ port: 7790, tls: tlsFields })]);
    expect(parsePairingLink(linkIn(run.stdout))?.bridgeUrl).toBe('wss://127.0.0.1:7790');
  });

  it('when PIRC_BRIDGE_CONFIG names the config, then no --config is needed', async () => {
    const run = await pair([], { ...process.env, PIRC_BRIDGE_CONFIG: config });
    expect(run.exitCode).toBe(0);
    expect(linkIn(run.stdout)).toContain('code=');
  });

  it('when --list is given, then each paired client is printed as one JSON line', async () => {
    const store = new PairingStore({ stateDir });
    await pairTestClient(store, 'Pixel 9');
    await pairTestClient(store, 'tablet');
    const run = await pair(['--config', config, '--list']);
    expect(run.exitCode).toBe(0);
    const lines = run.stdout
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual(await store.listClients());
    expect(lines.map((line) => line.name)).toEqual(['Pixel 9', 'tablet']);
  });

  it('when --revoke names a client, then it is unpaired; an unknown id exits 1', async () => {
    const store = new PairingStore({ stateDir });
    const secret = await pairTestClient(store, 'lost phone');
    const [client] = await store.listClients();

    const revoked = await pair(['--config', config, '--revoke', client?.id ?? '']);
    expect(revoked.exitCode).toBe(0);
    await expect(store.authorize(secret)).resolves.toBeUndefined();

    const unknown = await pair(['--config', config, '--revoke', 'nope']);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.logs).toContainEqual(
      expect.objectContaining({ level: 'error', msg: 'no paired client has that id' }),
    );
  });

  it('when no config is given, then it logs the usage and exits 2', async () => {
    const run = await pair([], { ...process.env, PIRC_BRIDGE_CONFIG: '' });
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toContain('usage: pair');
  });

  it('when the config picks a random port and no --url is given, then it exits 2 saying why', async () => {
    const run = await pair(['--config', await writeConfig({ port: 0 })]);
    expect(run.exitCode).toBe(2);
    expect(run.logs).toContainEqual(
      expect.objectContaining({ reason: expect.stringContaining('fixed "port"') as unknown }),
    );
  });
});
