# STATE.md — where pitalk stands

Resume point for a fresh session. Binding standards: [AGENTS.md](AGENTS.md).
Architecture and milestones: [PLAN.md](PLAN.md). This file records _done_,
_decisions_, _gotchas_, and _next_.

## Status snapshot (2026-11-30)

- **M0** done. Toolchain gates green end to end.
- **M1** done: pi-serve (HTTP + SSE + resumable runs) and the web UI work
  on-device, verified by specs, fixture screenshots, and live GLM round
  trips. The UI is a frontend for pi: it shows thinking, tool calls with
  output, text and errors in pi's order, live and on reopen alike.
- **M2** (APK shell) not started. **M3** (boot/daemon) not started. **M4**
  (voice) not started.
- A background server is (usually) left running for the user to check UI work:
  `pgrep -f "[s]rc/main"` to find it, kill before restarting with new code.

## What exists

### Server (`src/`, zero runtime deps, `.mjs`)

- `server.mjs` — HTTP glue. All routes JSON unless noted:
  - `GET /api/workspaces` → `{home, defaultPath, workspaces}` (default first)
  - `POST /api/workspaces {path}` → mkdir -p semantics, `~` expansion,
    idempotent 200/created 201, rejects relative + non-directory targets,
    persists to `~/.pitalk/workspaces.json` (these are the picker's
    "Recent" directories)
  - `GET /api/dirs?path=` → `{path, dirs}` non-hidden subdirs (picker)
  - `GET /api/sessions?cwd=` / `POST /api/sessions {cwd, id?}` — opening
    an id that is already live **reuses** its handle (never two agents on
    one session file)
  - `GET /api/sessions/recent?limit=` → cross-workspace recents, newest first
  - `POST /api/sessions/:id/messages {text}` → **202**, starts a run and
    returns immediately; **409** while a run is in flight
  - `GET /api/sessions/:id/stream` → **SSE attach**: `snapshot
{running, messages}`, the buffered in-flight run, then live events,
    ending at `settled`. Idle sessions get snapshot + settled at once.
  - `GET /api/sessions/:id/messages` → wire transcript (used by tooling)
  - `POST /api/sessions/:id/abort`
  - static shell from `public/` (traversal-safe resolver `static-files.mjs`)
- `runs.mjs` — one live session + its in-flight run. Buffers every wire
  event until `settled` so late or reconnecting clients replay the run on
  top of the snapshot taken at run start; 15 s SSE heartbeat comments; a
  rejected prompt becomes `error` + `settled`.
- `pi-sessions.mjs` — the pi SDK **adapter (port pattern)**. SDK injected
  (resolved in `main.mjs` from the newest release dir). `wireMessage` prunes
  pi messages (user/assistant/toolResult; others dropped); `wireEvent` maps
  pi events to the wire protocol (`message_start`, `block_start/delta`,
  `message_end`, `tool_start/update/end`, `settled`).
- `workspaces.mjs`, `releases.mjs`, `sse.mjs`, `main.mjs` — as before
  (127.0.0.1:7777, `~/conversations` scratch dir, log at
  `~/.pitalk/pi-serve.log`).

### Web UI (`public/`, vanilla ES modules, no bundler)

