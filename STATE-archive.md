# STATE-archive.md — older status snapshots

Moved here from [STATE.md](STATE.md) when that file grew past a quick read;
STATE.md keeps the newest few snapshots. Same content, newest first; nothing
here is current — issues, [PLAN.md](PLAN.md) and [RUNBOOK.md](RUNBOOK.md)
are. The 2026-12-20 night snapshot with the owner parity report stays in
STATE.md until #16 closes.

## Status snapshot (2026-12-22, evening) — the #66 gate is done; back to findings and features

**PR #83 (closes #70, closes #40) removed turbo and vitest, took `apps/mobile`
out of the gate and made `pnpm verify` six plain stages; #66 is closed with
its acceptance evidence. The gate is settled. Next action: the findings epic
#15, smallest first: #39 (shrink user photos in history), then #38 (app-level
heartbeat); after that #60 (run your own commands) and the docs restructure
#53.**

- **#70 as landed (PR #83).** Every stage is `timeout <seconds> pnpm -r
--workspace-concurrency=1 --filter '!mobile' run <stage>`; `verify` is
  format → typecheck → compile → unit → contract → lint; `test` is unit →
  contract. Tooling is tiered like bridge and client (`test/unit/`:
  harness-parity, no-banner-comments, process-budget; `test/contract/`:
  compile-stage, judge-scripts). Protocol's `test` became `test:unit`;
  android gained `test:unit`. `apps/mobile` lost its jest script, config and
  devDependencies; its `test/` is inert until #17, and its typecheck and
  lint run by hand (`pnpm --filter mobile typecheck|lint`). The lockfile
  still resolves `jest@30` as the optional peer of
  `@testing-library/react-native`, which `expo-router` declares as a peer.
- **Measured (CPH2691, 2026-12-22).** `pnpm verify`: 146 s, no cache; 11
  processes / 374 MB before, peaks of 22 processes / 1.33 GB. CI 1m59s
  (2m55s under turbo, PR #71). 1,197 tests.
- **The gate's own spec.** `packages/tooling/test/unit/process-budget.test.ts`
  holds the stage shape, the `verify` and `test` chains, "no turbo, vitest
  or jest in any package.json", the tier order (bridge, client, tooling)
  and the per-tier `--test-concurrency` caps; `test/contract/compile-stage.test.ts`
  holds the compile stage.
- **What changed for agents.** No `TURBO_FORCE`, no cache to mislead (#40
  gone); a stage timeout exits 124 and the RUNBOOK says what to do; the
  phone rule is "a full run is safe; the shape holds the budget". The
  mobile README records that its specs left the gate.
- **STATE rotation.** The four 2026-12-20 afternoon/evening sections moved
  to STATE-archive.md; the night snapshot with the owner parity report stays
  until #16 closes.
- **Owner actions open:** deploy the #65 build to the laptop's bridge (with
  pi 1.10.0) and watch for `disconnected an unresponsive phone`; #43 (branch
  protection, the `project` scope); #29 (sshd off, TCP 2222 closed); #41
  (recents banner or silent retry). #59 (photo picker) needs the laptop.
  The owner's slowness specifics for #16 are still to collect.
- **Phone clone** on `main` after this PR, clean, `node_modules` in sync.

## Status snapshot (2026-12-22, afternoon) — every TypeScript package on `node --test` (#69); #70 is the last slice of #66

**PR #80 (closes #69) moved the bridge's specs to `node --test` in two tiers.
With #67 and #68 before it, every TypeScript package now runs its specs
compiled on plain node; only the root's `vitest` devDependency is left. Next
action: #70 (remove turbo and that vitest, `apps/mobile` out of the gate,
plain stage chains, the decision on record in PLAN/AGENTS/RUNBOOK).**

- **#69 as landed (PR #80).** 187 → 187 cases: unit 120 (`test/unit/`, 11
  files), contract 67 (`test/contract/`, 8 files). Boots per file 56 → 21
  (counted from the old `beforeEach` fixtures; measured after with
  `PIRC_TEST_BRIDGE_LOG=1`). Full uncached verify on the phone 173 s (was
  206), peak 24 processes; bridge unit tier peak 14, contract 17. CI 2m21s
  (was 2m34s).
- **One server per file, where the cases allow it.** `bridge-auth` shares a
  server and restarts the fixture once, after its pairing-lock case (the
  wrong-code counter lives in memory until the bridge restarts);
  `bridge-server` shares a scripted bridge with a `reset` between cases and
  restarts for its two fake-pi cases (the registry fixes pi's command when
  it is built); `ws-request-cli` shares one and forgets the CLI's secret
  between cases; `bridge-liveness` shares one. Three files keep a server
  per case because the server is what each case tests: `bridge-tls`,
  `session-toolset`, `serve-cli`. Every restart carries a one-line reason in
  the spec.
- **Findings worth keeping.**
  - `--conditions=compiled` is a command-line flag and is not inherited: a
    spec child that runs a compiled CLI must carry it
    (`apps/bridge/test/support/cli.ts`, `compiledCli`). Without it the child
    fails with `ERR_MODULE_NOT_FOUND` on `@pirc/protocol`, since Node does
    not strip types under `node_modules`.
  - A fixture restarted on the same port fooled undici into reusing a pooled
    keep-alive socket (`fetch failed: other side closed`); restarts take a
    fresh port.
  - `typeof x === true ? … : …` binds `typeof` first; narrow with an `if`
    and `assert.fail` instead (`accepted`/`refusedPairing` in
    `bridge-auth`).
- **What #70 must decide or know:**
  - Root scripts become plain chains; a per-package stage runs
    `pnpm -r --workspace-concurrency=1 run <stage>`; stages format,
    typecheck, compile, unit, contract, lint, each with a timeout. Turbo's
    cache (and #40) go with it.
  - **Tooling's specs are not tiered yet.** `compile-stage` (four `tsc`
    runs, `node -e`) and `judge-scripts` (`node`, `git`) spawn children but
    run under tooling's single `test` script. #66's tiers say they belong
    to the contract stage: move them to `packages/tooling/test/contract/`
    and split the scripts like bridge and client (then add tooling to
    `TIERED` and `MAX_TEST_WORKERS` in `process-budget.test.ts` and to
    `NODE_TEST_SCRIPTS` in `compile-stage.test.ts`), or record why they
    stay in the unit stage.
  - `apps/android` has `test` only (`build-client.sh` then `node --test`
    over `test/*.test.mjs`) and no `compile`; a root `unit` stage running
    `run test:unit` would skip it unless the stage maps to its `test` or
    android gets its own line. Decide and record.
  - `apps/mobile` (jest) leaves the gate; deleting it stays #17. After
    that, `process-budget.test.ts` can drop the `--maxWorkers` branch of
    `workerCap` and the `bash <script>` indirection (only android used it).
  - PLAN.md's Checks row still names Vitest; the Compile stage row, AGENTS.md
    Commands and RUNBOOK's "The compile stage" describe the gate as it runs
    now and need the final shape.
- **Owner actions open:** deploy the #65 build to the laptop's bridge (with
  pi 1.10.0) and watch for `disconnected an unresponsive phone`; #43 (branch
  protection, the `project` scope); #29 (sshd off, TCP 2222 closed); #41
  (recents banner or silent retry). #59 (photo picker) needs the laptop.
- **Phone clone** on `main` after this PR, clean, `node_modules` in sync.

## Status snapshot (2026-12-21, afternoon) — client specs on `node --test` in two tiers, one bridge per file (#68)

**PR #77 (closes #68) moved the client's specs to `node --test` in a unit
tier and a serial contract tier, one bridge per contract file. Next action:
#69 (bridge specs, with the contract tier), then #70 (turbo and vitest out;
the decision on record). Both run on the phone.**

- **#68 as landed (PR #77).** 102 → 102 cases: unit 45 (`test/unit/`:
  chat-store, pichat-wire, transcript, and the bridge-less pairing cases as
  `pairing-link.test.ts`), contract 57 (`test/contract/`: bridge-client,
  chat-backend, local-history, pairing, `pairing-tls`, session-mirror).
  Scripts `test:unit` (`--test-concurrency=2`) then `test:contract`
  (`--test-concurrency=1`); vitest is gone from the client. Boots per
  contract file went from 58 full fixtures to one `startTestBridge` each,
  plus the server restarts the reconnect and offline cases perform
  themselves (14 `bridge listening` lines in all). Peak processes: unit 16,
  contract 19, full uncached verify 25 (206 s). CI 2m34s against 3m22s.
- **Layout decision.** Tiers are directories, so a new spec runs in the
  right tier by where it lives (an explicit file list in package.json would
  silently skip a forgotten file). A case that needs a different _server_
  (TLS) gets its own file instead of a restart.
- **The shared bridge (`TestBridge.reset(script)`).** Between cases it
  closes every session (its pi child with it), deletes the sessions pi
  stored under the isolated agent dir, revokes every pairing, re-arms the
  scripted model (`ScriptedModelServer.reset`, bridge test support), and
  starts the server listening again when a case left it stopped: the first
  run found a case that ends offline leaving the next case's client waiting
  forever. Case bodies keep their `start(script)` shape: a spec-local
  helper that resets the file's bridge with the case's script.
- **What #69 must know (found while landing #68):**
  - `apps/bridge/test/support/paths.ts` (`BRIDGE_DIR`, found by walking up
    to the package's `package.json`) exists, and `isolated-pi.ts` and
    `tls.ts` use it, because the compiled `@pirc/bridge/test-support` the
    client loads could not find the pi binary or the certificates. The
    four CLI specs' `BRIDGE_DIR = new URL('..', import.meta.url)` should
    import it; `bridge-auth` starts a `BridgeServer` per case in
    `beforeEach` and should start one in `before`. The contract-file shape
    (`before`, `after`, `afterEach` reset, a `start` helper) in
    `packages/client/test/contract/*.test.ts` is the model.
  - `expect.poll` → `untilEqual`/`untilTrue` and `toMatchObject`/
    `objectContaining`/`stringContaining` → `assertMatches`: the helpers
    live in `packages/client/test/support/{wait,match}.ts`; the bridge does
    not depend on the client, so #69 copies them into
    `apps/bridge/test/support/`. `resolves`/`rejects` →
    `assert.rejects(p, Class | RegExp | { code })` or a `rejectionOf`
    helper. `assert.equal` narrows (`asserts actual is T`): drop
    vitest-era `if (x.ok) return;` guards. `no-floating-promises` exempts
    `describe`/`it`. `PIRC_TEST_BRIDGE_LOG=1` copies the bridge's log lines
    to stderr, to count boots.
  - vitest's globs also match `build/test/*.test.js`: the bridge's
    `vitest.config.ts` excludes `build/**` until #69 removes vitest there.
  - Fixtures that are not TypeScript (the TLS certificates) are not
    emitted; reference them from `BRIDGE_DIR`, never beside `import.meta.url`.
  - Tooling's child-spawning specs (`compile-stage`, `judge-scripts`) still
    run under tooling's single `test` script; #70 places them.
- **Owner actions open:** deploy the #65 build to the laptop's bridge (with
  pi 1.10.0) and watch for `disconnected an unresponsive phone`; #43 (branch
  protection, the `project` scope); #29 (sshd off, TCP 2222 closed); #41
  (recents banner or silent retry). #59 (photo picker) needs the laptop.
- **Phone clone** on `main` after this PR, clean, `node_modules` in sync.

## Status snapshot (2026-12-21, midday) — compile stage landed; protocol and tooling run on `node --test` (#67)

**PR #74 (closes #67) put the compile stage in and moved the protocol and
tooling specs to `node --test`; PR #73 (closes #72) recorded the morning's
landings. Next action: #68 (client specs, one bridge per file), then #69
(bridge specs, contract tier) and #70 (turbo and vitest out; the decision on
record). All three run on the phone.**

- **#67 as landed (PR #74).** `tsconfig.build.json` in protocol, tooling,
  client and bridge emits `src/` and `test/` into gitignored `build/`; `pnpm
compile` is a turbo task (`outputs: build/**`) that `test` depends on;
  `verify` is typecheck → lint → compile → test → format. Each package's
  `exports` lists a `compiled` condition before the `default` that points at
  the `.ts` source; the test scripts run `node --conditions=compiled --test
--test-concurrency=2 'build/test/**/*.test.js'`. Protocol 113 → 113 cases,
  tooling 36 → 46 (the 36 migrated plus `compile-stage.test.ts`). Full
  uncached `pnpm verify` on the phone: 206 s, 12 → peak 25 processes (PR #71
  measured 30). CI 3m22s against 2m55s. Deviation from the issue's text:
  tooling's specs are compiled too, not run from "the plain sources" — they
  are TypeScript, and one rule for every TypeScript package is simpler than a
  second mechanism.
