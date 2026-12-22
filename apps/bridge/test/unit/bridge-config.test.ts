import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  BridgeConfigError,
  DEFAULT_BRIDGE_HOST,
  DEFAULT_BRIDGE_PORT,
  loadBridgeConfig,
} from '../../src/config/bridge-config.js';
import { assertMatches, assertRejectsMatching, rejectionOf } from '../support/match.js';
import { testCertificate } from '../support/tls.js';

let dir: string;
let projectA: string;
let projectB: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'pirc-config-')));
  projectA = join(dir, 'project-a');
  projectB = join(dir, 'project-b');
  await mkdir(projectA);
  await mkdir(projectB);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Writes `config` as the bridge config file and returns its path. */
async function writeConfig(config: unknown): Promise<string> {
  const path = join(dir, 'bridge.json');
  await writeFile(path, typeof config === 'string' ? config : JSON.stringify(config));
  return path;
}

describe('Given a bridge config file', () => {
  it('when it lists only projects, then defaults fill in the host, port, state dir, and pi command', async () => {
    const config = await loadBridgeConfig(await writeConfig({ projects: [projectA] }), {
      HOME: '/home/someone',
    });
    assert.deepEqual(config, {
      projects: [projectA],
      host: DEFAULT_BRIDGE_HOST,
      port: DEFAULT_BRIDGE_PORT,
      stateDir: '/home/someone/.local/state/pirc',
      pi: { command: 'pi', args: [] },
    });
    assert.equal(DEFAULT_BRIDGE_HOST, '127.0.0.1');
  });

  it('when PIRC_PI_COMMAND is set and the file names no pi command, then the variable is used', async () => {
    const path = await writeConfig({ projects: [projectA] });
    const config = await loadBridgeConfig(path, { PIRC_PI_COMMAND: '/opt/pi/bin/pi' });
    assert.equal(config.pi.command, '/opt/pi/bin/pi');
  });

  it('when every field is given, then each is used, and the file wins over PIRC_PI_COMMAND', async () => {
    const path = await writeConfig({
      projects: [projectA, projectB],
      host: '::1',
      port: 0,
      stateDir: join(dir, 'state'),
      pi: { command: '/usr/bin/pi', args: ['--offline'] },
    });
    const config = await loadBridgeConfig(path, {
      PIRC_PI_COMMAND: 'ignored',
      PIRC_STATE_DIR: '/x',
    });
    assert.deepEqual(config, {
      projects: [projectA, projectB],
      host: '::1',
      port: 0,
      stateDir: join(dir, 'state'),
      pi: { command: '/usr/bin/pi', args: ['--offline'] },
    });
  });

  it('when a project is a symlink or listed twice, then it is resolved and kept once', async () => {
    const link = join(dir, 'link-to-a');
    await symlink(projectA, link);
    const config = await loadBridgeConfig(
      await writeConfig({ projects: [link, `${projectA}/`, projectA] }),
      {},
    );
    assert.deepEqual(config.projects, [projectA]);
  });

  const refused: [string, unknown, RegExp][] = [
    ['is not JSON', '{ projects: ', /not valid JSON/],
    ['is not an object', '[]', /must be a JSON object/],
    ['has no projects', {}, /"projects" must be a non-empty array/],
    ['has an empty project list', { projects: [] }, /"projects" must be a non-empty array/],
    ['lists a relative project', { projects: ['relative/dir'] }, /must be an absolute path/],
    ['lists a missing project', { projects: ['/definitely/not/here'] }, /does not exist/],
    ['has a non-integer port', { projects: ['PROJECT_A'], port: 1.5 }, /"port" must be an integer/],
    [
      'has an out-of-range port',
      { projects: ['PROJECT_A'], port: 70000 },
      /"port" must be an integer/,
    ],
    [
      'binds every interface',
      { projects: ['PROJECT_A'], host: '0.0.0.0' },
      /"host" must be a loopback address, a Tailscale address, or "tailscale"/,
    ],
    [
      'binds a LAN address',
      { projects: ['PROJECT_A'], host: '192.168.1.20' },
      /"host" must be a loopback address, a Tailscale address, or "tailscale"/,
    ],
    [
      'has a relative state dir',
      { projects: ['PROJECT_A'], stateDir: 'state' },
      /"stateDir" must be an absolute path/,
    ],
    [
      'passes a session flag to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--no-session'] } },
      /"--no-session" is managed by the bridge/,
    ],
    [
      'passes --mode to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--mode', 'json'] } },
      /"--mode" is managed by the bridge/,
    ],
    [
      'passes --tools to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--tools', 'x'] } },
      /"--tools" is managed by the bridge/,
    ],
    [
      'passes -t to pi',
      { projects: ['PROJECT_A'], pi: { args: ['-t', 'x'] } },
      /"-t" is managed by the bridge/,
    ],
    [
      'passes --no-tools to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--no-tools', 'x'] } },
      /"--no-tools" is managed by the bridge/,
    ],
    [
      'passes --exclude-tools to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--exclude-tools', 'x'] } },
      /"--exclude-tools" is managed by the bridge/,
    ],
    [
      'passes --extension to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--extension', 'x'] } },
      /"--extension" is managed by the bridge/,
    ],
    [
      'passes -e to pi',
      { projects: ['PROJECT_A'], pi: { args: ['-e', 'x'] } },
      /"-e" is managed by the bridge/,
    ],
    [
      'passes --no-extensions to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--no-extensions', 'x'] } },
      /"--no-extensions" is managed by the bridge/,
    ],
    [
      'passes --no-mcp to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--no-mcp', 'x'] } },
      /"--no-mcp" is managed by the bridge/,
    ],
    [
      'passes --approve to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--approve', 'x'] } },
      /"--approve" is managed by the bridge/,
    ],
    [
      'passes -a to pi',
      { projects: ['PROJECT_A'], pi: { args: ['-a', 'x'] } },
      /"-a" is managed by the bridge/,
    ],
    [
      'passes --no-approve to pi',
      { projects: ['PROJECT_A'], pi: { args: ['--no-approve', 'x'] } },
      /"--no-approve" is managed by the bridge/,
    ],
    [
      'gives non-string pi args',
      { projects: ['PROJECT_A'], pi: { args: [1] } },
      /"pi.args" must be an array of strings/,
    ],
  ];
  for (const [fault, raw, message] of refused) {
    it(`when it ${fault}, then loading fails with a message saying why`, async () => {
      const resolved: unknown =
        typeof raw === 'string'
          ? raw
          : JSON.parse(JSON.stringify(raw).replace('PROJECT_A', projectA));
      const path = await writeConfig(resolved);
      const error = await rejectionOf(loadBridgeConfig(path, {}));
      assert.ok(error instanceof BridgeConfigError, `a BridgeConfigError, not ${String(error)}`);
      assert.match(error.message, message);
      assert.ok(error.message.includes(path), `${error.message} names the file`);
    });
  }

  const stateDirs: [string, NodeJS.ProcessEnv, string][] = [
    [
      'PIRC_STATE_DIR',
      { PIRC_STATE_DIR: '/var/pirc', XDG_STATE_HOME: '/xdg', HOME: '/h' },
      '/var/pirc',
    ],
    ['XDG_STATE_HOME', { XDG_STATE_HOME: '/xdg', HOME: '/h' }, '/xdg/pirc'],
  ];
  for (const [name, env, expected] of stateDirs) {
    it(`when ${name} is set and the file names no state dir, then it decides the state dir`, async () => {
      const config = await loadBridgeConfig(await writeConfig({ projects: [projectA] }), env);
      assert.equal(config.stateDir, expected);
    });
  }

  const hosts: [string, string][] = [
    ['a Tailscale IPv4 address', '100.101.102.103'],
    ['a Tailscale IPv6 address', 'fd7a:115c:a1e0::5'],
  ];
  for (const [kind, host] of hosts) {
    it(`when the host is ${kind}, then it is used as given`, async () => {
      const config = await loadBridgeConfig(await writeConfig({ projects: [projectA], host }), {});
      assert.equal(config.host, host);
    });
  }

  it('when the host is "tailscale", then it becomes this machine\'s Tailscale IPv4 address', async () => {
    const path = await writeConfig({ projects: [projectA], host: 'tailscale' });
    const config = await loadBridgeConfig(
      path,
      {},
      {
        networkInterfaces: () => ({
          lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
          wlan0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
          tailscale0: [
            { address: 'fd7a:115c:a1e0::5', family: 'IPv6', internal: false },
            { address: '100.101.102.103', family: 'IPv4', internal: false },
          ],
        }),
      },
    );
    assert.equal(config.host, '100.101.102.103');
  });

  it('when the host is "tailscale" but Tailscale is not up, then loading fails saying so', async () => {
    const path = await writeConfig({ projects: [projectA], host: 'tailscale' });
    await assertRejectsMatching(
      loadBridgeConfig(
        path,
        {},
        {
          networkInterfaces: () => ({
            lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
          }),
        },
      ),
      /no Tailscale address.*tailscale up/,
    );
  });

  it('when a project is a file, then loading fails', async () => {
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x');
    await assertRejectsMatching(
      loadBridgeConfig(await writeConfig({ projects: [file] }), {}),
      /is not a directory/,
    );
  });

  it('when the file does not exist, then loading fails naming the path', async () => {
    const missing = join(dir, 'missing.json');
    await assertRejectsMatching(loadBridgeConfig(missing, {}), new RegExp(`^.*${missing}`));
  });
});

