import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import { REPO_ROOT } from '../support/paths.js';

/**
 * What `audit-plan.mjs` answers: the three pure decisions this spec exercises.
 * The script sits outside the package, so a static import would be dragged
 * into the emitted tree by the compile stage; the shape restates the script's
 * own JSDoc, and the cases below fail at run time should the two drift.
 */
interface AuditPlan {
  auditNumbers: (names: readonly string[]) => number[];
  judgeCommand: (run: { audit: number; harness: string; model: string; worktree: string }) => {
    command: string;
    args: string[];
    env: Record<string, string>;
  };
  nextAuditNumber: (used: readonly number[]) => number;
}

/** What `validate-findings.mjs` answers. */
interface FindingsValidation {
  parseRubric: (rubricMarkdown: string) => { version: number; checkIds: string[] };
  validateFindings: (
    report: unknown,
    rubric: { version: number; checkIds: readonly string[] },
  ) => string[];
}

const SKILL_DIR = join(REPO_ROOT, '.agents/skills/judge');

/** Loads a judge skill script by path, for the reasons given at `AuditPlan`. */
async function loadScript<T>(name: string): Promise<T> {
  return (await import(pathToFileURL(join(SKILL_DIR, 'scripts', name)).href)) as T;
}

const { auditNumbers, judgeCommand, nextAuditNumber } =
  await loadScript<AuditPlan>('audit-plan.mjs');
const { parseRubric, validateFindings } =
  await loadScript<FindingsValidation>('validate-findings.mjs');
const rubric = parseRubric(readFileSync(join(SKILL_DIR, 'references/rubric.md'), 'utf8'));

const temporaryDirs: string[] = [];
afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A findings.json that satisfies the report format, answering every rubric check with pass. */
function validReport(): Record<string, unknown> {
  return {
    audit: 0,
    rubricVersion: rubric.version,
    date: '2026-10-25',
    commit: 'a'.repeat(40),
    harness: 'claude-code',
    model: 'opus',
    summary: 'A bridge and a phone app.',
    steps: [
      {
        source: 'RUNBOOK.md#x',
        command: 'pnpm test',
        exitCode: 0,
        expected: 'green',
        actual: 'green',
        result: 'pass',
      },
    ],
    checks: rubric.checkIds.map((id) => ({ id, result: 'pass', findings: [] })),
    findings: [],
    previousAudit: [],
  };
}

