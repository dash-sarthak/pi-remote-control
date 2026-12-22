# STATE.md — where pi-remote-control stands

Resume point for a fresh session. Binding standards: [AGENTS.md](AGENTS.md).
Architecture and decisions: [PLAN.md](PLAN.md). Operating procedures:
[RUNBOOK.md](RUNBOOK.md). This file records findings, measurements, and
in-flight work; newest snapshot first. Keep the newest few snapshots here;
move older ones to STATE-archive.md when the file sprawls (PiChat's 169 KB
`pichat/STATE.md` gets the same treatment at its migration, #42).

## Status snapshot (2026-12-22, night) — #39 landed: user photos shrink in history; next is #38

**PR #86 (closes #39) made the bridge's history shrinker treat a user
message's photos like a tool's screenshots. Next action: #38 (app-level
heartbeat), the last phone-sized finding in #15; then #60 and #53. #59 (photo
picker) still needs the laptop.**

- **#39 as landed (PR #86, 18:15 IST).** `IMAGE_ROLES = {user, toolResult}`
  in `apps/bridge/src/history/history-images.ts`: the image blocks of a user
  message shrink to `HISTORY_IMAGE_MAX_EDGE` (1280 px) as JPEG, quality 80,
  like tool screenshots. A user message that is only text, every other role,
  and images that fit or cannot be decoded pass through. No protocol bump:
  v3 is unreleased and the wire shape is unchanged (the phone renders image
  blocks by `mimeType`); the version-history comment and the protocol README
  now say "user photos and tool images". Tests: bridge unit 120 → 122 (the
  case that asserted a photo passes through is gone), bridge contract
  67 → 68 with the new case running the pinned pi: a `prompt` with `images`
  of a 2000×1000 PNG, then `get_history` answers 1280×640 JPEG while
  `get_messages` still holds the PNG. 1,200 tests; `pnpm verify` 143 s on
  the phone; CI 1m35s.
- **Findings epic #15:** 4 of 7 closed (#36, #37, #40, #64); open #38, #59.
- **What #38 must know.** The bridge's ping/pong (#37) frees only the
  bridge's side: WebViews answer pongs themselves, and
  `packages/client/src/bridge-client.ts` reconnects only from `afterClose`,
  which `onclose` and `onerror` (a refused handshake) call. The heartbeat is
  a request type in `packages/protocol` the bridge answers, which the client
  sends on an interval and counts as a dead socket after a missed one; bump
  `PROTOCOL_VERSION` and update both consumers. The android shell gets it
  through the client: `apps/android/assets/api.js` imports `@pirc/client`,
  which `tools/build-client.sh` compiles into the gitignored `assets/pirc/`
  when the APK is built (laptop). A mismatched pair shows the version
  notice, so deploy the bridge and the APK together. The stalled-socket case
  belongs in `packages/client/test/contract/bridge-client.test.ts`, beside
  its reconnect and offline cases.
- **Rotation due.** The three 2026-12-21 snapshots (morning, midday,
  afternoon) carry only "#67/#68/#69 must know" notes, all consumed; move
  them to STATE-archive.md with the next snapshot.
- **Owner actions open:** deploy the #65 build to the laptop's bridge (with
  pi 1.10.0) and watch for `disconnected an unresponsive phone`; #43 (branch
  protection, the `project` scope); #29 (sshd off, TCP 2222 closed); #41
  (recents banner or silent retry). #59 (photo picker) needs the laptop.
  The owner's slowness specifics for #16 are still to collect.
- **Phone clone** on `main` after this PR, clean, `node_modules` in sync.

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

## Status snapshot (2026-12-20, night) — owner parity report, app direction confirmed, pi 1.10.0

**The owner walked the `apps/android` app on the phone (#16) and confirmed the
direction. Pi 1.10.0 is pinned (PR #61, closes #36). Next action: #37 (bridge
ping/pong). #59 (photo picker) and #60 (own commands) follow, and #59 needs
the laptop.**

- **Direction confirmed (owner, 2026-12-20).** The `apps/android` app is the
  one phone app; PiChat is its UI reference and, in `pichat/`, the phone's
  engine. This is what PLAN.md (Client consolidation) already said; the
  owner had read it as "develop on PiChat's APK" and settled on the recorded
  plan once the two were laid side by side.
- **Owner parity report.** Everything works apart from what follows, with
  some slowness. The owner put the gaps down to "no Termux in the app", but
  each one is a stub in `apps/android/assets/api.js`, and the fix differs
  per gap:
  - Photos → **#59** (findings): `MainActivity.ShellChrome` has no
    `onShowFileChooser`, so the WebView opens no picker. The bridge
    already takes images.
  - Running your own commands → **#60** (phase 5). pi RPC's `bash` command
    with `excludeFromContext` fits `runBash` one to one.
  - Documents and watching videos are phone-only by the per-surface decision
    (PLAN.md phase 10). They come back for phone-engine sessions with the
    pi-serve backend, phase 8 (#21, #22). Dictation is phase 9 (#23, #24).
  - Slowness: #37, #38, #39 cover the known causes; the owner's specifics
    are still to collect.
    The table is on #16.
- **pi 1.10.0 (PR #61).** `apps/bridge/test/pinned-pi-models.test.ts` asks
  the pinned pi to adopt every model the sheet offers. It failed on 1.4.0
  ("Model not found: zai-coding-cn/glm-5.4") and passes on 1.10.0. No RPC
  drift in the 1.5–1.10 breaking changes; 1.7.0 removed install telemetry.
  If `model-plan.js` gains a model, add it to that test's list. **The
  laptop's bridge needs `pnpm install` and a restart to run 1.10.0.**
- **The APK cannot be built on the phone.** `fetch-tools.sh` pins an x64
  JDK (Temurin `jdk_x64_linux`), and Termux is aarch64. Java work (#59)
  builds and is checked on the laptop.
- **Termux gotchas:** `/tmp` is not writable (use `$TMPDIR`); no `which`.
  `pnpm verify -- --force` does not reach turbo; use `TURBO_FORCE=true pnpm
verify` for an uncached run.
