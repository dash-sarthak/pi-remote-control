# STATE.md — where pitalk stands

Resume point for a fresh session. Binding standards: [AGENTS.md](AGENTS.md).
Architecture and milestones: [PLAN.md](PLAN.md). This file records _done_,
_decisions_, _gotchas_, and _next_.

## Status snapshot (2026-11-30)

- **M0** done. Toolchain gates green end to end.
- **M1** done in substance: pi-serve (HTTP+SSE+sessions) and the web UI are
  working on-device, verified by specs, fixture screenshots, and live GLM
  round-trips. A browser on the phone reaches `http://127.0.0.1:7777`.
- **M2** (APK shell) not started. **M3** (boot/daemon) not started. **M4**
  (voice) not started.
- A background server is (usually) left running for the user to check UI work:
  `pgrep -f "[s]rc/main"` to find it, kill before restarting with new code.

## What exists

### Server (`src/`, zero runtime deps, `.mjs`)

- `server.mjs` — HTTP glue. All routes JSON unless static:
  - `GET /api/workspaces` → `{defaultPath, workspaces}` (default first)
  - `POST /api/workspaces {path}` → mkdir -p semantics, `~` expansion,
    idempotent 200/created 201, rejects relative + non-directory targets,
    persists to `~/.pitalk/workspaces.json`
  - `GET /api/dirs?path=` → `{path, dirs}` non-hidden subdirs (browser)
  - `GET /api/sessions?cwd=` / `POST /api/sessions {cwd, id?}` (open-by-id)
  - `GET /api/sessions/recent?limit=` → cross-workspace recents, newest first
  - `GET /api/sessions/:id/messages` → transcript (`{messages}`); `POST` same
    path `{text}` → **SSE stream** (`delta`, `tool start/end`, `thinking`
    handled client-side, `settled`, `error` frames)
  - `POST /api/sessions/:id/abort`
  - static shell from `public/` (traversal-safe resolver `static-files.mjs`)
- `pi-sessions.mjs` — the pi SDK **adapter (port pattern)**. The SDK module is
  injected (resolved at boot in `main.mjs` from the newest release under
  `~/.pi/agent/install/releases/<ver>`), so specs run without the package.
  Normalizes pi events: `text_delta`→`delta`, `thinking_delta`→`thinking`,
  `tool_execution_*`→`tool start/end`, `agent_settled`→`settled`. Flattens
  messages (user content may be a block array — that was the `[object
Object]` bug).
- `workspaces.mjs` — pure list helpers (default-first, dedupe, JSON I/O).
- `releases.mjs` — highest-version release dir (numeric compare).
- `sse.mjs` — SSE frame encoder.
- `main.mjs` — wiring: 127.0.0.1:7777, ensures `~/conversations` and
  `~/.pitalk/` exist, log at `~/.pitalk/pi-serve.log`.

### Web UI (`public/`, vanilla ES modules, no bundler)

- `state.js` — pure chat state machine (views home/chat, drawer, workspaces,
  browser, transcript, streaming turn with thinking + tools). Thinking rows
  are **per-message and persistent**: transcript rows carry thinking (from
  pi thinking content blocks), quiet `Thinking ›` rows remain after settle,
  toggle by message index (`toggleActivityAt`). All behaviors spec'd in
  `test/state.test.mjs`.
- `render.js` — builds the persistent skeleton once (inputs keep focus) and
  renders state into it: home (π logo + greeting + composer), chat
  (transcript + composer), drawer overlay (workspaces, browser, recents with
  `</>` mark on non-scratch sessions), banner, per-message activity row
  (pulsing dots + label + chevron expand → thinking text + tool chips).
- `markdown.js` — pure markdown → AST (paragraphs, headings `#`–`####`,
  bullets/ordered lists, fenced code **with language tags**, inline
  bold/italic/code/links). render.js turns AST into DOM nodes — model output
  is never `innerHTML`-ed (XSS-safe by construction).
- `sse-reader.js` — SSE parser over fetch body streams (`EventSource` cannot
  POST); reassembles split chunks, skips comments, SSE-spec dispatch rules.
- `scroll.js` — pure bottom-pinning policy (`isPinnedToBottom`, `keepPinned`,
  48px slack). Used for: renders, `visualViewport` resize (keyboard), send.
- `greeting.js` — time-of-day greeting (never repeats consecutively, spec'd
  with randomized reruns).
- `api.js` — fetch wrappers; every non-OK response throws (surfaces in the
  banner).
- `app.js` — thin wiring: menu/drawer, workspace browser, recents
  (open-by-id+cwd), composer on home AND chat (home send auto-creates a
  session in the scratch workspace), abort, activity toggle (delegated),
  `visualViewport` sizing + pinning, boot-error banner.
- `styles/tokens.css` — design tokens: zinc-dark palette in hex/rgba (older
  WebView-safe), type scale, radii, spacing, motion, safe-area vars.
- `styles/app.css` — consumes tokens only. Claude/ai-elements-style: user
  bubble right / assistant plain full-width, mono tool chips, rounded
  composer shell with circular ↑/■ button, drawer/scrim, dots animation
  (reduced-motion aware).
- `vendor/fonts/*.woff2` — Inter Variable + JetBrains Mono Variable (latin),
  pinned by sha256 in `tools/fetch-fonts.sh` (wired into `just setup`).

### Tests (`test/*.test.mjs`, node:test + assert/strict)

89 specs: static-files, sse, server (API contract w/ fake port),
workspaces, releases, pi-sessions (adapter w/ fake SDK), state, scroll,
markdown, greeting, shell (HTML invariants), toolchain, Java smoke.

## Verification loops (use them)

