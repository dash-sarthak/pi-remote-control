# RUNBOOK.md

Operational procedures for developing and running pi-remote-control. Each procedure lists prerequisites, steps, verification, and failure branches. Procedures marked **(planned)** describe phases not yet implemented — see [PLAN.md](PLAN.md).

## Dev loop: app on a physical phone (primary)

No Android Studio, no SDK install — Expo Go renders the app.

**Prerequisites:** Node 22+, pnpm, laptop and phone on the same Wi-Fi (or paired via Tailscale, below), Expo Go installed on the phone.

1. `pnpm --filter mobile android` (starts the Metro dev server and prints a QR code).
2. Scan the QR with the Expo Go app.

**Verify:** the template app renders on the phone; Metro shows the bundle request.

**Failure branches:**

- _Phone can't reach Metro:_ same network? Corporate Wi-Fi client isolation? Fall back to `pnpm --filter mobile start --tunnel` (relays via Expo) or use Tailscale (below).
- _Expo Go shows an SDK-mismatch banner:_ the installed Expo Go build predates the SDK in `apps/mobile/package.json` — update Expo Go from the store.

## Dev loop: Tailscale (any network)

**Prerequisites:** Tailscale on laptop and phone, both logged into the same tailnet.

1. `tailscale status` on the laptop — note its MagicDNS name (e.g. `laptop.tailnet-name.ts.net`).
2. On the phone, open `exp://<laptop-tailnet-name>:8081` in Expo Go (Metro must run with LAN access: `pnpm --filter mobile start`).

**Verify:** app loads over the tailnet with Wi-Fi disabled on the phone (cellular on).

**Failure branches:**

- _Unreachable:_ `tailscale ping <phone>` from the laptop; check both devices are up in the admin console.
- _Firewall:_ Tailscale is outbound-only; if a host firewall blocks the tailscale0 interface, allow it rather than opening ports.

## Android Emulator without Android Studio (optional)

> **Host status (verified 2026-10-16):** this machine currently **cannot** run the emulator —
> `vmx` is absent from cpuinfo, the kvm module is not loaded, and `/dev/kvm` does not exist.
> Enable VT-x in BIOS/UEFI (then verify with `lscpu | grep Virtualization`) before using this
> section. Until then, the phone-based loop above is the only way to run the app.

**Prerequisites:** KVM working (`lscpu | grep -i Virtualization` shows a line; user can access `/dev/kvm`), JDK 17+.

1. Download only the command-line tools: Android SDK "Command line tools" zip from developer.android.com; unzip to `~/android-sdk/cmdline-tools/latest`.
2. `sdkmanager "platform-tools" "emulator" "platforms;android-35" "system-images;android-35;google_apis;x86_64"` (accept licenses with `--licenses`).
3. `avdmanager create avd -n pirc --package "system-images;android-35;google_apis;x86_64" --device pixel_6`.
4. `emulator -avd pirc` and `pnpm --filter mobile android`.

**Verify:** emulator boots; Expo Go (install the APK inside the emulator) or the Expo dev client loads the app.

**Failure branches:**

- _Emulator won't start: KVM._ `/dev/kvm` must be owned by your user (`sudo chown $USER /dev/kvm` or add to the `kvm` group).
- _Emulator can't reach the laptop:_ use `10.0.2.2` (the emulator's alias for host loopback), never `localhost` — this will matter for the bridge URL (planned).

## Prompt pi from the command line (rpc-spike)

Phase 1 proof that the bridge drives `pi --mode rpc`: one prompt in, the streamed reply out. Design and guarantees: [apps/bridge/README.md](apps/bridge/README.md).

**Prerequisites:** `pnpm install` done; `pi --version` works; pi has a default model with credentials (a plain `pi` session can answer a prompt).

