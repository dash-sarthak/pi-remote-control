import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BridgeConfigError,
  DEFAULT_BRIDGE_HOST,
  DEFAULT_BRIDGE_PORT,
  loadBridgeConfig,
} from '../src/config/bridge-config.js';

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
  it('when it lists only projects, then defaults fill in the host, port, and pi command', async () => {
    const config = await loadBridgeConfig(await writeConfig({ projects: [projectA] }), {});
    expect(config).toEqual({
      projects: [projectA],
      host: DEFAULT_BRIDGE_HOST,
      port: DEFAULT_BRIDGE_PORT,
      pi: { command: 'pi', args: [] },
    });
    expect(DEFAULT_BRIDGE_HOST).toBe('127.0.0.1');
  });

  it('when PIRC_PI_COMMAND is set and the file names no pi command, then the variable is used', async () => {
    const path = await writeConfig({ projects: [projectA] });
    const config = await loadBridgeConfig(path, { PIRC_PI_COMMAND: '/opt/pi/bin/pi' });
    expect(config.pi.command).toBe('/opt/pi/bin/pi');
  });

  it('when every field is given, then each is used, and the file wins over PIRC_PI_COMMAND', async () => {
    const path = await writeConfig({
      projects: [projectA, projectB],
      host: '::1',
      port: 0,
      pi: { command: '/usr/bin/pi', args: ['--offline'] },
    });
    const config = await loadBridgeConfig(path, { PIRC_PI_COMMAND: 'ignored' });
    expect(config).toEqual({
      projects: [projectA, projectB],
      host: '::1',
      port: 0,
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
    expect(config.projects).toEqual([projectA]);
  });

  it.each([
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
      'binds a non-loopback host',
      { projects: ['PROJECT_A'], host: '0.0.0.0' },
      /loopback.*until pairing/,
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
  ])('when it %s, then loading fails with a message saying why', async (_case, raw, message) => {
    const resolved: unknown =
      typeof raw === 'string'
        ? raw
        : JSON.parse(JSON.stringify(raw).replace('PROJECT_A', projectA));
    const path = await writeConfig(resolved);
    const loading = loadBridgeConfig(path, {});
    await expect(loading).rejects.toBeInstanceOf(BridgeConfigError);
    await expect(loading).rejects.toThrow(message);
    await expect(loading).rejects.toThrow(path);
  });

  it('when a project is a file, then loading fails', async () => {
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x');
    await expect(loadBridgeConfig(await writeConfig({ projects: [file] }), {})).rejects.toThrow(
      /is not a directory/,
    );
  });

  it('when the file does not exist, then loading fails naming the path', async () => {
    const missing = join(dir, 'missing.json');
    await expect(loadBridgeConfig(missing, {})).rejects.toThrow(missing);
  });
});