- `conversation.js` — **the model** (pure, shared by stream and reload):
  `fromWire(messages)` folds pi messages into turns of ordered blocks
  (thinking / text / tool with status+output+duration), tool results fold
  into their call by id; `applyEvent` folds stream events (incl.
  `user_message`); `segments` lays turns out as user / text / error /
  activity rows (consecutive thinking+tool steps merge across pi's
  per-tool-round messages); `activityLabel` ("Ran 3 commands (1 failed),
  read 2 files"); `toolSummary` (`$ cmd`, `read path`).
- `state.js` — pure app state: turns, status, per-row expansion keys,
  drawer, composer directory (`cwd` picked before a session,
  `sessionCwd` once running), picker, `composerDirectory` chip rule,
  `headerText` (title + subtitle), `tildePath`. `applyWire` handles
  `snapshot` (replace turns, adopt running status) and `settled`.
- `render.js` — persistent skeleton, one composer element that moves
  between home and chat. Header: outlined round menu + title/subtitle +
  outlined round new-chat. Transcript from `segments`; activity rows expand
  to steps, steps expand to output. Code blocks Basecoat-style (language
  header + copy). Markdown via AST, never innerHTML.
- `app.js` — wiring. **Attach loop**: one AbortController-owned attachment
  per session; reconnects every 1 s while visible if the stream drops;
  reattaches on `visibilitychange`; opening a recent = attach.
- `highlight.js` — small lossless tokenizer (keywords, calls, strings,
  numbers, comments) for python/js/ts/shell/go/rust/c/java/json;
  GitHub-dark token colors in `tokens.css`.
- `markdown.js` (fences carry `lang`; GFM tables with per-column
  alignment, wrapped in a horizontal-scroll shell for narrow screens),
  `format.js` (`relativeTime`),
  `icons.js` (inline Lucide SVG constants), `scroll.js`, `greeting.js`,
  `sse-reader.js`, `api.js` (`sendPrompt` with optional base64 images,
  `fetchModels`, `setSessionModel`, `attachStream` → resolves true only
  when `settled` arrived).
- Composer features: up to four photo attachments (chips with remove,
  sent as `{data, mimeType}`), blocked client-side for text-only models
  (`photosBlocked`) and refused 422 server-side; model chip in the
  composer bar opens a bottom sheet (`state.modelSheet`) backed by
  `GET /api/models?provider=` and `POST /api/sessions/:id/model`; the
  session model arrives on every snapshot and is adopted by `applyWire`.
- Fixture views `tools/visual/photos.html` (photo chips + transcript
  photo + model chip) and `tools/visual/models.html` (model sheet),
  shot by `just visual`.
- `styles/tokens.css` + `styles/app.css` — zinc-dark tokens; app.css
  consumes tokens only.

### Tests (`test/*.test.mjs`, node:test + assert/strict)

161 specs: conversation, runs (HTTP-level, controllable fake session),
state, highlight, format, markdown, server, pi-sessions, workspaces,
releases, scroll, greeting, sse(-reader), static-files, shell, toolchain,
Java smoke.

## Verification loops (use them)

- `just check` — fmt → tsc strict → node specs → JUnit. **Every change ends
  here green.**
- `just visual` — fixture screenshots (home/chat/drawer/picker/menu +
  product page) at 412×915 into `build/shots/`, then
  `tools/visual/ui-smoke.mjs`: a **real GLM round trip** (send → attach →
  settled) that also re-attaches and asserts the rebuilt conversation
  equals the streamed one. Fixtures share `tools/visual/fixture.js` (a wire
  transcript with thinking, failed + long tool output, table, code block).
- Screenshot review workflow: fire the shots, then READ each png.
- After UI/server changes: `pkill -f "[s]rc/main"` **in its own command**,
  then `setsid node src/main.mjs >/dev/null 2>&1 < /dev/null &`.

## Decisions made (don't relitigate without cause)

- Frontend for pi: the server passes pi's structure through (pruned); all
  folding lives in one pure client module. Stream and reload must agree.
- Runs are server-owned and resumable; clients attach/replay. Never derive
  "done" from a dropped connection.
- Port/adapter everywhere: fakes in specs, real SDK only in `main.mjs`.
- No directory UI in the drawer. Directory is chosen from the composer's
  **+** menu, only before a session starts; shown as a chip in the
  composer; the default `~/conversations` is never shown anywhere. Recents
  show title + age, `</>` mark on non-default-directory sessions.
- Claude-app-style transcript (activity summary rows), shadcn-style header,
  Basecoat-style code blocks. basecoat-ui-mcp not used (dependency policy).
- Own highlighter instead of Shiki (no build step, no deps).
- Zinc-dark hex/rgba tokens (older WebView). Vendored fonts pinned by sha256.
- Zero runtime deps; dev deps exactly 3. `node-pty` rejected; voice via
  whisper.cpp (M4).

## Gotchas learned (these bit us)

- **Mobile browsers drop long-lived streams** (app switch, screen off). A
  reply that took 3+ minutes vanished because the old client treated a
  dropped stream as "settled" and reloaded an incomplete transcript. Fixed
  by resumable runs + attach loop.
- pi stores one turn as several messages (thinking+toolCalls → toolResults
  → thinking+text). Filtering on "has text" loses thinking and tools.
- Stale state lies two ways: long-running server keeps old endpoints;
  headless Firefox caches modules (`--profile "$(mktemp -d)"`).
- `pkill -f` matches your own shell if the pattern is in the command line.
- Prettier reflows files; re-read before anchored edits.
- node:test runs `describe` bodies after module top-level code.
- `direction: rtl` for left-ellipsis mangles paths (`projects/x/~`).
- Firefox ignores `::-webkit-scrollbar`; scrollbar styling can't be
  verified in `just visual` shots. Fixture pages miss the vendored fonts
  (absolute `/vendor` path), so shots use system fonts.
- Firefox `--screenshot` can beat a page that renders only after a
  fetch: `build/shots/product-home.png` captures the raw skeleton
  (unhidden attach menu, empty header) because boot's first `apply`
  awaits `/api/workspaces`, which the load event does not track.
  Verified pre-existing (stash + reshoot shows the same). Fixture pages
  are immune — they render synchronously at module eval. Real browsers
  are fine; the fix belongs to the `just shot` health check backlog
  item, not to product code.
- Never hand-copy base64 into fixtures — generate it (see
  `build/photo.b64` recipe in session history) and paste the full
  string; a truncated string decodes as a broken image and the shot
  looks empty.
- pi SDK facts (v1.7.0): content block arrays; `thinking` blocks carry
  `.thinking`; toolCall blocks `{id, name, arguments}`; toolResult
  `{toolCallId, content, isError, durationMs}`; assistant `stopReason`
  `aborted|error` + `errorMessage`; events `message_update` with
  `assistantMessageEvent.{type, contentIndex, delta}`,
  `tool_execution_{start,update,end}` (`partialResult`, `result.content`),
  `agent_settled`; sessions expose `model`, `setModel(model)`,
  `modelRuntime`; model objects carry `{provider, id, name, input,
type: 'chat'}`; prompt accepts `(text, { images })`.

## Environment facts

- Termux, aarch64; node 24 LTS; OpenJDK 21; firefox (headless shots need
  absolute output paths); `~/shared/inbox` is the user's screenshot dropbox,
  `~/shared/outbox` for files from us. The user tests in a Chromium-based
  phone browser.
- pi 1.7.0, GLM via zai-coding-cn — live prompts cost real tokens; smoke
  prompt stays "Reply with exactly one word: pong".

## Next (in rough order)

1. **M2 — APK shell**: WebView activity (minSdk 24, targetSdk 34,
   cleartext to 127.0.0.1 only), javac → d8 → aapt2 → zipalign → apksigner,
   pinned r8.jar + android.jar; validates app→loopback→Termux (PLAN §6).
2. **M3 — lifecycle**: boot script, supervisor + log rotation,
   `termux-notification` on settle with no attached client, shell helpers.
3. **UI backlog**: steer/follow-up while a run is in flight (server returns
   409 today); scroll-to-bottom button; `just shot` health check (the
   product-home screenshot race); model sheet could show provider grouping
   once more than one provider exists; fixture font path.
4. **M4 — voice**: whisper.cpp in Termux, mic in APK, POST audio → text.

## Definition of done (binding)

Spec red → minimal green → `just check` end-to-end green. UI changes also
get `just visual` screenshots **read**, not assumed.
