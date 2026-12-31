# apps/android

The phone app's native shell: a full-screen WebView whose UI lives in the APK assets as plain ES
modules, with small Java bridges for the device boundaries. Built **without Gradle** —
`javac → D8 → aapt2 → zipalign → apksigner` (decision 2026-12-19, [PLAN.md](../../PLAN.md)),
following PiChat's proven pipeline. No Android Studio, no Metro, no Gradle daemon.

## Status: PiChat's app, on the bridge

`assets/` **is** PiChat's `public/` (the phone's checkout, RUNBOOK.md "PiChat reference"): its
`state.js` reducer, `render.js` painter, `app.js` effects and every module they import, its styles,
themes and fonts, byte for byte. Only the transport seam is rewritten: PiChat's `api.js` (HTTP and
SSE to pi-serve) is replaced by one with the same exports and answers over the bridge, through
`@pirc/client`'s `ChatBackend`, which maps pi's RPC events to PiChat's wire with a port of
pi-serve's own mapping (`pichat-wire.ts`). Pairing is the other seam: PiChat's six-digit code
screen becomes the bridge's `pirc://pair` link (pasted, scanned or deep-linked) on PiChat's layout.

`assets/UPSTREAM.json` accounts for every shipped file — `verbatim` (with PiChat's sha-256),
`changed` (with why), `replaced`, `omitted` or the shell's own — and `test/upstream.test.mjs` fails
on any drift, so a hand-rewritten view (how the first port went wrong: new markup PiChat's CSS had
no rules for) cannot land silently. Two files are changed: `index.html` (the shell's scripts and
title) and `model-plan.js` (owner, 2026-12-19: **GLM-5.3 Flash · Max** first, PiChat's default
**GLM-5.4 · High** second).

The visual check (`pnpm --filter android visual`) proves the look: one real conversation (pinned
pi, scripted model, the bridge) drawn by Pi RC as shipped and by PiChat's own reference modules,
in the same headless Firefox, must match pixel for pixel (first run: 0 of 376,980 pixels differ).

Your own shell commands run on the laptop, in the chat's folder: `!command` shares its output with
pi in your next message, `!!command` keeps it from pi (PiChat's composer; `runBash` in `api.js`).

Not over the bridge yet — PiChat's controls for these answer with an error or an empty list: folder
browsing and new workspaces (`fetchDirs`, `createWorkspace`), document uploads, trash and delete,
dictation, installs, artifacts, the plan quota, and search beyond titles. The
home screen's `~` shortening is off (the bridge does not say the laptop's home).

## Layout

| Path                        | Contents                                                                   |
| --------------------------- | -------------------------------------------------------------------------- |
| `AndroidManifest.xml`       | `minSdk 26`, `targetSdk 34`, one activity, `INTERNET`+`VIBRATE`            |
| `java/src/dev/pirc/shell/`  | The activity, asset server, glue, secret store, PiChat's capability bridge |
| `java/test/dev/pirc/shell/` | JVM specs for the pure logic (JUnit console runner)                        |
| `assets/`                   | PiChat's `public/` plus the shell's files; the built `pirc/` client        |
| `assets/UPSTREAM.json`      | The port manifest: every file's relation to PiChat                         |
| `test/*.test.mjs`           | PiChat's web specs (ported with its modules) and the shell's own           |
| `tools/fetch-tools.sh`      | Downloads pinned JDK, build-tools, android.jar, r8, JUnit                  |
| `tools/run-specs.sh`        | Compiles and runs the JVM specs                                            |
| `tools/run-web-specs.sh`    | Builds the client and runs the web specs on Node                           |
| `tools/build-client.sh`     | Compiles `@pirc/protocol` + `@pirc/client` to browser ES modules           |
| `tools/build-apk.sh`        | Builds and signs `build/apk/shell.apk`                                     |
| `tools/upstream.mjs`        | Rewrites the manifest from a PiChat checkout                               |
| `tools/visual/`             | The visual check: Firefox over WebDriver BiDi, PNG diff, PiChat's side     |
| `scripts/verify-*.sh`       | On-device proofs: boot, pairing, chat                                      |

The shell's own page files: `shell.js` (deep-link pairing; `am start --es open <newest|id|folder>`
clicks that chat's drawer row; saves the composer's draft whenever the page is hidden),
`launch.js` (what a boot brings back: when Android stopped the app in the background and recreates
it with its saved state, `shellBridge.launchKind()` answers `resumed`, and the chat that was open
and the draft come back; when the person opens the app after closing it, the answer is `fresh` and
the app starts on New Chat; switching away and back while the app runs reloads nothing),
`shell.css` (the shell's screens, the connection notice, and the waiting notes), `platform.js`
(the client's browser platform, the stored pairing, the remembered chat's id and draft), `scan-view.js` + `vendor/jsqr/` (the QR scanner),
`pair-notes.js`, `connection-notice.js` (a "Reconnecting to your laptop…" pill once the bridge has
been unreachable for 1.5 s, or a version-mismatch notice at once; `api.js` feeds it every connection
state). When the app comes back to the screen (`onReturn` in `platform.js`), `api.js` has the
client reconnect at once, and it logs every connection state under the `pirc` tag. PiChat's boot awaits `fetchWorkspaces` last, which waits out an unreachable laptop (the
client's `waitForWorkspaces`), so a boot started offline finishes once the laptop is back instead of
leaving a `boot failed` banner. Every wait the network makes shows on screen as the π mark
(`wait-mark.js`), never words or placeholder shapes (owner decision 2026-12-19). The mark is the
logo cell by cell, with a light sweeping its pixels diagonally. A chat with no transcript yet shows
it in the card, where home shows the logo, until its first snapshot. A first message sent from New
Chat shows at once, streaming, while the laptop makes the chat. The drawer's first load and a
search show the mark small, and so does the model being applied. It fades in after 250 ms, so a
wait the phone answers from its own store shows nothing, and it holds still under reduced motion.
Screen readers hear an `aria-label`.
These are the `changed` entries for `state.js`, `render.js` and `app.js` in `UPSTREAM.json`.
`local-store.js` is the phone's IndexedDB store (database `pirc`,
object store `kv`), which `api.js` hands the client. That store makes chats open from the phone,
makes only what changed come over the network, and lets the drawer and search work offline. If
IndexedDB cannot open, `api.js` falls back to memory, and unpairing clears the store.
IndexedDB belongs to the page's origin: if the asset server ever falls back from port 7877 to
another port, the app starts with an empty store. The page imports the compiled client by relative path (`./pirc/client/index.js`;
`build-client.sh` rewrites the client's one bare `@pirc/protocol` import), so the same files load
in the WebView and in Node's specs with no import map. Formatting under `apps/android` follows
PiChat's Prettier config (`.prettierrc.json`), which keeps the verbatim files byte-identical under
`pnpm format`.

Two owner-approved divergences from PiChat (2026-12-19, recorded in `UPSTREAM.json`): a run
started on the laptop reads as live here (the activity row shows its live label and dots, not a
settled summary), and the sideways gestures changed — tabs switch only by their buttons, and the
drawer drag from closed starts only on the screen's left half or the composer, on every screen.

The composer's **Add → Photo** opens Android's own picker: `MainActivity.ShellChrome` answers the
WebView's `onShowFileChooser` with the picked uris, as PiChat's shell does. `PendingPick` holds the
request while the picker is open and gives it exactly one answer (`null` when cancelled), because
the WebView opens no further picker until the last request was answered.

Every downloaded artifact is pinned by sha256 (`tools/fetch-tools.sh`); the android.jar, r8 and
JUnit pins match PiChat's proven set, the JDK and build-tools pins match the vendors' published
hashes. Downloads and extracts are gitignored. (`setup` is avoided as a script name: it collides
with pnpm's built-in `pnpm setup` command.)

## Use

```sh
pnpm --filter android fetch-tools      # fetch and verify the pinned tools (once)
pnpm --filter android spec             # run the JVM specs (no device needed)
pnpm --filter android test             # run the web specs (part of pnpm test)
pnpm --filter android visual           # Pi RC vs PiChat, pixel for pixel (needs firefox, the reference)
pnpm --filter android apk              # build and sign build/apk/shell.apk
pnpm --filter android verify-on-device # install + launch + assert on the attached phone
```

The signing key `.keystore` is created on the first `apk` and never committed; keep a backup — a
new key means uninstalling the app first.

## The two page bridges

- **`window.PiChatShell`** is PiChat's: `claim()` hands the app page a fresh token once per load
  (`ShellCapability`: only `http://127.0.0.1:<asset port>/` may claim it), and `copy`, `haptic`
  and `immersive` answer only calls carrying it. PiChat's `bridge.js` uses it unchanged.
- **`window.shellBridge`** is the shell's: the pairing secret (`getSecret`, `putSecret`),
  `deviceName`, `log` (logcat tag `pirc`, the markers the verify scripts read) and
  `linkListenerReady`. Back asks `window.piChatBack()` first, then sends the app to the background.

## Open design points (settled in their slices)

- **`shellBridge` is not token-gated.** It holds the pairing secret; while the page loads only its
  own assets (no artifact frames over the bridge) no other frame exists, but gate it behind
  `ShellCapability` before any third-party frame can load.
- **Cleartext.** The manifest permits cleartext (`usesCleartextTraffic`): the page's origin is
  loopback, and the bridge rides the tailnet (PLAN.md, Binding). A stricter model — TLS with a
  pinned key like PiChat's — is a Phase 7 security-review question, not a shell detail.
- **CI.** The web specs run in `pnpm test` (the unit stage); `fetch-tools`, `spec`, `apk` and `visual` are
  not part of the gate (CI needs the JDK, the tool fetch, Firefox and the PiChat reference).
- **Java formatting.** PiChat pins google-java-format; adopt it if the repo wants a gate for
  `.java` files.