1. From the repository root:

   ```sh
   pnpm --silent --filter @pirc/bridge rpc-spike --cwd "$PWD" "Reply with exactly: hello from pi"
   ```

   Options: `--cwd DIR` (the project pi works in; default `apps/bridge`), `--provider NAME`, `--model ID` (default: pi's configured default). Set `PIRC_PI_COMMAND` to use a pi executable other than `pi` on PATH, and `PIRC_LOG_LEVEL=debug` to log every command and response.

**Verify:**

- The reply prints to stdout as it streams, followed by a newline (here: `hello from pi`).
- Exit code is 0 (`echo $?`).
- stderr holds only JSON lines, including `"msg":"pi process started"`, `"msg":"prompt settled"` with `"aborted":false`, and `"msg":"pi process exited"` with `"code":0`.

**Failure branches:**

- _Exit 2, `usage: rpc-spike …` logged:_ no prompt was given, or an option is unknown.
- _Exit 1, `"msg":"rpc-spike failed"` with `failed to start pi (pi)`:_ pi is not on PATH (or `PIRC_PI_COMMAND` is wrong). Install pi or fix the path.
- _Exit 1, error contains `No API key found`:_ pi has no credentials for its default model. Run `pi` and `/login`, or pass `--provider`/`--model` for a configured one.
- _Exit 1, `"msg":"prompt settled"` with an `errorMessage`:_ the model provider failed (outage, quota). The message is the provider's; retry later.

## Run the bridge (serve)

The bridge serves pi sessions to phones over a WebSocket. Every session offers the model exactly `read`, `bash`, `edit`, and `write`, and runs them without asking (auto mode). Your pi extensions, MCP servers, and the project's `.pi/` settings are not loaded. Until pairing exists (Phase 4) it listens on loopback only and has no authentication. Design and guarantees are in [apps/bridge/README.md](apps/bridge/README.md), and the message format is in [packages/protocol/README.md](packages/protocol/README.md).

**Prerequisites:**

- `pnpm install` has been run.
- `pi --version` works.
- To prompt a session, pi needs a default model with credentials (as for `rpc-spike`). Listing, creating, and resuming sessions work without credentials.

1. Write a config file, for example `~/.config/pirc/bridge.json`. `projects` lists the folders sessions may run in (absolute paths):

   ```json
   { "projects": ["/home/you/code/my-app"] }
   ```

   Optional fields:
   - `"port"`: defaults to `7778`.
   - `"host"`: `127.0.0.1` (the default), `::1`, or `localhost`.
   - `"pi": { "command": "/path/to/pi", "args": ["--provider", "anthropic"] }`: `command` defaults to `PIRC_PI_COMMAND`, then `pi`. `args` must not contain `--mode`, session flags, or toolset flags (`--tools`, `--extension`, `--no-extensions`, `--no-mcp`, `--approve`, …), because the bridge sets them.

2. Start it from the repository root and leave it running:

   ```sh
   pnpm --silent --filter @pirc/bridge serve --config ~/.config/pirc/bridge.json
   ```

   Instead of `--config` you can set `PIRC_BRIDGE_CONFIG=<path>`. Set `PIRC_LOG_LEVEL=debug` to log every request.

3. Stop it with Ctrl+C (or SIGTERM).

**Verify:**

- stderr shows `"msg":"bridge listening"` with `"host":"127.0.0.1"` and the `port`, then `"msg":"bridge ready"` listing your projects.
- Drive it with `ws-request` (next procedure).
- On Ctrl+C the log shows these, in order: `"msg":"bridge shutting down"`, `"msg":"bridge stopped listening"`, then `"msg":"session stopped"` and `"msg":"pi process exited"` for every live session. No `pi` process is left (`pgrep -af 'pi --mode rpc'` is empty).

**Failure branches:**

- _Exit 2, `"msg":"invalid bridge config"`:_ `err.message` names the file and the field. Fix that field. The most common causes are a relative or missing project path, a non-loopback `host`, and a session flag in `pi.args`.
- _Exit 2, `usage: serve …` logged:_ no config was given, or an option is unknown.
- _Exit 1, `"msg":"bridge failed to start"` with `EADDRINUSE`:_ the port is taken, often by another bridge. Stop that one, or set another `port` in the config.

## Send the bridge a request (ws-request)

`ws-request` is a stand-in for the phone until the app speaks the protocol. It sends one request and prints every frame from the bridge as one JSON line on stdout. Request types are listed in [packages/protocol/README.md](packages/protocol/README.md).

**Prerequisites:** the bridge is running (previous procedure).

1. Run, from the repository root:

   ```sh
   R='pnpm --silent --filter @pirc/bridge ws-request'
   $R '{"type":"list_projects"}'
   $R '{"type":"create_session","cwd":"/home/you/code/my-app"}'
   ```

2. Copy the `id` from the `create_session` result. Prompt the session and watch it stream:

   ```sh
   $R --until-settled '{"type":"pi_command","sessionId":"<id>","command":{"type":"prompt","message":"Reply with exactly: hello from pi"}}'
   ```

3. Close the session, list it, and resume it:

   ```sh
   $R '{"type":"close_session","sessionId":"<id>"}'
   $R '{"type":"list_sessions","cwd":"/home/you/code/my-app"}'
   $R '{"type":"resume_session","sessionId":"<id>"}'
   ```

   Options: `--url ws://HOST:PORT` (default `ws://127.0.0.1:7778`). `--until-settled` works with `pi_command` only and keeps printing until `agent_settled`. The request `id` defaults to `ws-request`.

**Verify:**

- The first line is always `{"type":"hello","protocolVersion":1}`.
- Each request prints one `"type":"response"` line, and the exit code is 0 (`echo $?`).
- With `--until-settled`, `"type":"event"` lines follow: `message_update` with the reply's text deltas, ending with `{"type":"event",…,"event":{"type":"agent_settled","aborted":false}}`.
- After `close_session`, the session is listed with `"live":false` and with the prompt as its `title`. `resume_session` makes it `"live":true` again, and a `pi_command` of `{"type":"get_messages"}` returns the earlier prompt.
- A session started in a terminal (`cd` to the project, run `pi`, and send one message) also appears in `list_sessions`, and it can be resumed.

**Failure branches:**

- _Exit 1, `ws-request failed: cannot reach the bridge`:_ the bridge is not running, or `--url` names the wrong port.
- _Exit 1, response `"code":"project_not_allowed"`:_ `cwd` must be one of the `cwd` values from `list_projects`, spelled exactly the same.
- _Exit 1, `"code":"session_not_live"`:_ the session was closed or its pi exited. `resume_session` it.
- _Exit 1, `"code":"pi_unavailable"`:_ pi failed to start or exited. The bridge log has the pi stderr lines (`"msg":"pi stderr"`) and the exit.
- _Exit 1, `"code":"pi_rejected"`:_ pi refused the command, and the message is pi's. For a prompt during a run, add `"streamingBehavior":"steer"` or `"followUp"` to the command.
- _Exit 2, `usage: ws-request …`:_ the request is not valid JSON or not a valid request (the log `reason` says which), or `--until-settled` was used without `pi_command`.

## Pairing and phone access (planned)

Pairing (QR token), binding to the Tailscale interface, and phone setup get documented here when Phase 4 lands. Do not invent CLI flags before they exist.

## Agent tooling: Expo MCP server

`.pi/mcp.json` registers the official Expo MCP server (`https://mcp.expo.dev/mcp`) for AI agents working in this repo — live Expo docs (`read_documentation`, `learn`), version-correct installs (`add_library`), and later EAS build tools.

1. Trust the project when pi prompts on first start in it (required before `.pi/mcp.json` is read).
2. `/mcp` in a pi session shows the server state; first use needs `/mcp login expo` (OAuth in browser).
3. Claude Code reads the same file through the `.mcp.json` symlink; approve the `expo` server when Claude Code asks, then authenticate with `/mcp`.

**Verify:** `/mcp` lists `expo` as connected with tools.

**Failure branches:**

- _"ignored because the project is not trusted":_ accept the trust prompt when starting pi in this directory.
- _Auth errors:_ re-run `/mcp login expo`.

## Audits

An independent judge audits the repository whenever you start one: code, HLD, LLD, comments, documentation, tooling, CI, hygiene, security, and the product's output, the last by running the documented procedures in this file. Nothing schedules audits. Each audit runs in a fresh session with no project instructions, memory, or saved sessions, on the judge you choose: Claude (Claude Code, model `opus`) or GLM (pi, model `zai-coding-cn/glm-5.3`). Results:

- branch `audit/N` on GitHub, containing `audit/N/report.md` and `audit/N/findings.json`
- GitHub issue titled `audit/N` with label `audit`, whose body is the report
- local copy in `./audit/N/` (git-ignored on `main`), plus `session.log`, the judge's full output

Numbers start at 0 and increase by one per audit, whichever judge ran it.

### Run an audit

**Prerequisites:** `gh auth status` shows you logged in; the judge's harness (`claude` or `pi`) on PATH and logged in; push access to `origin`; the code to audit is on `origin/main` (the judge audits `origin/main`, not your working tree).

1. In Claude Code or pi, started in this repository, invoke the `audit` skill and name the judge:

   | Judge  | In Claude Code  | In pi                 |
   | ------ | --------------- | --------------------- |
   | Claude | `/audit claude` | `/skill:audit claude` |
   | GLM    | `/audit glm`    | `/skill:audit glm`    |

   With no judge named, the judge runs on the harness you invoked it from. Add a model id to override the default, for example `/audit glm zai-coding-cn/glm-5.3-flash`.

2. The agent shows the planned audit number, harness, model, and worktree, runs the audit (this can take hours), and reports the issue link.

Without an agent, the same launcher runs directly: `pnpm -s audit:start --harness claude-code` or `pnpm -s audit:start --harness pi`, optionally with `--model ID`; add `--dry-run` to print the plan as JSON and change nothing.

**Verify:** the last stderr line is JSON with `"msg":"audit published"` and an `issueUrl`; `./audit/N/report.md` exists; `gh issue list --label audit` lists `audit/N`.

**Failure branches:**

- _`"msg":"invalid arguments"`:_ `--harness` is missing or not `claude-code` or `pi`; the `reason` field says which.
- _`"msg":"judge session failed; worktree kept for inspection"`:_ the harness exited non-zero. Read `./audit/N/session.log`. Remove the worktree and the unpublished branch before retrying: `git worktree remove --force <worktree>` and `git branch -D audit/N`.
- _`"msg":"judge output is invalid"`:_ the judge wrote a `findings.json` that breaks the report format; the log lists each problem. Clean up as above and rerun.
- _`"msg":"audit failed"` mentioning `git push` or `gh`:_ check `gh auth status` and push access, then clean up as above.

## Harness parity (Claude Code and pi)

Both harnesses read the same instructions, skills, and MCP servers through symlinks (`CLAUDE.md -> AGENTS.md`, `.claude/skills -> ../.agents/skills`, `.mcp.json -> .pi/mcp.json`).

**Verify:** `pnpm --filter @pirc/tooling test` passes; its harness-parity test names any file that breaks parity and what it must be instead.

## Troubleshooting quick table

| Symptom                                                              | Likely cause                                    | Fix                                                                                                 |
| -------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pnpm: command not found`                                            | Not installed / PATH                            | `npm install -g pnpm` (installs to `~/.local/bin`)                                                  |
| `pi: command not found` in bridge logs                               | pi CLI missing on PATH                          | Install pi; verify `pi --version`                                                                   |
| `pi_unavailable` on `create_session`                                 | pi missing, or `pi.command` wrong               | `pi --version`; fix `pi.command` in the bridge config or `PIRC_PI_COMMAND`                          |
| Project skills, MCP servers or extensions missing in a phone session | By design: fixed toolset (PLAN.md, Tool policy) | Sessions offer only `read`, `bash`, `edit`, `write`; new tools come as shared extensions (Phase 10) |
| `cancelled an extension dialog` in bridge logs                       | An extension asked the user something           | Expected in auto mode; nothing waits. The `title` field names the dialog                            |
| Terminal sessions missing from a list                                | pi `settings.json` sets `sessionDir`            | Not supported yet; set `PI_CODING_AGENT_SESSION_DIR` for both pi and the bridge instead             |
| Wrong node version                                                   | nvm not loaded                                  | `nvm use` (repo pins Node 22 via `.nvmrc`)                                                          |
| Commit blocked by commitlint                                         | Message not Conventional Commits                | Prefix with `feat:`/`fix:`/`chore:` …                                                               |
| CI red, local green                                                  | Frozen lockfile drift or env diff               | `pnpm install --frozen-lockfile` locally; compare Node version (CI uses `.nvmrc`)                   |
