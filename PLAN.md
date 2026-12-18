# PiChat — pi + GLM remote control for this phone

Goal: use pi (with GLM) from a native-feeling Android app on this phone, the way
`claude rc` + the Claude mobile app already work here. One device, both ends:

```
PiChat APK (Java + WebView, ~1 MB)     built on-device with:
  chat UI ← rendered from pi-serve       javac + r8.jar + aapt2 + zipalign + apksigner
  (later: mic → POST audio)              (all already installed except r8.jar)
            │ HTTP + SSE, 127.0.0.1:7777
            ▼
pi-serve (Node, pi SDK, in Termux) ──── whisper.cpp (M4, local STT, no Google)
  sessions: new / list / resume / fork    termux-notification on run completion
  streaming: text deltas, tool calls      boot script + supervisor daemon
            │
            ▼
  GLM (zai-coding-cn / glm-5.3) via ~/.pi/agent auth — already configured
```

The Claude app routes phone→Anthropic cloud→phone because Anthropic hosts the
bridge. Nobody hosts a bridge for pi, so we self-host it — and since the app and
Termux live on the same phone, the bridge is just an HTTP server on loopback.

---

## 1. Requirements (from discussion)

The frontend had to satisfy, verbatim from the user:

- a) looks good
- b) feels / performs native
- c) not bloated — no Chrome requirement (device avoids Chrome)
- d) works on this phone: **LineageOS + microG, no Play Services, no Chrome**
- Voice input is a first-class feature — but **built last** (milestone M4).

Also inherited: mirror the lifecycle conventions of the existing `claude rc`
setup (boot start, wake lock, supervisor with restart, log discipline, `rc-*`
style shell helpers).

## 2. Environment (verified on this device)

| Fact | Value |
|---|---|
| OS | LineageOS + microG, no Play Services, no Chrome |
| Termux packages | `openjdk-21` (javac, keytool), `aapt`/`aapt2` 16.0.0.4, `apksigner` 37.0.0, `zipalign`, `android-tools` (adb), `nodejs-lts` 24.22.3, `clang` 21.1.8, `cmake` 4.5.1 |
| RAM / disk free | 11 GB / ~151 GB on `/data` |
| pi | 1.7.0 at `~/.pi/agent/install/releases/1.7.0/...`, settings: `zai-coding-cn` / `glm-5.3`, key in `~/.pi/agent/auth.json` |
| pi sessions | `~/.pi/agent/sessions/<cwd-slug>/…jsonl` |
| Reference setup | `~/.local/bin/claude-rc-daemon`, `~/.termux/boot/start-claude-rc` (patterns to copy) |

WebView availability: LineageOS ships the AOSP `Android System WebView` as part
of the system. The shell renders into it; no browser install, no Play Services.
**To verify on first APK build (see risks).**

## 3. Frontend decision: why a WebView-shell APK

Considered, in order:

1. **React Native** — feasible on-device (JDK 21 + `aapt2FromMavenOverride`,
   old-arch RN 0.74 + JSC since hermesc is x86_64-only) but painful: ~1 GB
   Maven downloads, Gradle + Kotlin + Metro daemons competing for RAM, build
   tax on every experiment. Rejected for effort, not impossibility.
2. **Flutter** — dead: Flutter/Dart host toolchain ships x86_64 Linux only, no
   aarch64 host build. Cannot run in Termux without emulation.
3. **PWA in a browser** — rejected by constraint (c)/(d): would require Chrome
   (not installed, unwanted) and its voice path (Web Speech API) is a
   Google-services feature that cannot work on microG anyway.
4. **WebView-shell APK** — chosen. The UI is a web app served by pi-serve and
   rendered inside a ~200-line Java Activity. All product logic lives in the
   web layer + Node. Native layer kept deliberately so small that its language
   barely matters.

How the choice answers the criteria:

- (a) full control of UI in HTML/CSS/JS; chat is the category where web
  rendering genuinely matches native.
