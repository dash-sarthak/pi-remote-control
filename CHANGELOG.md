# CHANGELOG.md

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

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