describe('Given a bridge config that serves TLS (PLAN.md, Decisions: Transport)', () => {
  const cert = testCertificate('first');

  it('when "tls" names a certificate and a key, then they are what the bridge serves', async () => {
    const path = await writeConfig({
      projects: [projectA],
      tls: { cert: cert.certFile, key: cert.keyFile },
    });
    const config = await loadBridgeConfig(path, {});
    assert.deepEqual(config.tls, { certFile: cert.certFile, keyFile: cert.keyFile });
    assert.equal(config.publicUrl, undefined);
  });

  it('when "publicUrl" is a wss:// URL next to "tls", then it is kept as the address phones pair with', async () => {
    const path = await writeConfig({
      projects: [projectA],
      tls: { cert: cert.certFile, key: cert.keyFile },
      publicUrl: 'wss://5.223.36.55',
    });
    assertMatches(await loadBridgeConfig(path, {}), { publicUrl: 'wss://5.223.36.55' });
  });

  it('when a file has no "tls", then the bridge config has neither tls nor publicUrl', async () => {
    const config = await loadBridgeConfig(await writeConfig({ projects: [projectA] }), {});
    assert.equal('tls' in config, false);
    assert.equal('publicUrl' in config, false);
  });

  const refused: [string, Record<string, unknown>, RegExp][] = [
    ['"tls" is not an object', { tls: 'yes' }, /"tls" must be an object/],
    [
      'the certificate path is relative',
      { tls: { cert: 'cert.pem', key: '/k.pem' } },
      /"tls.cert" must be an absolute path/,
    ],
    ['the key is missing', { tls: { cert: '/c.pem' } }, /"tls.key" must be an absolute path/],
    [
      'the certificate cannot be read',
      { tls: { cert: '/nowhere/cert.pem', key: '/nowhere/key.pem' } },
      /"tls.cert" cannot be read/,
    ],
  ];
  for (const [fault, fields, message] of refused) {
    it(`when ${fault}, then loading fails saying so`, async () => {
      const path = await writeConfig({ projects: [projectA], ...fields });
      await assertRejectsMatching(loadBridgeConfig(path, {}), message);
    });
  }

  it('when "publicUrl" is given without "tls", then loading fails: the internet route must be TLS to the bridge', async () => {
    const path = await writeConfig({ projects: [projectA], publicUrl: 'wss://5.223.36.55' });
    await assertRejectsMatching(loadBridgeConfig(path, {}), /"publicUrl" needs "tls"/);
  });

  const badUrls: [string | number, string][] = [
    ['ws://5.223.36.55', 'ws://5.223.36.55'],
    ['https://5.223.36.55', 'https://5.223.36.55'],
    ['wss://', 'wss://'],
    [42, '42'],
  ];
  for (const [publicUrl, shown] of badUrls) {
    it(`when "publicUrl" is ${shown}, then loading fails`, async () => {
      const path = await writeConfig({
        projects: [projectA],
        tls: { cert: cert.certFile, key: cert.keyFile },
        publicUrl,
      });
      await assertRejectsMatching(loadBridgeConfig(path, {}), /"publicUrl" must be a wss:\/\/ URL/);
    });
  }
});