/** Runs the judge skill's `start-audit.mjs` as copied into `cwd` and returns what it printed, its exit code and its stderr. */
function startAudit(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(
    process.execPath,
    ['.agents/skills/judge/scripts/start-audit.mjs', ...args],
    { cwd, encoding: 'utf8', env },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('audit numbering and judge isolation', () => {
  it('starts at 0 and continues after the highest number seen on branches or local directories', () => {
    assert.equal(nextAuditNumber(auditNumbers([])), 0);
    assert.equal(
      nextAuditNumber(auditNumbers(['origin/audit/0', 'origin/audit/2', '1', 'notes', 'audit/x'])),
      3,
    );
  });

  it('starts Claude Code with CLAUDE.md files, auto-memory, user settings, and session saving disabled', () => {
    const judge = judgeCommand({ audit: 4, harness: 'claude-code', model: 'opus', worktree: '/w' });
    assert.equal(judge.command, 'claude');
    assert.deepEqual(judge.env, {
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    for (const arg of ['--print', '--setting-sources', 'project', '--no-session-persistence']) {
      assert.ok(judge.args.includes(arg), arg);
    }
    assert.match(judge.args.at(0) ?? '', /^\/judge Run audit 4\. Audit number: 4\./);
    assert.ok(judge.args.includes('--allowedTools=Bash,Read,Write,Edit,Glob,Grep'));
  });

  it('starts pi with context files, extensions, discovered skills, project files, and sessions disabled', () => {
    const judge = judgeCommand({
      audit: 5,
      harness: 'pi',
      model: 'zai-coding-cn/glm-5.3',
      worktree: '/w',
    });
    assert.equal(judge.command, 'pi');
    for (const arg of [
      '--print',
      '--no-session',
      '--no-context-files',
      '--no-extensions',
      '--no-skills',
      '--no-approve',
      '--skill',
      '/w/.agents/skills/judge',
    ]) {
      assert.ok(judge.args.includes(arg), arg);
    }
    assert.match(judge.args.at(-1) ?? '', /^\/skill:judge Run audit 5\. Audit number: 5\./);
  });
});

describe('findings.json validation', () => {
  it('reads every check id and the version from the rubric', () => {
    assert.equal(rubric.version, 1);
    for (const id of ['O1', 'H1', 'L1', 'C1', 'T1', 'K1', 'D1', 'TL4', 'CI1', 'HY1', 'S1', 'P1']) {
      assert.ok(rubric.checkIds.includes(id), id);
    }
  });

  it('accepts a complete report', () => {
    assert.deepEqual(validateFindings(validReport(), rubric), []);
  });

  it('rejects a failed check without a finding, a finding without evidence, and an unanswered check', () => {
    const report = validReport();
    const checks = report.checks as { id: string; result: string }[];
    checks.pop();
    checks[0] = { id: 'O1', result: 'fail' };
    report.findings = [
      {
        id: 'F-001',
        check: 'O2',
        severity: 'high',
        title: 't',
        evidence: [],
        expected: 'e',
        actual: 'a',
        recommendation: 'r',
        previous: null,
      },
    ];
    assert.deepEqual(validateFindings(report, rubric), [
      'findings[0].evidence must list at least one non-empty string',
      'checks[0] failed but lists no findings',
      `checks is missing rubric check ${rubric.checkIds.at(-1) ?? ''}`,
    ]);
  });

  it('exits 1 from the command line and prints the problems when the report is invalid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pirc-findings-'));
    temporaryDirs.push(dir);
    writeFileSync(
      join(dir, 'findings.json'),
      JSON.stringify({ ...validReport(), severity: undefined, harness: 'cursor' }),
    );
    const result = spawnSync(
      process.execPath,
      [join(SKILL_DIR, 'scripts/validate-findings.mjs'), join(dir, 'findings.json')],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'harness must be "claude-code" or "pi"\n');
  });
});

describe('start-audit --dry-run', () => {
  /** Creates a git repository containing a copy of the judge skill, with audits 0 and 1 already published to its origin. */
  function makeRepoWithTwoAudits(): string {
    const root = mkdtempSync(join(tmpdir(), 'pirc-audit-repo-'));
    temporaryDirs.push(root);
    const origin = join(root, 'origin.git');
    const repo = join(root, 'repo');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    execFileSync('git', ['init', '--bare', '--initial-branch=main', origin], { stdio: 'pipe' });
    mkdirSync(repo);
    git('init', '--initial-branch=main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    cpSync(SKILL_DIR, join(repo, '.agents/skills/judge'), { recursive: true });
    git('add', '.');
    git('commit', '-m', 'chore: init', '--no-verify');
    git('remote', 'add', 'origin', origin);
    git('push', 'origin', 'main', 'main:audit/0', 'main:audit/1');
    return repo;
  }

  it('plans audit 2 on the requested harness without creating branches or worktrees', () => {
    const repo = makeRepoWithTwoAudits();
    const cacheHome = join(repo, '..', 'cache');
    const result = startAudit(repo, ['--dry-run', '--harness', 'claude-code'], {
      ...process.env,
      XDG_CACHE_HOME: cacheHome,
    });
    assert.equal(result.status, 0);
    const plan = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.equal(plan.audit, 2);
    assert.equal(plan.branch, 'audit/2');
    assert.equal(plan.harness, 'claude-code');
    assert.equal(plan.model, 'opus');
    assert.equal(plan.worktree, join(cacheHome, 'pirc-audit', 'audit-2'));
    assert.ok(!('due' in plan));
    assert.equal(
      execFileSync('git', ['branch', '--list', 'audit/*'], { cwd: repo, encoding: 'utf8' }),
      '',
    );
  });

  it('honours --harness pi and --model', () => {
    const repo = makeRepoWithTwoAudits();
    const result = startAudit(repo, [
      '--dry-run',
      '--harness',
      'pi',
      '--model',
      'zai-coding-cn/glm-5.3-flash',
    ]);
    const plan = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.equal(plan.audit, 2);
    assert.equal(plan.harness, 'pi');
    assert.equal(plan.model, 'zai-coding-cn/glm-5.3-flash');
  });

  const refused: [string, string[], string][] = [
    ['an unknown harness', ['--harness', 'cursor'], '--harness must be one of claude-code, pi'],
    ['no harness', ['--dry-run'], '--harness must be one of claude-code, pi'],
    ['the removed --if-due option', ['--harness', 'pi', '--if-due'], "Unknown option '--if-due'"],
  ];
  for (const [fault, args, reason] of refused) {
    it(`rejects ${fault} with exit code 2 and changes nothing`, () => {
      const repo = makeRepoWithTwoAudits();
      const result = startAudit(repo, args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      const line = JSON.parse(result.stderr.trim()) as {
        level: string;
        msg: string;
        reason: string;
      };
      assert.equal(line.level, 'error');
      assert.equal(line.msg, 'invalid arguments');
      assert.ok(line.reason.includes(reason), line.reason);
    });
  }
});