- **What #68 and #69 must know (found while landing #67):**
  - A compiled spec sits one directory deeper than its source, so no spec may
    count `../..` to find the package or the repository. Walk up to a marker
    instead (`packages/tooling/test/support/paths.ts` is the model). Bridge
    anchors to convert: `BRIDGE_DIR = new URL('..', import.meta.url)` in the
    `pair-cli`, `rpc-spike-cli`, `serve-cli` and `ws-request-cli` specs;
    `test/support/tls.ts` reads `./tls/*.pem` beside the source, and fixtures
    are not emitted; `test/support/isolated-pi.ts`. Client: check
    `test/support/test-bridge.ts`.
  - A static import of a `.mjs` outside the package is pulled into the emit
    under `allowJs` (`TS5055`). Load such files by path at run time and
    restate the contract in the spec, as `judge-scripts.test.ts` does. The
    tooling typecheck `include`s the judge scripts so `checkJs` still checks
    them (before, that was a side effect of the import).
  - vitest's default globs also match `build/test/*.test.js`: bridge and
    client `vitest.config.ts` exclude `build/**` until #68 and #69 move them.
  - Node's `assert.equal` carries `asserts actual is T`, so TypeScript
    narrows after it; the vitest-era `if (result.ok) return;` guards become
    dead code and fail `no-unnecessary-condition`. Drop them. `no-floating-
promises` exempts `describe` and `it` from `node:test` through
    `allowForKnownSafeCalls` (eslint.config.js); inside test bodies it stays
    on. `it.each` tables become `for` loops that register one `it` per row,
    so the counts match.
  - #66's tiers name only bridge and client files for the contract tier, but
    `compile-stage.test.ts` (four `tsc` runs, `node -e`) and
    `judge-scripts.test.ts` (`node`, `git`) start child processes too. #70
    should place them (a `test:contract` script for tooling, or an explicit
    list).
