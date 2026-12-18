# pi-remote-control

Control [pi](https://github.com/earendil-works/pi) coding-agent sessions running on your laptop from your phone.

```text
Phone (Expo app) ⇄ WebSocket over Tailscale ⇄ bridge daemon ⇄ pi --mode rpc (per session)
```

Status: Phase 4 done. The bridge serves pi sessions over a WebSocket (`serve`) and can be tried from the terminal with `ws-request` (see [RUNBOOK.md](RUNBOOK.md)). It lists projects and sessions, and creates, resumes, closes, and prompts them. Every session runs a fixed toolset (`read`, `bash`, `edit`, `write`) in auto mode, with no approvals. Phones pair with a one-time QR code (`pair`) and reach the laptop over Tailscale. On the phone, the app pairs and lists projects and sessions. The chat screen comes next (see [PLAN.md](PLAN.md)).

## Prerequisites

- Node 22+ and pnpm 10 (`npm install -g pnpm`)
- [pi CLI](https://github.com/earendil-works/pi) on your PATH
- [Tailscale](https://tailscale.com) on laptop and phone
- Expo Go on your Android phone (for development)

## Quick start

```sh
pnpm install
pnpm verify                                # typecheck, lint, test, format check
pnpm dev:android                           # start the app (Expo Go)
```

## Layout

| Path                | What                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `apps/mobile`       | Expo app (SDK, expo-router, TypeScript)                                                                                        |
| `apps/bridge`       | Bridge daemon (Node): pi RPC transport, sessions, WebSocket server, see [apps/bridge/README.md](apps/bridge/README.md)         |
| `packages/protocol` | Phone ⇄ bridge WebSocket protocol, see [packages/protocol/README.md](packages/protocol/README.md)                              |
| `packages/client`   | Phone client core: connection, pairing, transcript, session mirror. See [packages/client/README.md](packages/client/README.md) |
| `packages/tooling`  | Repository checks: custom lint rules, harness-parity test                                                                      |
| `.agents/skills`    | Skills shared by Claude Code and pi (judge)                                                                                    |

## Docs

- [PLAN.md](PLAN.md) — goal, architecture, phases, decisions
- [RUNBOOK.md](RUNBOOK.md) — operational procedures and troubleshooting
- [AGENTS.md](AGENTS.md) — conventions for AI coding agents (also read as `CLAUDE.md`)
- [CHANGELOG.md](CHANGELOG.md) — notable changes per version
