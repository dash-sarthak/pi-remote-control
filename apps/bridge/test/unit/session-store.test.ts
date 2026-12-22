import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { listStoredSessions, sessionDirFor } from '../../src/sessions/session-store.js';

let root: string;
let agentDir: string;
let project: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pirc-store-')));
  agentDir = join(root, 'agent');
  project = join(root, 'work', 'app');
  await mkdir(project, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface FixtureSession {
  readonly id: string;
  readonly cwd: string;
  /** ISO time of the header and of every entry. */
  readonly at: string;
  readonly prompts?: readonly string[];
  readonly name?: string;
}

/** Writes a session file in pi's documented format (docs/session-format.md) into `dir`. */
async function writeSession(dir: string, session: FixtureSession): Promise<string> {
  await mkdir(dir, { recursive: true });
  const ms = Date.parse(session.at);
  const lines: unknown[] = [
    { type: 'session', version: 3, id: session.id, timestamp: session.at, cwd: session.cwd },
  ];
  let parentId: string | null = null;
  (session.prompts ?? []).forEach((prompt, index) => {
    const id = `${session.id.slice(0, 4)}u${index}`;
    lines.push({
      type: 'message',
      id,
      parentId,
      timestamp: session.at,
      message: { role: 'user', content: prompt, timestamp: ms },
    });
    parentId = id;
  });
  if (session.name !== undefined) {
    lines.push({
      type: 'session_info',
      id: 'info0001',
      parentId,
      timestamp: session.at,
      name: session.name,
    });
  }
  const path = join(dir, `${session.at.replace(/[:.]/g, '-')}_${session.id}.jsonl`);
  await writeFile(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return path;
}

describe('Given pi stores sessions in its default per-project directory', () => {
  const env = (): NodeJS.ProcessEnv => ({ PI_CODING_AGENT_DIR: agentDir });

  it("when asked for the session directory, then it follows pi's documented layout", () => {
    assert.equal(
      sessionDirFor(project, env()),
      join(agentDir, 'sessions', `--${project.slice(1).replace(/\//g, '-')}--`),
    );
  });

  it('when PI_CODING_AGENT_DIR is unset, then the directory is under ~/.pi/agent', () => {
    assert.equal(
      sessionDirFor('/work/app', {}),
      join(homedir(), '.pi', 'agent', 'sessions', '--work-app--'),
    );
  });

  it('when the project has no sessions yet, then the list is empty', async () => {
    assert.deepEqual(await listStoredSessions(project, env()), []);
  });

  it('when sessions exist, then they are listed newest first with display titles', async () => {
    const dir = sessionDirFor(project, env());
    const older = await writeSession(dir, {
      id: 'aaaaaaaa-0000-0000-0000-000000000001',
      cwd: project,
      at: '2026-12-01T10:00:00.000Z',
      prompts: ['  Fix the login bug\nIt fails on Android.', 'second prompt'],
    });
    const named = await writeSession(dir, {
      id: 'bbbbbbbb-0000-0000-0000-000000000002',
      cwd: project,
      at: '2026-12-02T10:00:00.000Z',
      prompts: ['whatever'],
      name: 'Refactor auth',
    });
    const empty = await writeSession(dir, {
      id: 'cccccccc-0000-0000-0000-000000000003',
      cwd: project,
      at: '2026-12-03T10:00:00.000Z',
    });

    assert.deepEqual(await listStoredSessions(project, env()), [
      {
        id: 'cccccccc-0000-0000-0000-000000000003',
        cwd: project,
        title: 'New session',
        modified: Date.parse('2026-12-03T10:00:00.000Z'),
        path: empty,
      },
      {
        id: 'bbbbbbbb-0000-0000-0000-000000000002',
        cwd: project,
        title: 'Refactor auth',
        modified: Date.parse('2026-12-02T10:00:00.000Z'),
        path: named,
      },
      {
        id: 'aaaaaaaa-0000-0000-0000-000000000001',
        cwd: project,
        title: 'Fix the login bug',
        modified: Date.parse('2026-12-01T10:00:00.000Z'),
        path: older,
      },
    ]);
  });
});

describe('Given PI_CODING_AGENT_SESSION_DIR puts every project in one directory', () => {
  it('when a project is listed, then only its own sessions are returned', async () => {
    const shared = join(root, 'all-sessions');
    const env = { PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: shared };
    assert.equal(sessionDirFor(project, env), shared);
    await writeSession(shared, {
      id: 'dddddddd-0000-0000-0000-000000000004',
      cwd: project,
      at: '2026-12-04T10:00:00.000Z',
      prompts: ['mine'],
    });
    await writeSession(shared, {
      id: 'eeeeeeee-0000-0000-0000-000000000005',
      cwd: join(root, 'work', 'other'),
      at: '2026-12-05T10:00:00.000Z',
      prompts: ['not mine'],
    });

    const sessions = await listStoredSessions(project, env);
    assert.deepEqual(
      sessions.map((session) => session.id),
      ['dddddddd-0000-0000-0000-000000000004'],
    );
  });
});