- (b) own icon, fullscreen, no browser chrome; mobile-first CSS (safe-area
  insets, no tap highlight, momentum scroll) and `navigator.vibrate` haptics
  (supported in WebView).
- (c) APK ~1–2 MB; renders in the system WebView that LineageOS already ships;
  zero Google/Play dependencies in the whole stack.
- (d) nothing requires Play Services — including voice, which runs whisper.cpp
  locally in Termux (M4).

**Why Java, not Kotlin, for the shell:** Kotlin is the right call for real
Android apps (Compose, AndroidX, coroutines) — this is not that app; it is a
launcher. ~200 lines of glue: WebView, permission callback, file chooser, JS
bridge. At that size Kotlin's advantages are worth ~40 lines; its costs on this
hand-built toolchain are real (kotlinc is installable — Termux has 2.4.21 — but
adds ~30–60 s compiles vs ~2 s for javac, plus `kotlin-stdlib` bundling and r8
keep-rule footguns). javac is already installed; r8 desugars lambdas so we write
modern-ish Java. Reversible later: one-file migration if the native surface
ever grows.

## 4. Architecture details

### 4.1 pi-serve (Termux, Node)

- Single `.mjs` server, **zero npm dependencies** (Node built-ins only).
  - HTTP: REST-ish endpoints (session list/new/resume, prompt, abort/steer).
  - SSE (`text/event-stream`) for server→client streaming: text deltas, tool
    call begin/end, run lifecycle. WebView has `EventSource` — no WebSocket
    handshake/framing needed; client→server is `fetch` POST.
- Embeds pi via the **SDK**: `createAgentSession()`,
  `SessionManager.create/continueRecent/open/list(cwd)`,
  `AgentSessionRuntime` for `newSession/switchSession/fork`,
  `session.prompt/steer/followUp/abort`, `session.subscribe()` for events.
  SDK import: the installed package
  `~/.pi/agent/install/releases/<ver>/node_modules/@earendil-works/pi-coding-agent`
  (exports `.` → `dist/index.js`). **Resolve the release dir at startup** so
  `pi update` doesn't break the server.
- Session routes lazily re-open ids not held in memory
  (`sessions.open` → registered run), so clients survive server restarts:
  re-attach replays the persisted transcript. Unknown ids still 404.
- Sessions are per-cwd: the UI offers a project picker over `~/projects/*`;
  new sessions get the chosen cwd; resume lists `SessionManager.list(cwd)`.
- Serves the web UI from `public/` (no build step — vanilla ES modules).
- Binds **127.0.0.1:7777** by default. Optional later: tailnet bind + token.
- Completion notification: `termux-notification` when `agent_settled` fires
  with no connected SSE client (needs Termux:API app — check when we get there).

#### Page fetching (`fetch` tool, `src/fetch-tool.mjs`)

- A first-class tool, beside `web_search`: one URL in, the page's readable
  text out — no shell, no curl. The model is told to read pages with `fetch`
  and never with curl or wget.
- The chain, in `src/page-reader.mjs`, is Bypass Paywalls Clean's, in the
  order the extension tries it, then its last resort:
  1. **Ask as the site's rule says** (`src/bpc.mjs`): BPC's `sites.js` says
     per site how a request must be shaped to be answered whole — Googlebot's
     or Facebook's user-agent, Google's referrer, an empty cookie jar, custom
     headers, a forged `X-Forwarded-For`. Vendored as data
     (`vendor/bpc/sites.json`, pinned by the package's sha256 in
     `tools/fetch-bpc.sh`, refreshed by `just bpc`), indexed once at startup.
  2. **Ask as Googlebot** when the site refuses a plain request.
  3. **Ask with its own name** (`pichat-fetch/1.0`) when it refuses browsers
     and crawlers alike — encyclopedias rate-limit browsers, not named agents.
  4. **Come back with the cookies the site set**, minus the ones its rule
     drops, when the rule keeps cookies.
  5. **Read a copy from archive.today, then the Wayback Machine** when the
     live page shows only its free part (`src/archives.mjs`): what BPC does
     for the sites it marks "fetch from archive.is".