- `just check` — fmt (prettier + google-java-format) → tsc strict → node
  specs → JUnit. **Every change ends here green.**
- `just visual` — self-contained: boots fixture server (8899) + pi-serve
  (7777, reuses a healthy one, health = `/api/workspaces`), screenshots
  fixtures (home/chat/drawer/browser + product page) at 412×915 into
  `build/shots/`, then runs `tools/visual/ui-smoke.mjs` — a **real GLM
  round-trip through the exact UI code path** (openSession → streamPrompt →
  state actions, asserts the streamed reply).
- `just shot <path>` — single product-page screenshot.
- Screenshot review workflow: fire the shots, then READ each png (images
  render for me) and compare against intent. This caught real bugs.
- Fixture pages live in `tools/visual/*.html` (gitignored output in `build/`).
  They import the real `public/render.js` + `public/state.js` — no product
  hooks. `tools/visual/serve.mjs` serves the repo root on 8899.
- After UI changes: restart the background server (`pkill -f "[s]rc/main"`
  **in its own command** — see gotchas) so the user's browser gets new
  endpoints; static files are read per-request, endpoints are not.

## Decisions made (don't relitigate without cause)

- Port/adapter everywhere: fakes in specs, real SDK only in `main.mjs`.
- SSE-over-POST with a custom reader (EventSource is GET-only).
- Zinc-dark hex/rgba tokens, not oklch — older Android System WebView.
- Vendored variable fonts (OFL, latin subset) pinned by sha256 — same
  discipline as JVM jars in `tools/fetch-java-tools.sh`.
- Markdown as pure AST + DOM renderer; no markdown dependency, no innerHTML.
- Workspace model: `~/conversations` is the always-first scratch workspace;
  user-added workspaces persist in `~/.pitalk/workspaces.json`; directory
  selection by browsing (`/api/dirs`), not typing; no path restriction to
  `~/projects` (user's call).
- Home-screen-first UX (Claude-style): no workspace/session selection to
  start a chat; picker lives in the drawer; recents carry a `</>` mark for
  project sessions.
- Zero runtime deps; dev deps exactly 3 (typescript, @types/node, prettier).
- pty via `node-pty` rejected (native addon violates supply-chain policy);
  voice (M4) will use whisper.cpp, not Web Speech (no Play Services).

## Gotchas learned (these bit us)

- **Stale state lies two ways**: a long-running server keeps OLD endpoints
  (static files fresh, routes stale), and headless Firefox reuses
  `~/.mozilla` cache (stale modules). `just visual` now health-checks 7777
  and screenshots with `--profile "$(mktemp -d)"`.
- `pkill -f` matches **your own shell** if the pattern appears anywhere in
  the command line — run pkill alone, never compound it with a relaunch
  (`setsid node src/main.mjs … &` survives; plain `(… &)` also worked).
- Prettier (`just fmt`) reflows files; anchored edits fail after it runs —
  re-read before editing, and never edit without exact current text.
- node:test runs `describe` bodies **after** module top-level code: clean up
  fixtures in `after()`, not trailing top-level statements.
- Author CSS `display:flex` beats UA `[hidden]`; `.hidden` must sit before
  later same-specificity rules → use the `!important` override block.
- SSE: a block with no `data:` line dispatches nothing (spec rule we
  implement); fence markers may carry a language tag (` ```js `).
- pi SDK facts (v1.7.0): user message content is a **block array**;
  `thinking_delta` exists on `assistantMessageEvent`; `session.messages` is
  a property, not a method; `SessionManager.list/listAll/open(path)` (open
  needs the path, resolve id→path via listAll); events: `text_delta`,
  `tool_execution_start/end` (`toolName`), `agent_settled`.
- Editor "Problems" (ts7044 hints) are suggestion-level — `just check` can
  be green while the panel is noisy; annotate params to keep it clean.
- `bun`/`npm` registry is pinned; `npm ci` only via `just setup`.

## Environment facts

- Termux, aarch64; node 24 LTS; OpenJDK 21; firefox 161 (headless screenshots
  need **absolute** output paths); `~/shared/inbox` is the user's dropbox for
  screenshots (they review `~/shared/outbox` for files from us).
- pi 1.7.0 at `~/.pi/agent/install/releases/1.7.0`; GLM via zai-coding-cn,
  key in `~/.pi/agent/auth.json` — live prompts cost real tokens; keep smoke
  prompts tiny ("Reply with exactly one word: pong").
- pi mascot candidate for branding: dist asset `clankolas.png` (copied to
  `~/shared/outbox` once); current home uses an inline SVG `π` mark.

## Next (in rough order)

1. **M2 — APK shell**: `java/src` WebView activity (minSdk 24, targetSdk 34,
   cleartext to 127.0.0.1 only), build pipeline javac → d8 → aapt2 → zipalign
   → apksigner (no Gradle/Kotlin/NDK), fetch r8.jar + android.jar pinned;
   validates the app→loopback→Termux risk (PLAN §6). First visual check via
   `adb exec-out screencap`.
2. **M3 — lifecycle**: `~/.termux/boot/start-pi-serve`, supervisor with
   backoff + log rotation, `termux-notification` on `agent_settled` with no
   SSE client, `.bashrc` helpers (`pi-serve-status/log/stop`).
3. **UI polish backlog**: session title in chat header; remember last
   workspace; copy-message action; steer/followUp on mid-stream send
   (currently ignored); scroll-to-bottom FAB when scrolled up; `just shot`
   health-check (stale server now fails silently).
4. **M4 — voice**: whisper.cpp in Termux, mic in APK, POST audio → text.

## Definition of done (binding)

Spec red → minimal green → `just check` end-to-end green. UI changes also
get `just visual` screenshots **read**, not assumed.