- **Lockfile:** `pnpm install` re-serialised two peer suffixes of
  `eslint-plugin-import`/`eslint-import-resolver-typescript` (apps/mobile);
  same versions, CI's frozen install accepts it.
- **Owner actions open:** deploy the #65 build to the laptop's bridge (with
  pi 1.10.0) and watch for `disconnected an unresponsive phone`; #43 (branch
  protection, the `project` scope); #29 (sshd off, TCP 2222 closed); #41
  (recents banner or silent retry). #59 (photo picker) needs the laptop.
- **Phone clone** on `main` after this PR, clean, `node_modules` in sync.

## Status snapshot (2026-12-21, morning) — ping/pong and the process budget landed; the gate moves to `node --test` (#66)

**Two PRs merged from the phone this morning: PR #65 (closes #37, bridge
ping/pong) and PR #71 (closes #64, process budget). After #64 the owner
directed the gate to PiChat's paradigm (#66): one serial runner,
`node --test` in stages, no turbo, vitest or jest. Next action: #67 (compile
stage; protocol and tooling specs on `node --test`), then #68, #69, #70.**

- **#37 bridge ping/pong (PR #65, 08:58 IST).** `BridgeServer` pings every
  phone every 10 s (`pingIntervalMs`) and terminates a phone that missed one
  (`disconnected an unresponsive phone`, then `phone disconnected` with
  `1006`). No protocol or client change: WebViews answer pongs themselves.
  **Not yet deployed to the laptop's bridge.** The on-device check is a
  stalled mobile path producing that log line within 20 s, where about 90 s
  passed silently before. The laptop also still needs `pnpm install` and a
  restart for pi 1.10.0 (PR #61).
- **#64 process budget (PR #71, 09:10 IST).** Root `typecheck`, `lint` and
  `test` run turbo one task at a time; bridge and client vitest hold one
  worker (`--maxWorkers=1`), protocol, tooling, jest and the android web
  specs two; `packages/tooling/test/process-budget.test.ts` holds the caps.
  Measured on the CPH2691, uncached: 19 processes before the run, 30 at the
  peak (bridge specs), Termux alive, `pnpm verify` 191 s. CI's verify took
  2m55s on PR #71 against 1m46s on PR #65: the serial-turbo price, accepted
  until #66 replaces turbo. The rule is therefore "keep the caps", and a
  full run on the phone is safe again (RUNBOOK.md, "Run the checks on the
  phone").
- **Owner direction, #66 (findings epic, 2026-12-20 21:45 IST).** TypeScript
  stays, with one compile stage: `tsc` emits JS before any test runs, and
  specs and their CLI children run plain `node`. Specs that start an OS
  child process get their own tier, run serially (`--test-concurrency=1`)
  on the phone too. pnpm stays for install, `--filter` and
  `-r --workspace-concurrency=1`. Stages, each with a timeout: format,
  typecheck, compile, unit, contract, lint. turbo, vitest and jest go, and
  #40 dies with turbo's cache; `apps/mobile` leaves the gate (deleting it
  stays #17). Slices: #64 done; **#67** compile stage and protocol/tooling
  specs; #68 client specs, one bridge per file; #69 bridge specs with the
  contract tier; #70 removal and the decision on record. Out of scope: the
  PiChat specs duplicated in `apps/android/test` and the 91 source-text
  cases in `shell.test.mjs` (their own issues). Every spec boots its
  fixture once per file (`before`/`after`) and nothing transpiles during a
  test.
- **Phone clone** at `e033936` on `main`, clean; `node_modules` in sync
  (pi 1.10.0 installed under `apps/bridge`).
- **Owner actions open:** deploy the #65 build to the laptop's bridge and
  watch for `disconnected an unresponsive phone`; #43 (branch protection,
  the `project` scope); #29 (sshd off, TCP 2222 closed); #41 (recents
  banner or silent retry). #59 (photo picker) needs the laptop (Java).

