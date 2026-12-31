# AGENTS.md

Instructions for AI coding agents working in this repository. Architecture and product decisions live in [PLAN.md](PLAN.md); operational procedures in [RUNBOOK.md](RUNBOOK.md).

This codebase is written and maintained by agents only. The owner does not read code; they judge the product by running it through the documented steps. Documentation and tests are therefore the only way intent survives between sessions: keep them exact.

## Commands

```sh
pnpm install                 # after pulling or changing dependencies
pnpm verify                  # format + typecheck + compile + unit + contract + lint, every workspace but apps/mobile
pnpm typecheck               # pnpm -r: tsc in every TypeScript workspace, one at a time (tests included)
pnpm compile                 # pnpm -r: tsc emits src/ and test/ of each TypeScript package into build/
pnpm unit                    # pnpm -r: the specs that stay in process (node --test over build/; android's .mjs specs)
pnpm contract                # pnpm -r: the specs that start child processes, one file at a time
pnpm test                    # unit, then contract
pnpm lint                    # pnpm -r: type-aware eslint in every workspace
pnpm --filter android apk    # build the signed shell APK (no Gradle)
```

Run `pnpm verify` before declaring any task done. CI runs it and blocks merges on failure. Every stage is `timeout <seconds> pnpm -r --workspace-concurrency=1 --filter '!mobile' run <stage>` (#66, #70): one workspace at a time, under a timeout, without the Expo app, which left the gate until #17 deletes it. There is no cache: every run is a real one.

**Specs run compiled (#66, #67).** `pnpm compile` emits each TypeScript package's `src/` and `test/` into its gitignored `build/` with `tsconfig.build.json`, one `tsc` at a time; the `test` scripts then run plain `node --conditions=compiled --test` over the emitted specs, so an `@pirc/*` import resolves to emitted JS (each package's `exports` lists a `compiled` condition before the `default` that points at the `.ts` source) and nothing transpiles while a test runs. Protocol, tooling, client and bridge are on it (#68, #69: each in two tiers, `test/unit/` and `test/contract/`, one bridge per spec file where the cases allow it); #70 removed turbo, vitest and jest. A contract spec file starts its bridge once and resets it between cases, never per case without a one-line reason. The CLI specs run the compiled commands (`test/support/cli.ts` in the bridge), never `tsx`. A standalone `pnpm --filter <package> test` needs `pnpm compile` once before it. A spec finds the repository or its package by walking up to a marker (`packages/tooling/test/support/paths.ts`, `apps/bridge/test/support/paths.ts`), never by counting `../..`: its compiled copy sits one directory deeper. RUNBOOK.md, "The compile stage", has the mechanics.

**On the phone (Termux), mind the process budget.** Android 12+ kills an app's processes once it holds more than 32 children, and Termux, pi-serve and every agent session count against it. The gate is built for it (#64, #66, #70): every stage runs one workspace at a time, the unit tier holds at most two spec files at once and the contract tier one (its files start the pinned pi), so a full `pnpm verify` fits: 11 processes and 370 MB before the run, peaks of 21 processes and 1.3 GB during it (CPH2691, 2026-12-22). `packages/tooling/test/unit/process-budget.test.ts` holds the stage shape and the caps. Do not raise them, and run test runners through the package scripts, or with the same caps: a bare `node --test` without `--test-concurrency` starts one process per core but one. RUNBOOK.md, "Run the checks on the phone", has the measurements, what to do when a run dies, and the device-side escape hatch.

## Harness parity

Claude Code and pi must behave identically in this repository. Both read the same files:

| What         | Edit this                        | The other harness reads it through                 |
| ------------ | -------------------------------- | -------------------------------------------------- |
| Instructions | `AGENTS.md` (any directory)      | `CLAUDE.md`, a symlink to `AGENTS.md`              |
| Skills       | `.agents/skills/<name>/SKILL.md` | `.claude/skills`, a symlink to `../.agents/skills` |
| MCP servers  | `.pi/mcp.json`                   | `.mcp.json`, a symlink to `.pi/mcp.json`           |

- Never put instructions where only one harness looks (`.claude/commands`, `.claude/agents`, `.pi/prompts`, `.pi/extensions`, `.pi/APPEND_SYSTEM.md`, …), and never keep project rules in a harness's private memory. Rules go in this file.
- A new `AGENTS.md` in a subdirectory needs a `CLAUDE.md -> AGENTS.md` symlink beside it.
- `packages/tooling/test/harness-parity.test.ts` enforces all of this as part of `pnpm test`.

## How to work

- **TDD, always.** Write the failing test first, watch it fail, then write the code. Tests assert observable output (return values, stdout and stderr, exit codes, emitted records, files written), never implementation details such as private calls or mocks of internals. Prefer real dependencies (the pinned pi CLI, real child processes, real sockets) over test doubles; fake only what is outside the repository's control, such as the LLM (see `apps/bridge/test/support/scripted-model-server.ts`).
- **BDD names.** Name tests as behaviour: `describe('Given …')` with `it('when …, then …')`, or a plain sentence stating the behaviour.
- **Deterministic.** No real network, credentials, wall-clock races, or reliance on the developer's machine in tests. Isolate pi with `test/support/isolated-pi.ts`.
- **Readable over clever.** Plain control flow, descriptive names, no premature optimisation, no tricks. Code must be reproducible and testable by an agent with no memory of writing it.
- **Docstrings over comments.** Every exported symbol has a TSDoc/JSDoc docstring stating its contract (lint-enforced). Inline comments only when the code cannot say why. No banner or divider comments such as `// --- section ---` (lint-enforced by `pirc/no-banner-comments`).
- **Structured logging everywhere.** Use `createLogger` from `apps/bridge/src/logging/logger.ts` (pino, JSON lines on stderr, fields `time`, `level`, `component`, `msg`). No `console.*` in product code (lint-enforced). Log errors as `{ err }`. Name a subsystem's logger with `forComponent(logger, 'name')`, never `child({ component })` (pino would write the field twice).
- **Document as you build.** Behaviour that is not written in a Markdown file does not exist for the next agent. Module design goes in the workspace README (for example [apps/bridge/README.md](apps/bridge/README.md)); procedures go in RUNBOOK.md; decisions go in PLAN.md; session findings, measurements, and in-flight work go in [STATE.md](STATE.md).
- **Phones only.** The app targets Android and iOS. Do not add web or desktop targets or web-only code paths.

## Work tracking

Work is tracked in GitHub issues. Terms: a **phase** is an epic, a parent issue labeled `phase` (one per open phase in PLAN.md); a **slice** is a sub-issue of a phase; a standalone fix or task is a plain issue. Defects found in testing go under the open `findings` epic. The repository's Project board groups issues by parent for the roadmap view.

1. Every unit of work starts as an issue. Its title follows Conventional Commits (`feat: …`, `fix(bridge): …`, `docs: …`).
2. One issue = one branch = one PR. Branch name: `<type>/issue-<n>-<slug>`, for example `fix/issue-42-bridge-ping`.
3. The PR body says `Closes #<n>`, what changed, and the verification evidence: the `pnpm verify` result, the names of the new tests, and any on-device or measured check. No PR without evidence.
4. `main` moves only through PRs, merged with merge commits. Never squash or rebase-merge: the per-commit trail is the history.
5. CI (`pnpm verify`) must be green before merge. Once it is, the agent merges its own PR without asking. Risky changes wait for the owner's explicit approval: deploy or service config (the relay, systemd units, certificates), anything that spends money, data loss, and destructive operations.
6. Merged branches are deleted right after the merge, on the remote and locally.
7. **Session open:** read [STATE.md](STATE.md), then `gh issue list --state open`, then this file.
8. **Session close:** update STATE.md (last merged PR, in flight, open questions, next action) and ship it as a `chore` PR through the same flow; never ask the owner first. Leave no uncommitted work.
9. A question only the owner can answer becomes an issue labeled `question`, plus a line in STATE.md. Do not block on it: take the next issue.

## Conventions

- TypeScript strict everywhere (`tsconfig.base.json`); type-aware `strictTypeChecked` lint; no `any` without a comment explaining why.
- Phone ⇄ bridge message shapes are defined in `packages/protocol` first; `apps/bridge` and `apps/mobile` consume them. Never redefine an envelope inline.
- App tests (`apps/mobile/test`) render real screens with `renderRouter` and the real `@pirc/client`, faking only device boundaries through `AppPlatform` (`FakeBridge`, camera, storage). React Native Testing Library 14 is async: always `await` `render` and `fireEvent`.
- Everything the phone does over the network goes through `packages/client` (connection, pairing, transcript, session mirror). `apps/mobile` never opens sockets or calls the bridge directly; new network behaviour is added to the client, with tests against the real bridge. Bridge ⇄ pi record shapes live in `apps/bridge/src/pi-rpc/records.ts`.
- The bridge's pi RPC stream is JSONL over a byte stream: split records on LF only, strip an optional leading CR, and never use Node's `readline` (it also splits on U+2028/U+2029, which are legal inside JSON strings). Use `JsonlDecoder`.
- Errors propagate; do not swallow them. At trust boundaries (WS input, RPC records), validate with explicit type guards.
- Every user-facing flow must handle disconnects: reconnect + resync is part of the feature, not an afterthought.
- Commit messages follow Conventional Commits (enforced by commitlint); husky runs lint-staged and commitlint locally.
- Group commits by change, never one commit per file (unless the task changes only one file), and keep commit messages small.
- UI values come from `apps/mobile/src/theme/tokens.ts` (Material 3 primary, Apple HIG secondary) — no ad-hoc hex or pixel values in screens.
- Pin exact versions for tools whose behaviour tests depend on (the pi CLI is pinned in `apps/bridge` devDependencies).
- The bridge speaks plain `ws://` by design — the transport is the tailnet's encryption or loopback (PLAN.md, Binding) — so pi-lens's opengrep scanner is detached in `.pi-lens.json`: its insecure-WebSocket rule flags every `ws://` literal in this repository, including docs and tests, and every finding so far has been that false positive. Re-enable it if the project ever grows a `wss://` endpoint.

## PR checklist

- [ ] `pnpm verify` green locally
- [ ] The PR closes its issue (`Closes #<n>`) and carries the verification evidence (Work tracking)
- [ ] New behaviour has an output-oriented test written before the code, or the change is trivially mechanical
- [ ] Docs updated: module README for design, RUNBOOK.md for procedures, PLAN.md for decisions and status
- [ ] Notable user-visible changes get a [CHANGELOG.md](CHANGELOG.md) entry under `[Unreleased]`
- [ ] Protocol changes are made in `packages/protocol` and both consumers updated
