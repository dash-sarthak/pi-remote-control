# CHANGELOG.md

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Coming back to the app reconnects to the laptop right away. A connection attempt made while the app was off screen could hang for many seconds after returning; the app now drops it and starts a fresh one.
- Adding photos to a message works in the Android app: the attach button now opens Android's picker. The app never answered the page's request for one, so the button did nothing.
- The phone no longer sits for about 90 s on a connection that died without a close frame (a radio handoff, a carrier NAT rebind) before noticing. The bridge's pings freed only the laptop's side; the phone now sends a heartbeat request every 10 s and treats one that is unanswered by the next as a drop, so it reconnects and resyncs within at most 20 s.
- Opening a chat with your own photos in it no longer downloads them at full size. The bridge's history already shrank tool screenshots to phone size; it now shrinks a user message's photos the same way (1280 px, JPEG). One conversation carried 4.1 MB of photos in 21 messages, and a first open downloaded all of it. The transcript pi keeps is unchanged: the bridge shrinks only the copy it sends.
- The laptop no longer holds on to a stalled phone connection for about 90 s. The bridge now pings every phone every 10 s and drops one that does not answer, so its side of a dead mobile path (a radio handoff, a carrier NAT rebind) is freed within 20 s and the drop is logged as `disconnected an unresponsive phone`. The phone reconnects and resyncs as after any other drop; noticing the stall from the phone's own side is still to come.
- Picking GLM-5.4 in the app's model sheet now works on laptop sessions instead of failing with "Model not found: zai-coding-cn/glm-5.4". The bridge's pi is now 1.10.0, whose catalog has the model; 1.4.0 did not.
- A phone whose pairing was revoked now goes back to "Pair with your laptop" instead of showing "Reconnecting to your laptop…" for good. The app could not read the laptop's "not paired" answer, because the bridge left out the browser permission headers (CORS) on that check.

### Added

- You can run your own commands on the laptop from the app: `!command` runs in the chat's project folder and shares its output with pi in your next message, and `!!command` keeps it from pi. The output streams into the chat, the stop button stops the command, and a command still running when the phone loses its connection is picked up again on return. The app and the bridge must be updated together (protocol 5).
- The bridge can serve encrypted connections (`wss://` and `https://`) with a `"tls"` certificate and key in its config, which is the groundwork for reaching the laptop from any network through the relay. It picks up a renewed certificate without a restart, and warns two days before the certificate expires. A `"publicUrl"` config field makes `pair` print the relay's `wss://` address in the pairing link. Pairing links with `wss://` addresses work in the app.
- The phone can reach the laptop from any network, with no Tailscale and no cable: pair it once with the relay's `wss://` address (RUNBOOK.md, "Reach the laptop from anywhere"). The relay only forwards encrypted bytes; the encryption ends on the laptop. The certificate renews by itself, and the desktop shows a notice if a renewal fails.

### Fixed

- Sending a message no longer waits for the whole chat to download first. The app downloaded the open chat's full history before every send, and again on every return to the app: 1.5 to 9.6 s for one chat, measured on the phone. It now keeps each chat's history current from the live events and downloads it again only after the connection drops.
- Opening a chat with screenshots in it downloads much less: the bridge now sends tool screenshots at phone size (1280 px, JPEG) in the history, so one chat went from 3.7 MB to about 1 MB. Live replies still show screenshots at full size.
- The bridge no longer crashes when a pi process exits while a large command (a prompt with photos) is still being written to it; that request now fails with pi's exit, and the bridge keeps serving.
- The app no longer gets stuck on `boot failed: NotConnectedError` when it starts while the laptop is unreachable. It shows "Reconnecting to your laptop…" and finishes starting by itself once the laptop is back. An app and a bridge of different versions say so instead.

### Changed

- Protocol version 4 (`get_history`, `heartbeat`): update the bridge and the app together; a mismatched pair shows a version notice.
- The repository's gate runs on Node's own test runner: the specs are compiled once and run in two tiers (in process, then one file at a time for those that start the pinned pi), `pnpm verify` is six plain stages (format, typecheck, compile, unit, contract, lint), each under a timeout, and turbo, vitest and jest are gone. A full run on the phone takes 146 s instead of 191 s and peaks at 21 processes instead of 30. The Expo app's specs left the gate; the app itself goes in #17.

### Added

- The app keeps your chats on the phone. A chat you have read before opens at once from the phone, even with the laptop unreachable, and the laptop then sends only what changed since: nothing, for a chat nothing happened in. The chat list and workspaces show at once at start-up and offline. Search now finds words inside chats you have read, with a snippet, not only titles.

