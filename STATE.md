# STATE.md — where pi-remote-control stands

Resume point for a fresh session. Binding standards: [AGENTS.md](AGENTS.md).
Architecture and decisions: [PLAN.md](PLAN.md). Operating procedures:
[RUNBOOK.md](RUNBOOK.md). This file records findings, measurements, and
in-flight work; newest snapshot first. Keep the newest few snapshots here;
move older ones to STATE-archive.md when the file sprawls (PiChat's 169 KB
`pichat/STATE.md` gets the same treatment at its migration, #42).

## Status snapshot (2026-12-22, late night) — #38 landed: the phone notices a stalled socket; next is #60

**PR #89 (closes #38) added the app-level heartbeat: a `heartbeat` request
the bridge answers at once, which the client sends every 10 s while open and
whose missed answer drops the socket. Next action: #60 (run your own
commands in a laptop session from the app), then #53 (docs restructure).
#59 (photo picker) still needs the laptop.**

- **#38 as landed (PR #89, 22:56 IST).** `heartbeat` in `packages/protocol`
  (no fields, `{}` result, `PROTOCOL_VERSION` 3 → 4); the bridge's dispatch
  answers it locally, no session involved, so the answer is never queued
  behind a busy prompt; `BridgeClient` sends one every `heartbeatIntervalMs`
  (default `DEFAULT_HEARTBEAT_INTERVAL_MS` = 10 s, `0` disables) while open,
  and a heartbeat still unanswered when the next is due declares the socket
  stalled: in-flight requests fail `ConnectionLostError`, the state passes
  `waiting` → `connecting` → `open` — the ordinary drop path, so the resync
  rule applies unchanged; the dead socket is closed best effort and its late
  close event ignored. A dead mobile path (radio handoff, carrier NAT
  rebind) is now noticed within two intervals (≤ 20 s) instead of the ~90 s
  TCP takes. Tests: protocol 113 → 116, bridge contract 68 → 69, client
  contract 57 → 59 (the stalled-socket case lives in
  `packages/client/test/contract/bridge-client.test.ts` beside the reconnect
  and offline cases, on a fake bridge whose first connection answers
  nothing after `hello`); 1,206 tests; `pnpm verify` green on the phone;
  CI 1m41s. **Deploy the bridge and the APK together**: protocol 4, and a
  mismatched pair shows the version notice (RUNBOOK.md has the drill).
- **Findings epic #15:** 5 of 7 closed (#36, #37, #40, #64, #38); open
  #59 (photo picker, needs the laptop).
- **STATE rotated.** The three 2026-12-21 snapshots (morning, midday,
  afternoon — #66, #67, #68) moved to STATE-archive.md; their "must know"
  notes were all consumed by the PRs that followed.
- **Owner actions open:** deploy the #65 build and this heartbeat build to
  the laptop's bridge (with pi 1.10.0) and watch for `disconnected an
unresponsive phone` and the phone's own reconnect; #43 (branch
  protection, the `project` scope); #29 (sshd off, TCP 2222 closed); #41
  (recents banner or silent retry). The owner's slowness specifics for #16
  are still to collect.
- **Phone clone** on `main` after this PR, clean, `node_modules` in sync.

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