- `src/article.mjs` turns HTML into markdown: metadata from JSON-LD and
  `<meta>`, the article found by Readability's paragraph scoring (any block
  holding only inline text counts as a paragraph — archive.today rewrites
  every `<p>` into a styled `<div>`), chrome pruned by tag, role and class
  name. JSON, plain text and PDFs (poppler's `pdftotext`) come back as text.
- The result's header tells the model how the text was read, what happened
  on the way, and — the point — whether it is the whole article or only the
  free part. Budget 45 s, body ≤ 15 MB, article ≤ 20,000 characters unless
  the model asks for more.
- Measured on device (2026-12-16): Guardian (refuses plain requests, admits
  Googlebot) 1.2 s whole; Business Insider and the NYT directly under BPC's
  rules, under 1.2 s; FT and Bloomberg (Cloudflare refuses everything) whole
  from archive.today in 7–12 s; an arXiv PDF in 0.9 s. Sites BPC lists as
  "no fix" with no archived copy come back as paywalled, said so.
- What a fetch cannot pass, learned from the first week's 133 calls
  (STATE.md, 2026-12-18): a Cloudflare managed challenge refuses every
  client that is not a browser, whatever its headers — 11 of the 29
  failures — and pages filled in by scripts come back as shells. Until a
  render route exists (the app's WebView loading what the HTTP chain was
  refused), the archives are the only recourse for those.

#### Web search (`web_search` tool, `src/web-search.mjs`)

- Every session gets a `web_search` custom tool via `createAgentSession({
  customTools })` — no opt-in, new and resumed sessions alike.
- Provider chain, first configured provider wins:
  1. **Z.ai search-prime** — agentic search API returning LLM-ready page
     extracts; zero-config here because it reuses the credential pi already
     holds in `~/.pi/agent/auth.json` (verified live). Errors arrive as
     non-200 statuses *or* a 200 envelope with `success: false`; both are
     handled.
  2. **Exa** — agentic index (page text, `startPublishedDate` freshness);
     key in `~/.pichat/search.json` (`"exaApiKey"`) or
     `PICHAT_EXA_API_KEY`. Free tier ≈ 1,000 requests/month.
- No scraping fallbacks: keyless engines (DuckDuckGo HTML) were tried and
  rejected — anti-bot challenges (HTTP 202) make them non-deterministic.
- Reliability: per-chain timeout (`AbortSignal.any` + `AbortSignal.timeout`),
  one retry on Exa 429, provider fallback, and graceful `isError` results so
  the model adapts instead of the run dying. Config precedence:
  env > `search.json` > pi credential (zai only).

### 4.2 Shell APK (Java)

- One `Activity` + `WebView`; `WebSettings` with JS enabled, dark background;
  loads `http://127.0.0.1:7777`; friendly error screen if server is down.
  Later (optional): bundle `assets/` copy of the UI as offline fallback.
- Mic permission + audio recording hook reserved for M4 (stub now).
- Manifest: `minSdk 26` (adaptive icon only; was 24), `targetSdk 34`, `usesCleartextTraffic` limited to
  127.0.0.1 (network security config), no INTERNET-wide cleartext.
- App name: **PiChat** (decided 2026-12-02). Icon: the pi logo (decided).

### 4.3 Build pipeline for the APK (no Gradle, no Kotlin, no NDK)

Everything already present except r8 and android.jar:

1. `javac --release 11` (or 8) with `android.jar` on the classpath
2. `java -cp r8.jar com.android.tools.r8.D8` → `classes.dex`
   (r8 from Google's Maven: pure JVM, runs on aarch64)
3. `aapt2 compile` + `aapt2 link -I android.jar --manifest …` → base APK
4. add `classes.dex` (+ assets) into the APK zip
5. `zipalign` (Termux)
6. `apksigner sign` (Termux) with a `keytool`-generated keystore in
   `~/projects/pichat/.keystore` (never leave the device)

`android.jar`: community-hosted (Sable/android-platforms, API 34) — download
once, cache. Install the APK via `termux-open` (system package installer) or
`adb connect localhost:<port>` (wireless debugging, android-tools installed).

### 4.4 Voice (M4, last) — why local STT

No Play Services ⇒ no Google speech service; Web Speech API and Gboard-style
dictation are unavailable regardless of frontend. So: mic in the app → POST
audio → whisper.cpp in Termux (builds natively with clang; ggml-base.en
148 MB, faster than realtime on this SoC) → text into the composer. GLM already
tolerates fuzzy transcriptions. Alternative if whisper.cpp misbehaves: vosk.
**Deferred entirely until M1–M3 are done and stable.**

### 4.5 Always-on lifecycle (mirrors claude-rc pattern)

- `~/.termux/boot/start-pi-serve` — Termux:Boot at phone boot; no-op if
  running; wake lock; log rotation.
- `~/.local/bin/pi-serve-daemon` — supervisor loop: restart on exit with 15 s
  backoff, log rotation (size-based), fixed PATH, runs from `~/projects`.
- `.bashrc` helpers: `pi-serve-status`, `pi-serve-log`, `pi-serve-stop`.
- Log discipline like the claude setup: small event log + why-it-died lines;
  verbose debug rotated separately.
- `~/projects/pichat/AGENTS.md` (or in each project) so pi sessions know the
  Termux environment; pi auto-discovers AGENTS.md.

## 5. Milestones

| # | Deliverable | Acceptance |
|---|---|---|
| M0 | This plan, project folder | done |
| M1 | `pi-serve` core: HTTP+SSE, session list/new/resume, prompt with streaming, abort; web UI v1 (chat, session list) | full chat round-trip with visible streaming, tested from any browser on the phone |
| M2 | Shell APK + build script (`build-apk.sh`) | signed APK installs on this phone, loads the UI, chat works **from the installed app** — this validates the app→loopback→Termux path, the main technical risk |
| M3 | Boot/daemon/notification integration | survives reboot; sessions resumable; notification on completed run |
| M4 | Voice: whisper.cpp + mic flow | dictate a prompt, appears as text, sent |

UI polish (markdown rendering, tool-call display, themes) is continuous
incremental work inside M1–M4, not a milestone of its own.

## 6. Risks & fallbacks

| Risk | Severity | Fallback |
|---|---|---|
| Android app sandbox can't reach Termux's 127.0.0.1 listener (SELinux/netns) | the one real unknown; cheap to test in M2 | bind `0.0.0.0`, app connects via phone's LAN IP (same Wi-Fi); add a token |
| AOSP WebView absent/dated on this ROM | unlikely (LineageOS ships it) | install a WebView provider from F-Droid |
| r8.jar fetch/version quirks | low | pin a known version; or use older `dx` route |
| javac target vs old Android | low | `--release 8` |
| whisper.cpp build/runtime issues on Termux | medium, deferred | vosk |
| pi SDK API drift across pi updates | medium | resolve release dir at start; pin to known-good; pi updates are deliberate here |

## 7. Explicitly not doing

- Gradle, AGP, Kotlin, AndroidX, NDK — nothing in the stack needs them.
- RN / Flutter / any JS-to-native framework.
- Push infrastructure, multi-user, HTTPS, public exposure.
- Hermes, Metro — no JS bundler; the web UI ships as plain files.

## 8. Open decisions

- Port (placeholder: 7777; anything free).
- Whether resume UI shows sessions from all `~/projects/*` dirs or per-project.
- Tailscale/tailnet exposure + token auth (deferred until asked for).
- (e) — the user's PWA criteria list was cut off after (d); if there was an
  (e), surface it before M2.

---

*Pattern credit: lifecycle design copies the proven `claude rc` setup on this
device (`~/.local/bin/claude-rc-daemon`, `~/.termux/boot/start-claude-rc`).*
