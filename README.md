# pi-remote-control

Drive [pi](https://github.com/earendil-works/pi) coding-agent sessions from your phone — and, as of the local-first decision (2026-12-20), run them on the phone too: pi engines live on the laptop (the bridge's headless sessions and terminal sessions) and in Termux (PiChat), and their sessions sync through the relay so any session can be continued anywhere. A new session starts on the engine of the device it was started from; driving a session on the other engine over the relay is an explicit, labeled choice whose slowness is known up front.

```text
┌───────────── Phone ─────────────┐      ┌───── Relay VPS ─────┐      ┌──────────────────────────── Laptop ─────────────────────────────┐
│ PiChat shell (WebView)          │      │ sync hub (Rust)     │      │ bridge daemon (Node)                pi --mode rpc × N             │
│  - chat UI, sessions, badge     │─────▶│  - E2E-encrypted    │◀─────│  - WebSocket server (auth token)    - one child per session       │
│  - pi engine (Termux)           │ WSS  │    blobs, manifests │tunnel│  - session lifecycle / registry     - JSONL stdin/stdout         │
│  - dictation (Parakeet)         │ sync │  - no keys, no text │ sync │  - fixed toolset, auto mode         - events: text_delta, tool…   │
└─────────────────────────────────┘      └─────────────────────┘      │  - offline notification queue       - repos on local disk        │
                                       └─────────────────────┘      └──────────────────────────────────────────────────────────────────┘
```

Status: phases 1–4 done (RPC transport, session lifecycle, fixed toolset + auto mode, QR pairing); phase 5 nearly done — the phone app is a native WebView shell (`apps/android`) shipping PiChat's screens byte for byte on `@pirc/client`, with the old Expo app (`apps/mobile`) superseded and pending deletion; phase 11 nearly done — the phone reaches the laptop from any network through the relay (`wss://`, Let's Encrypt IP certificate), verified on mobile data. Next: phase 12, the session sync hub (end-to-end-encrypted session sync through the relay, engine badges, port-or-continue, per-device dictation). Live findings and in-flight work: [STATE.md](STATE.md). Decisions and phases: [PLAN.md](PLAN.md).

## Prerequisites

- Node 22+ and pnpm 10 (`npm install -g pnpm`)
- [pi CLI](https://github.com/earendil-works/pi) on your PATH
- An Android phone over adb (USB or wireless debugging) — no Android Studio, no emulator needed
- Tailscale is optional: the everyday route is the relay (`wss://`), so one pairing works on every network

## Quick start

```sh
pnpm install
pnpm verify                                              # typecheck, lint, test, format check

pnpm --filter @pirc/bridge serve --config CONFIG.json    # the bridge (RUNBOOK.md for the configs)
pnpm --filter @pirc/bridge pair                          # pair a phone (one-time QR code)

pnpm --filter android fetch-tools                        # pinned Android build tools (once)
pnpm --filter android apk                                # build the signed shell APK
adb install -r apps/android/build/apk/shell.apk          # install; RUNBOOK.md covers verify-on-device
```

Operational procedures and troubleshooting live in [RUNBOOK.md](RUNBOOK.md).

## Layout

| Path                | What                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `apps/android`      | The phone app: native WebView shell shipping PiChat's UI byte for byte over `@pirc/client` (Java glue, no Gradle)              |
| `apps/mobile`       | The superseded Expo app — kept runnable until the shell is confirmed at parity, then deleted (PLAN.md phase 5)                 |
| `apps/bridge`       | Bridge daemon (Node): pi RPC transport, sessions, WebSocket server, see [apps/bridge/README.md](apps/bridge/README.md)         |
| `packages/protocol` | Phone ⇄ bridge WebSocket protocol, see [packages/protocol/README.md](packages/protocol/README.md)                              |
| `packages/client`   | Phone client core: connection, pairing, transcript, session mirror. See [packages/client/README.md](packages/client/README.md) |
| `packages/tooling`  | Repository checks: custom lint rules, harness-parity test                                                                      |
| `.agents/skills`    | Skills shared by Claude Code and pi (judge)                                                                                    |

## Docs

- [PLAN.md](PLAN.md) — goal, architecture, phases, decisions
- [RUNBOOK.md](RUNBOOK.md) — operational procedures and troubleshooting
- [STATE.md](STATE.md) — findings, measurements, in-flight work (newest first)
- [AGENTS.md](AGENTS.md) — conventions for AI coding agents (also read as `CLAUDE.md`)
- [CHANGELOG.md](CHANGELOG.md) — notable changes per version
