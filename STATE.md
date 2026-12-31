# STATE.md — where pi-remote-control stands

Resume point for a fresh session. Binding standards: [AGENTS.md](AGENTS.md).
Architecture and decisions: [PLAN.md](PLAN.md). Operating procedures:
[RUNBOOK.md](RUNBOOK.md). This file records findings, measurements, and
in-flight work; newest snapshot first. Keep the newest few snapshots here;
move older ones to STATE-archive.md when the file sprawls (PiChat's 169 KB
`pichat/STATE.md` gets the same treatment at its migration, #42).

## Status snapshot (2026-12-31, night) — #95 landed: the app reconnects at once on return; next is #53

**PR #101 (closes #95) makes the app connect afresh when it comes back to the
screen. It is on the phone. Every issue in the findings epic #15 is closed.
Next action: #53 (docs restructure). The owner's part is #16: use the app and
report what still feels wrong or slow.**

- **#95 as landed.** The cause was not the retry delay, as first filed: an
  attempt made while the document picker covered the app hung in `connecting`
  and stayed hung after the return. `BridgeClient.reconnectNow()` drops it.
  From closing the picker to an open connection: 6.7 s before and 0.7 s after
  (14 s away); not open after 13 s before and 0.6 s after (22 s away).
- **Reading connection states on the phone:** `adb logcat -s pirc` now shows
  `connection waiting 500 ms`, `connecting` and `open`.
- **Still unknown:** why the connection drops within about two seconds once
  the document picker covers the app. It recovers on return.
- **Test note.** A `ws` test server with an unanswered handshake never
  finishes closing; a spec that holds one must answer it before it ends.
- **Owner actions open:** #43, #29, #41, and #16 (above).

## Status snapshot (2026-12-31, evening) — #60 landed: your own commands run from the app; next is #95

**PR #98 (closes #60) runs `!command` and `!!command` on the laptop from the
app. The laptop's bridge and the phone both run it (protocol 5). Next action:
#95 (reconnect at once when the app returns to the screen), then #53 (docs
restructure).**

- **#60 as landed.** pi's `bash` RPC command answers only when it is over and
  announces neither start nor end, so the bridge owns a running command:
  `run_command` (no deadline), `bash_execution_start` and `_end` around pi's
  updates, and `runningCommands` in `get_history` for a phone that reconnects.
  A chat settles when its agent and every command have ended. Design:
  packages/protocol, apps/bridge and packages/client READMEs. 1,230 tests.
- **Checked on the phone, over the relay:** streaming output, a command that
  outlived an app kill and was picked up live, "Not shared with pi", and stop.
- **Known limit.** pi stores a command that ends during a reply only once the
  reply is over, so a phone that reconnects between the two does not see its
  result until then.
- **Phase 5 (#7):** left are #16 (owner parity walk; both gaps that were
  fixable there, #59 and #60, are done) and #17 (delete the Expo app).
- **Test chats left in the session list:** "Name the two colours in this
  image. No tools." and, while its pi process lives, "New session".
- **Owner actions open:** unchanged from the snapshot below.

## Status snapshot (2026-12-31, afternoon) — #59 landed: the photo picker works; the phone runs protocol 4; next is #60

**PR #94 (closes #59) made the attach button open Android's picker, and the
new APK is on the phone, so the phone and the laptop's bridge both speak
protocol 4. Next action: #60 (run your own commands in a laptop session from
the app), then #95 (reconnect at once on return), then #53.**

- **#59 as landed.** `ShellChrome.onShowFileChooser` in `MainActivity.java`
  opens the picker; `PendingPick` gives each request exactly one answer. JVM
  specs 38 → 42. On the phone, over the relay: cancel and pick again, a photo
  answered correctly by a laptop session, a text file refused with "Attaching
  … is not available over the bridge yet".
- **Commit rule (PR #93, closes #92).** Commits are grouped by change, with
  small messages; it is in AGENTS.md.
- **New finding, #95.** The connection dropped both times the document picker
  covered the app, and the chat took about 6 s to reconnect on return, because
  the client waits out its retry delay. Why the connection drops there is not
  known; the home screen and the photo picker did not cause it.
- **Findings epic #15:** 7 of 8 closed; open #95.
- **The relay certificate lapsed on 2026-12-26** while the laptop was off,
  and renewed at the next boot (valid to 2027-01-06). It lapses again if the
  laptop stays off for several days.
- **Laptop clone:** the bridge restarted on 2026-12-30 on current code with pi
  1.10.0. A leftover `.turbo/` failed `format:check`; it was moved out.
- **Owner actions open:** #43 (branch protection, the `project` scope); #29
  (sshd still runs; TCP 2222); #41 (recents banner or silent retry); the
  slowness specifics for #16.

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