## Status snapshot (2026-12-20, late evening) — phone session: placement, hygiene, metadata, per-surface rescoping

**PiChat (the phone) ran this session directly on the monorepo clone: synced
it to `main` (the pull the previous snapshot queued), recorded the PiChat
placement decision, landed three hygiene PRs, and rescoped phase 10 to
per-surface tools. Next on the laptop: findings epic #15 smallest-first
(#36, the pi pin bump), then the docs restructure #53.**

- **Phone clone synced.** `git fetch --prune`, `git switch main`, reset to
  `origin/main` @ 808a3c9; `pnpm install --frozen-lockfile` (28 s) and
  `pnpm verify` green locally (node 24.22.3, corepack pnpm 10.34.7, 300
  tests); the harness-parity test run directly per #40 — 7/7.
- **Placement decision (#48, PR #49).** PiChat stays top-level `pichat/`;
  nesting it inside `apps/android` was weighed and rejected (section below).
- **Hygiene quick wins (#50, PR #54).** The stale `dev:android` script
  (Expo) deleted; the no-op turbo `build` removed — CI runs `pnpm verify`
  alone; AGENTS.md's commands and merge-policy lines updated; PLAN.md's
  false "CI builds and signs the APK" claim corrected.
- **Repo metadata (#51, PR #55).** A STATE rotation rule; PR template, a
  work-item issue template, CODEOWNERS — ready for branch protection (#43).
- **Per-surface tools (#52, PR #56).** Phase 10 rescoped per the owner's
  directive (different surfaces, no forced parity): the guards are the only
  shared extensions (#25), `web_search`/`fetch` are opt-in for laptop
  sessions (#26), device-bound tools are never ported; the Tool policy
  decision row records it; #12 retitled, #25 and #26 updated in the tracker.
- **Filed, not yet done:** #53 — decisions as ADRs, the RUNBOOK split, and
  `docs/architecture.md` with the shared / phone-only / laptop-only split.
- **Gotcha:** commitlint rejects commit subjects that start sentence-case
  (`chore(metadata): STATE …` failed `subject-case`); start with a
  lowercase verb.

## Placement decision (2026-12-20, evening) — PiChat stays top-level `pichat/`, not inside `apps/android`

While planning the monorepo cleanup the owner asked whether PiChat should
live inside the Android app's folder and left the call to the agent; decided
against. The shell's copy of PiChat's UI already lives inside `apps/android`
— `assets/` is PiChat's `public/` byte for byte under `UPSTREAM.json`, and
that is the only part the app consumes. The full repo stays top-level
because (1) `pnpm-workspace.yaml` owns `apps/*` — a nested npm project
inside a pnpm workspace package mixes two package managers; (2) Node's test
runner discovers recursively (verified on this phone, node 24: `node --test`
from `apps/android/` picks up `nested/test/`), so PiChat's specs would ride
the shell's gate; (3) `pichat/` is the phone's standalone pi-serve engine
(phase 8's loopback backend) and the UI's upstream reference — a peer of
`apps/android`, not a part of it; (4) the subtree history and the recorded
owner decision target `pichat/`. Nothing reusable was deleted; the only
deletion candidate remains `apps/mobile`, gated on the owner confirming
shell parity (#16, #17). The phone's live checkout at `~/projects/pichat`
keeps running until its migration issue (#42).

## Status snapshot (2026-12-20, evening) — work tracking live, PiChat merged, backlog filed

**Work now runs through GitHub issues (AGENTS.md, Work tracking). PiChat
lives in this repo under `pichat/`, and the whole branch history reached
`main` through PR #45. Next action: the findings epic #15, smallest first:
#36 (pin bump), then #37 (bridge ping/pong) and #40 (turbo cache).**

- **Last merged:** PR #45 (closes #44): the pre-tracking branch
  `feat/phase-5-pairing-sessions`, with the shell, phase 11, the decision
  set, work tracking, and the PiChat subtree. This snapshot ships as the
  session-close PR for #46.
- **Backlog filed.** Epics: phases 5–12 are #7–#14 (label `phase`), and the
  2026-12-20 findings are #15 (label `findings`). Sub-issues #16–#40 are
  linked with `addSubIssue`. This afternoon's findings map to: pin drift
  #36, heartbeat #37 (bridge ping/pong) then #38 (app-level heartbeat),
  shrinker #39. Standalone: #42 (run the phone's PiChat deployment from this
  checkout), #43 (branch protection, owner).
- **PiChat subtree.** PiChat `main` (2d5ecb0, 271 commits) is merged under
  `pichat/` with history. Its tree is identical to `preview/flat-surface`
  (6c6eb4b), the branch the phone deploys, because `main` is only that
  branch plus the PR #1 merge commit. `pichat/CLAUDE.md -> AGENTS.md`
  satisfies the parity test. Root prettier and eslint skip `pichat/`, and
  pnpm and turbo never see it. The merge commit skipped hooks, so root
  lint-staged would not reformat PiChat's 342 files; commitlint was run on
  its message by hand.
- **`just check` only runs on the phone.** The Justfile's shell is Termux's
  bash, and `native` builds against Termux's `$PREFIX`. On the laptop,
  `npm ci`, prettier and `tsc` pass inside `pichat/`; `node --test` passes
  1,569 of 1,607. The 19 failures are all Termux-only: Termux's bash
  interpreter, the `nodump.node` addon, and vendor files from `just setup`.
  The phone run belongs to #42, along with the hard-coded
  `$HOME/projects/pichat` in `tools/pi-serve-daemon`, `pi-serve-pid`, and
  `pi-serve-helpers.sh`.
- **New finding: turbo replays the harness-parity test from cache (#40).**
  `pnpm verify` reported `cache hit` for `@pirc/tooling:test` after the
  subtree merge, although that test reads the whole repo. Run directly, it
  fails without `pichat/CLAUDE.md`. CI runs uncached, so only local runs are
  fooled. Until #40 lands, run that test directly after changing files
  outside `packages/tooling`.
- **Owner actions open:** #43 (branch protection on `main`, and the
  `project` scope: `gh project create` was refused for lack of it, so no
  board exists yet), #29 (disable the laptop's sshd, drop `relay-fw` TCP
  2222), and the question #41 (recents banner or silent retry).
- **Phone clone not yet pulled.** `~/projects/pi-remote-control` on the
  phone is still at `7161164` on `feat/phase-5-pairing-sessions`, a branch
  now deleted on GitHub. No phone was on adb this session (RUNBOOK.md, the
  USB ssh route). Next time it is, run `git fetch --prune`, `git switch main`
  and `git pull` there, or let PiChat run them on the phone.

## Status snapshot (2026-12-20, afternoon) — mobile data proven, four findings open

**The relay route works on mobile data (phase 11 slice 4, first half), and the
day's testing surfaced four defects to fix: no heartbeat anywhere, pin drift
on the model sheet, a shrinker gap on user photos, and an owner call on the
recents banner. The local-first decision set was recorded (PLAN.md, commit
275f896), the branch pushed, and the repo cloned on the phone
(`~/projects/pi-remote-control`, gh authed) so PiChat can read the plan and
contribute.**

- **Mobile data: verified from the bridge logs.** Wi-Fi off on the phone; the
  bridge logged `phone connected` at 12:12:38 with `remoteAddress` `127.0.0.1`
  (the tunnel) for "Pi RC CPH2691"; the owner resumed a session and created a
  new one over mobile data without errors. A screenshot at 12:15:27 shows this
  repo's own session mirroring live on the phone over 5G. The Wi-Fi →
  mobile-data handoff was observed in the logs (disconnect `1006` at 12:12:32,
  reconnect at 12:12:38, resync evidently fine), but the on-phone confirmation
  and the reverse direction remain open (PLAN.md phase 11, slice 4).
- **A stalled mobile path goes undetected for ~90 s: no heartbeat anywhere
  (finding; fix pending).** At ~12:15:2× the phone's WebSocket stalled (radio
  handoff or CGNAT rebind); the mirror froze; the drawer's `list_projects`
  hit its 30 s client timeout at 12:15:58 (red banner, screenshotted); TCP
  declared death at 12:16:13 (code `1006`); reconnect + resync at 12:16:48 —
  a roughly 90 s stale window. Root cause: the bridge creates
  `new WebSocketServer({ noServer: true })` — no pings, no termination of
  silent clients — and `@pirc/client` reconnects only on close, so a
  dead-but-open socket starves both ends. Fixes, in order of size:
  server-side ping/pong with terminate (no client change; the WebView's
  WebSocket answers protocol pongs automatically), then an app-level
  heartbeat request in `packages/protocol` (both consumers, versioning care)
  to shrink the user-visible stall to ~15 s. Two further quick `1006` →
  reconnect cycles (12:20:40, 12:22:31) fit Wi-Fi ⇄ mobile-data flapping
  after Wi-Fi came back on.
- **The model sheet's GLM-5.4 choices fail on the bridge: pin drift
  (finding; fix = bump the pin).** At 12:13:22 the bridge rejected
  `set_model` with "Model not found: zai-coding-cn/glm-5.4". The bridge pins
  pi 1.4.0 (`apps/bridge/package.json`), whose `zai-coding-cn` data holds
  only `glm-4.6v`, `glm-5.3`, `glm-5.3-flash`, and `glm-5.3-highspeed`; the
  system pi (1.10.0) and Termux pi (1.8.0) both have `glm-5.4`, so the
  phone's sheet offers models the bridge cannot name. The Flash choices
  work. Fix: bump the pin to 1.10.0 through `pnpm verify` — the ritual
  PLAN.md's pi version fleet decision makes the standing rule.
- **The history shrinker misses user photos (finding; fix pending).**
  `apps/bridge/src/history/history-images.ts` shrinks only
  `role === 'toolResult'` messages, so a store-miss first open downloads the
  user's own photos at full size. Measured on the phone's real sessions: one
  4.6 MB conversation carries 4.1 MB of photos in 21 user messages; an
  8.1 MB conversation is 7.4 MB of tool results with 15 images; a pichat
  project session is 7.2 MB with 54 screenshots (~101 KB average). Local
  baseline: reading the 8.1 MB transcript in Termux takes 21 ms — PiChat's
  loopback feel — while a first open over the relay is seconds on good 5G.
  Fixes ranked: shrink user photos in history (one predicate, symmetric to
  tool results); scale images in live events (the phone's copy only);
  progressive history rendering.
- **Owner call pending: recents banner vs silent retry.** The failed
  background `list_projects` refresh raised a red banner although the
  offline store already held the recents. Once a heartbeat exists, a failed
  refresh could retry quietly; the choice is the owner's (PLAN.md: waits on
  screen).
- **Noise, not a fault:** the relay unit's log fills with
  `connect_to 127.0.0.1 port 8080: failed` — internet scanners hitting
  public port 80, which carries certbot challenges only during renewal.
