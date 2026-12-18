import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';

/** Title of a session that has neither a display name nor a prompt yet. */
export const UNTITLED_SESSION = 'New session';

/**
 * What pi's `SessionManager` reports as `firstMessage` for a session without
 * user text (pi 1.4.0, `session-manager.js`). Treated as "no prompt yet" so
 * stored and live empty sessions share {@link UNTITLED_SESSION}.
 */
const PI_NO_MESSAGES_PLACEHOLDER = '(no messages)';

/** A session file on disk, as the bridge describes it. */
export interface StoredSession {
  /** pi's session id. */
  readonly id: string;
  /** Project the session was started in. */
  readonly cwd: string;
  /** Display name, else the first prompt's first non-blank line, else {@link UNTITLED_SESSION}. */
  readonly title: string;
  /** Last activity, in milliseconds since the Unix epoch. */
  readonly modified: number;
  /** Absolute path of the session's JSONL file; pass to `pi --session` to resume it. */
  readonly path: string;
}

/**
 * Directory pi stores `cwd`'s sessions in, given the environment pi runs with:
 * `PI_CODING_AGENT_SESSION_DIR` when set (shared by all projects), otherwise
 * `<agent dir>/sessions/--<cwd with / \ : replaced by ->--`, where the agent
 * dir is `PI_CODING_AGENT_DIR` or `~/.pi/agent` (pi's `docs/session-format.md`).
 * A `sessionDir` in pi's settings.json is not consulted.
 *
 * @param cwd - Absolute project directory.
 * @param env - Environment the session processes run with.
 */
export function sessionDirFor(cwd: string, env: NodeJS.ProcessEnv): string {
  const shared = env.PI_CODING_AGENT_SESSION_DIR;
  if (shared !== undefined && shared.length > 0) return resolve(shared);
  const agentDir = env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
  const slug = resolve(cwd)
    .replace(/^[/\\]/, '')
    .replace(/[/\\:]/g, '-');
  return join(resolve(agentDir), 'sessions', `--${slug}--`);
}

/**
 * Lists the sessions pi has stored for `cwd`, newest first, using pi's own
 * `SessionManager` so the bridge reads session files exactly as pi does.
 * Sessions started from a terminal appear here too.
 *
 * @param cwd - Absolute project directory.
 * @param env - Environment the session processes run with (see {@link sessionDirFor}).
 */
export async function listStoredSessions(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<StoredSession[]> {
  const infos = await SessionManager.list(cwd, sessionDirFor(cwd, env));
  return infos
    .map((info) => ({
      id: info.id,
      cwd: info.cwd.length > 0 ? info.cwd : cwd,
      title: info.name ?? firstLine(info.firstMessage) ?? UNTITLED_SESSION,
      modified: info.modified.getTime(),
      path: info.path,
    }))
    .sort((a, b) => b.modified - a.modified);
}

function firstLine(text: string): string | undefined {
  if (text === PI_NO_MESSAGES_PLACEHOLDER) return undefined;
  return text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
}