- The app remembers where you were when you switch away. If Android stops it in the background, switching back brings back the chat you had open and your unsent draft. Opening the app after closing it (swiping it away) starts on New Chat. A `pirc://pair` link or an `open` deep link still wins over the restore. `verify-chat` proves both rules (RUNBOOK.md, "Build the shell APK").
- The app shows when it is waiting on the laptop instead of showing an empty or frozen screen. The waits show as the app's π mark with a light sweeping through its pixels, never as words. Opening a chat shows it in the middle of the card, where the home screen shows the logo, until the messages arrive. Your first message in a new chat appears at once, while the laptop creates the chat. Search, the drawer's first load and a model you pick show the mark small. Waits the phone answers from its own copy show nothing.

### Fixed

- The shell's window was white behind the page: the manifest shipped bare `Theme.Material.Light.NoActionBar`, so the keyboard's slide-in flashed over a white strip, the system bars drew light scrims into every dark surface (the drawer included), the status-bar icons were dark on the dark page, and the notification shade dimmed a white window. The shell now ships PiChat's proven window: a dark, page-colored background, transparent bars with no contrast scrims, and a dark WebView base that shows before the page paints (PiChat's `colors.xml`, `styles.xml`, `values-v29/styles.xml` and `ShellActivity`, ported).
- A run started on the laptop no longer looks stuck: the page only marked itself streaming for runs it had sent, so a watched run drew settled activity rows ("Ran 3 commands") with no live label or dots while the agent was still thinking. The first assistant message of any run now marks the page live; the row shows "Thinking…" (or the running tool's kind of work) until the run settles.

### Changed

- The sideways gestures, on the phone (owner decisions 2026-12-19): the tab-swipe gesture is gone — chat, search and trash switch only by their buttons — and the drawer drag from closed starts only on the screen's left half or the composer, on every screen. An open drawer still drags closed from wherever it shows.

### Added

- The phone app now is PiChat's app, not a look-alike. The earlier shell views were rewritten by hand and only borrowed PiChat's styles, which is why the app looked broken on the phone. The shell now ships PiChat's own screens, drawer, sheets, gestures and chat byte for byte, talking to the bridge instead of pi-serve. It includes the drawer of recent chats, search by title, the usage ring, photo attachments and the model sheet. Back closes the topmost sheet first. A new check, `pnpm --filter android visual`, draws one real conversation in Pi RC and in PiChat and fails if a single pixel differs (RUNBOOK.md, "Check the look (visual)"). Not over the bridge yet: folder browsing, documents, trash, `!` commands, dictation and artifacts.
- The native shell's client stack. `apps/android` now serves its UI from a loopback HTTP server in the shell, so the ported PiChat modules run as real ES modules, and `@pirc/client` runs inside the WebView over a browser platform adapter: WebSocket and `fetch` from the page, randomness from `crypto.getRandomValues`, the pairing secret through the shell's Keystore-backed store. The bridge accepts the WebSocket secret in the upgrade URL (`?secret=…`) for WebViews, whose `WebSocket` cannot send headers, and answers `POST /pair` with CORS headers for the shell's origin (headers keep working for `ws-request` and the Expo app). Try it with `pnpm --filter android verify-on-device` (RUNBOOK.md, "Build the shell APK").
- Pairing and the session lists in the shell, in PiChat's look: the ported tokens, themes, fonts and logo; a pairing screen that takes the pasted `pirc://pair` link, scans the QR code with the camera, or opens the deep link from a scanned QR; a Keystore-backed secret; and the bridge's projects and sessions as day-grouped lists. `verify-pairing` proves the whole wire against a real bridge (RUNBOOK.md, "Build the shell APK").
- The chat in the shell: PiChat's conversation view on the bridge's live sessions — replies stream as markdown with highlighted code and copy buttons, tool calls show their state and output, and the composer sends while pi is idle or offers **Steer**, **Queue** and **Stop** while it runs. The model sheet offers the GLM plan's choices, **GLM-5.3 Flash · Max** first (owner, 2026-12-19), applied with pi's `set_model` and `set_thinking_level`. `verify-chat` proves it against a real bridge, opening this repository's own newest session.
- The chat. Opening a session now shows the conversation as chat: your messages on the right, the assistant's as markdown with highlighted code blocks, and each tool call as a card showing its name, progress (queued, running, done, failed), arguments, and output. Replies stream in under a cursor. While pi runs, the composer offers **Steer** (into the running turn), **Queue** (a follow-up for after), and **Stop** (abort). Try it through Expo Go over Tailscale (RUNBOOK.md, "Try the app on your phone").
- The phone app pairs and browses. You scan the QR code from `pair` (or paste its link), and the secret is kept in secure storage. The app then lists your projects and their sessions (running ones marked), starts new sessions, and opens stored ones. A banner shows when the laptop can't be reached or the pairing was revoked, with **Pair again**. Try it through Expo Go over Tailscale (RUNBOOK.md, "Try the app on your phone").
- `@pirc/client`, the phone app's connection core. It pairs from a scanned link, stays connected (reconnecting with backoff, and recognising when the phone is unpaired or the bridge is incompatible), and keeps each session's chat in sync, including after a dropped connection. It is tested against the real bridge and pi, including a real tool call.
- Pairing (`pnpm --filter @pirc/bridge pair`): shows a one-time QR code that a phone redeems with its own secret. Every connection must then present that secret, and `pair --list` and `pair --revoke` manage paired phones (a revoked phone is disconnected within seconds). The bridge can now listen on the laptop's Tailscale address (`"host": "tailscale"`), so a real phone can reach it (RUNBOOK.md#pair-a-phone-pair).
- Bridge sessions run a fixed toolset in auto mode: the model is offered exactly `read`, `bash`, `edit`, and `write`, and tool calls never wait for approval. Extensions, MCP servers, and project `.pi/` resources are not loaded, and any extension dialog is cancelled so a session never hangs.
- Bridge server (`pnpm --filter @pirc/bridge serve --config FILE`): serves pi sessions to phones over a WebSocket. It reads a list of allowed project folders, keeps sessions running when the phone disconnects, and shuts down cleanly on Ctrl+C. It listens on loopback only until pairing exists (RUNBOOK.md#run-the-bridge-serve).
- Sessions over the socket: list projects, list stored and running sessions (including ones started in a terminal), and create, resume, and close sessions. pi commands and live events for many sessions share one connection (protocol v1, `packages/protocol/README.md`).
- `ws-request` command: sends one request to a running bridge and prints every frame, so the bridge can be tried without the app.

- `rpc-spike` command (`pnpm --filter @pirc/bridge rpc-spike "…"`): prompts pi from the terminal and streams the reply; the Phase 1 proof that the bridge drives `pi --mode rpc` (RUNBOOK.md).
- Bridge pi RPC transport: byte-level JSONL framing, id-correlated requests with timeouts, ordered event delivery, prompt runs that wait for `agent_settled`, and typed failures for start, rejection, timeout, and exit.
- Structured JSON logging on stderr for the bridge and repository scripts (`PIRC_LOG_LEVEL`).
- Independent audits on demand: an `audit` skill (`/audit claude|glm` in Claude Code, `/skill:audit claude|glm` in pi) starts the shared judge skill in an isolated session and publishes results as `audit/N` branches and issues (RUNBOOK.md#audits).
- Claude Code and pi load identical instructions, skills, and MCP servers through symlinks, enforced by a test.
- Stricter tooling: type-aware `strictTypeChecked` lint, required docstrings, a ban on banner comments and `console.*`, repository-wide Prettier check, and `pnpm verify`.

### Changed

- Protocol version 2: WebSocket connections must authenticate (`Authorization: Bearer <secret>`), and unpaired clients are refused with HTTP 401. `ws-request` pairs itself on first use.
- The app's URL scheme is now `pirc`, so pairing links can open it.
- The phone ⇄ bridge protocol is now protocol v1 (requests, responses, events, `session_closed`). This replaces the earlier draft envelope.
- Bridge log lines carry exactly one `component` field.

- The mobile app targets Android and iOS only; the web target and web-only code were removed.
- `isEnvelope` now rejects unknown envelope types and non-string correlation ids.

- pnpm + Turborepo monorepo with `packages/protocol` (WebSocket envelope types + validation), `apps/bridge` (daemon placeholder), `apps/mobile` (Expo SDK 58, expo-router, TypeScript strict).
- Production toolchain from day 1: ESLint 9 flat config, Prettier, Vitest, husky + lint-staged pre-commit, commitlint (Conventional Commits), GitHub Actions CI with SHA-pinned actions and least-privilege permissions.
- Project docs: PLAN.md (goal, HLD, MVP, phases, decisions), RUNBOOK.md, AGENTS.md.
- Expo MCP server registered for AI agents (`.pi/mcp.json`), documented in RUNBOOK.md.
