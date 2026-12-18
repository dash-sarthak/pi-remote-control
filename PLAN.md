# PLAN.md

## Goal

Run pi coding-agent sessions on the laptop and drive them from a phone: send prompts, watch responses stream in real time, and get notified when a run finishes. Tool calls never wait for approval: every session runs a fixed toolset in auto mode. The agent and the code stay on the laptop; the phone is a remote control.

Networking follows the pattern Claude Code's Remote Control and Happy use: **outbound-only connections, no inbound ports**. The laptop never exposes a listening port to the internet; transport is a Tailscale mesh (each side dials out), with a pairing token on top.

Development for PiChat and this project is consolidated in this monorepo (decision 2026-12-18): the Expo app here is the **only** phone client, and [PiChat](https://github.com/dash-sarthak/PiChat) becomes its feature reference — its WebView UI's UX (themes, gestures, markdown rendering, session drawer) is ported into `apps/mobile`, and its Termux deployment remains the engine for **standalone mode**: the same client can also connect to a `pi-serve` instance on loopback (`127.0.0.1:7777`, HTTP + SSE) instead of the bridge. Termux is not embedded in the app — it is a separate app whose environment no other app can reach — and no terminal embedding is planned; the documented future path for a Termux-free standalone mode is an embedded libnode (nodejs-mobile) runtime, not built.

## Non-goals (for now)

- Controlling live interactive TUI sessions (headless `pi --mode rpc` sessions only; terminal-created sessions can be resumed because session files are shared)
- Public-internet relay with end-to-end encryption (Happy-style) — revisit if we drop Tailscale
- iOS (no iOS Simulator exists on this Linux host; revisit via EAS + physical device)
- Web/desktop clients: the app is optimised for phones only, and its web target has been removed
- Per-call tool approvals: sessions always run in auto mode with a fixed toolset (Decisions: Tool policy)

## HLD

```text
┌──── Phone ───┐          ┌───────────────────────────── Laptop ─────────────────────────────┐
│              │          │                                                                  │
│  Expo app    │◆──────◆│  bridge daemon (Node)              pi --mode rpc  × N            │
│  - chat UI   │Tailscale │  - WebSocket server (auth token)    - one child per session      │
│  - sessions  │  (WS)    │  - session lifecycle / registry     - JSONL stdin/stdout         │
│  - notify    │          │  - fixed toolset, auto mode         - events: text_delta, tool…  │
└──────────────┘          │  - offline notification queue       - repos on local disk        │
                          └──────────────────────────────────────────────────────────────────┘
```

- One phone connection multiplexes many sessions (`sessionId` on every envelope).
- Bridge translates WS envelopes ⇄ pi RPC records (JSONL on the child's stdio, strict LF framing, never Node `readline`).
- Terminal-created sessions appear in the app by reading the shared session directory; resuming uses RPC `switch_session`.

## MVP

1. **Chat + streaming** — prompt a session, stream `text_delta` output, `message_end` as authoritative text, steer/follow-up/abort, model switch.
2. **Fixed toolset, auto mode** — every session offers the model exactly pi's default tools (`read`, `bash`, `edit`, `write`) and runs them without asking; nothing else can add tools, and the bridge cancels any dialog that would wait for a person.
3. **Notifications** — local notifications (app alive, socket open) when a run settles while backgrounded; missed events queued and replayed on reconnect.
4. **Session lifecycle** — create a headless session for an allowlisted project dir; list and resume existing sessions.
5. **Dictation on the machine** — phone streams mic audio over the socket; transcription (whisper) runs on the computer, which is far more powerful than the phone. Replaces PiChat's planned in-Termux whisper (its M4).

## Phases

1. **RPC transport spike** (proof-of-risk, gates everything): bridge spawns `pi --mode rpc`, byte-stream JSONL reader (split on LF, strip CR), id correlation, event subscription. Tested from a Node script client before any mobile code.
2. **Session lifecycle over WS**: project allowlist (bridge config), create/resume/list/close; envelope multiplexing.
3. **Fixed toolset + auto mode**: sessions start with `--tools read,bash,edit,write --no-extensions --no-mcp --no-approve`, and config cannot override these flags. Any blocking extension dialog is answered `cancelled` at once. Finding (2026-12-18): pi has no built-in tool approvals, and only extensions can ask (`ctx.ui.confirm`). PiChat likewise has no approvals: it fixes its toolset in code and uses guard extensions that refuse calls with a reason.
4. **Pairing + security**: one-time QR pairing (URL + token), token required per connection, bind to Tailscale interface (localhost for dev).
5. **Mobile chat UI**: streaming text, tool-call cards, steer/follow-up composer, abort, model picker, reconnect with `get_state`/`get_messages` resync. UI/UX ported from PiChat (themes, gestures, markdown, session drawer).
6. **Notifications UI**: local notifications, reconnect replay.
7. **End-to-end verification**: phone over Tailscale → real task → steer → kill/reopen app → resync.
8. **Dual-mode client**: the same app connects to `pi-serve` on loopback for standalone use (PiChat's Termux deployment as the engine); message shapes unified in `packages/protocol` so the backend is a base-URL choice.
9. **Dictation**: mic audio streaming phone → bridge → whisper on the machine (MVP item 5).
10. **Shared extensions**: port PiChat's custom tools and guards (its `edit` tool, bash edit guard, credential-file rule, `web_search`, `fetch`, …) as pi extensions that run both in bridge sessions and in the phone app's standalone mode, and add them to the fixed toolset.

## Decisions

| Decision             | Choice                                                                                                                                                                                                                                      | Rationale                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport            | Tailscale mesh + pairing token                                                                                                                                                                                                              | Same outbound-only property as Claude Code Remote Control with zero relay code; E2E-encrypted by the mesh                                                                                                      |
| Sessions             | Headless `pi --mode rpc` per project                                                                                                                                                                                                        | Fully supported RPC mode; terminal sessions still listable/resumable via shared session files                                                                                                                  |
| Mobile stack         | Expo (SDK 58) + expo-router + TypeScript                                                                                                                                                                                                    | Official template defaults; one TS codebase; Android-first (Linux host, no iOS Simulator)                                                                                                                      |
| Emulators            | Physical phone via Expo Go + Tailscale; optional Android Emulator via SDK cmdline-tools                                                                                                                                                     | User constraint: no Android Studio; Expo Go needs no SDK install                                                                                                                                               |
| UI styling           | Plain RN + `theme/tokens.ts` (Material 3 primary, Apple HIG secondary)                                                                                                                                                                      | Official design guidelines only; zero styling deps                                                                                                                                                             |
| Monorepo             | pnpm workspaces + Turborepo                                                                                                                                                                                                                 | Standard, minimal; shared TS protocol package                                                                                                                                                                  |
| Checks               | TS strict, ESLint 9 flat, Prettier, Vitest, husky/lint-staged, commitlint, GitHub Actions (SHA-pinned)                                                                                                                                      | Production-grade from day 1; CI mirrors local `turbo` pipeline                                                                                                                                                 |
| pi RPC client        | Own `PiRpcClient` in `apps/bridge/src/pi-rpc`, not pi's exported `RpcClient`                                                                                                                                                                | The bridge must own framing, id correlation, timeouts, exit handling, and logging to forward them to the phone; ~300 lines, fully tested against the real CLI                                                  |
| pi record types      | `apps/bridge/src/pi-rpc/records.ts`; phone envelopes stay in `packages/protocol`                                                                                                                                                            | Bridge ⇄ pi is a different boundary from phone ⇄ bridge; validated with type guards on every record                                                                                                            |
| Logging              | pino, JSON lines on stderr (`time`, `level`, `component`, `msg`), `PIRC_LOG_LEVEL`                                                                                                                                                          | Structured from day 1; stdout stays free for program output; machine-parseable for tests and audits                                                                                                            |
| Test strategy        | Output-oriented TDD against the **real** pi CLI pinned in devDependencies, isolated by a temp agent dir, plus a local scripted OpenAI-compatible model server                                                                               | Deterministic, offline, credential-free, and catches real protocol drift when pi is upgraded                                                                                                                   |
| Harness parity       | `AGENTS.md`, `.agents/skills`, `.pi/mcp.json` canonical; `CLAUDE.md`, `.claude/skills`, `.mcp.json` are symlinks; enforced by a test                                                                                                        | Claude Code and pi must behave the same; one source of truth, no drift                                                                                                                                         |
| Audit skill          | Judge skill (`.agents/skills/judge`), started on demand with the `audit` skill on a judge the owner picks (Claude via Claude Code or GLM via pi), isolated from project instructions and memory, results on `audit/N` branch + issue        | Independent, evidence-backed review; the owner decides when to audit and can switch model families to counter a judge favouring its own model's code                                                           |
| Client consolidation | Expo app in this monorepo is the only phone client; PiChat's WebView APK stops evolving as a client and becomes the feature/porting reference                                                                                               | Two clients double every UI feature; RN's on-device build pain — PiChat's reason to reject it — disappears once development runs on the desktop (2026-12-18)                                                   |
| Standalone mode      | Client connects to `pi-serve` on loopback (PiChat's Termux deployment); embedded libnode documented as the future Termux-free path, not built                                                                                               | Keeps "runs by itself" working with no new phone-side code; embedding Termux is impossible and an own-bootstrap terminal pins the app to `targetSdk ≤ 28` (Android 10+ blocks `exec` from app data above that) |
| Dictation            | Transcription runs on the computer; the phone only streams mic audio                                                                                                                                                                        | The machine is far more powerful than the phone; removes the whisper-in-Termux build entirely                                                                                                                  |
| WebSocket server     | `ws` (exact pin) in the bridge; tests use Node's built-in `WebSocket` client over real sockets                                                                                                                                              | De-facto Node WS server; Node 22 has no built-in server; real sockets keep tests honest                                                                                                                        |
| Phone protocol v1    | Flat JSON frames: phone requests (`list_projects`, `list_sessions`, `create_session`, `resume_session`, `close_session`, `pi_command`) each answered by one `response` with the same `id`; bridge pushes `hello`, `event`, `session_closed` | Mirrors pi RPC's command/response/event split; `pi_command` passes pi commands through unchanged so new pi commands need no protocol change                                                                    |
| Session summaries    | `{ id, cwd, title, modified, live }`; listing via pi's `SessionManager.list` (pi moved to runtime dependencies)                                                                                                                             | Same shape as PiChat `pi-serve` (Phase 8 stays a transport swap); pi's own reader parses session files exactly as pi does, terminal sessions included                                                          |
| Session identity     | One pi process per live session, keyed by pi's session id; `new_session`/`switch_session`/`fork`/`clone` refused through `pi_command`                                                                                                       | Keeps id → process mapping true; lifecycle goes through bridge requests                                                                                                                                        |
| Session lifetime     | Live sessions outlive phone connections; events and `session_closed` go to every connected phone; no replay yet                                                                                                                             | A dropped connection must not kill work; replay of missed events is Phase 6                                                                                                                                    |
| Pre-pairing binding  | Bridge host restricted to loopback until Phase 4                                                                                                                                                                                            | The socket is unauthenticated until pairing tokens exist                                                                                                                                                       |
| Tool policy          | No approvals, ever: auto mode. Fixed toolset `read`, `bash`, `edit`, `write`. No extensions, no MCP, no project-trusted `.pi/` resources (`--no-approve`). Blocking extension dialogs are auto-cancelled                                    | Owner decision (2026-12-18), matching PiChat. A fixed set keeps phone sessions predictable. New tools arrive only as shared extensions (Phase 10)                                                              |
| Pairing network      | Tailscale first for onboarding (partner setup: Tailscale on both devices, scan QR, done)                                                                                                                                                    | Matches the outbound-only transport decision; LAN-only binding remains a dev fallback                                                                                                                          |

## Status

- [x] Foundations: toolchain, git hygiene, CI, Expo scaffold, docs (this commit set)
- [x] Phase 1: RPC transport spike (`apps/bridge`, see [apps/bridge/README.md](apps/bridge/README.md); `rpc-spike` in RUNBOOK.md)
- [x] Phase 2: session lifecycle (`serve` + `ws-request` in RUNBOOK.md; protocol in [packages/protocol/README.md](packages/protocol/README.md))
- [x] Phase 3: fixed toolset + auto mode
- [ ] Phase 4: pairing + security
- [ ] Phase 5: mobile chat UI
- [ ] Phase 6: notifications UI
- [ ] Phase 7: end-to-end verification
- [ ] Phase 8: dual-mode client (bridge or loopback `pi-serve`)
- [ ] Phase 9: dictation (whisper on the machine)
- [ ] Phase 10: shared extensions (PiChat tools on bridge and phone)
