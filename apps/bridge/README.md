# @pirc/bridge

The laptop-side daemon. It runs `pi --mode rpc` child processes, one per live session, and serves them to the phone over a WebSocket (see [PLAN.md](../../PLAN.md)).

- **Phase 1, the pi RPC transport:** starts pi, sends it commands, and consumes its event stream reliably. The command-line proof is `rpc-spike` ([RUNBOOK.md](../../RUNBOOK.md#prompt-pi-from-the-command-line-rpc-spike)).
- **Phase 2, session lifecycle over the WebSocket:**
  - a list of allowed project folders (the allowlist);
  - create, resume, list and close sessions;
  - pi commands and events for many sessions over one socket.

  The server is `serve` and the hands-on check is `ws-request` ([RUNBOOK.md](../../RUNBOOK.md#run-the-bridge-serve)). Message shapes are defined in [`@pirc/protocol`](../../packages/protocol/README.md).

- **Phase 3, fixed toolset and auto mode:** every session offers the model exactly `read`, `bash`, `edit`, and `write`, and runs them without asking. Nothing else can add tools, and any blocking extension dialog is cancelled at once (PLAN.md, "Tool policy").
- **Phase 4, pairing and security:**
  - only paired clients connect: a one-time QR code, a phone-generated secret, and only hashes stored;
  - the bridge binds to loopback or Tailscale only;
  - `pair` issues, lists, and revokes pairings ([RUNBOOK.md](../../RUNBOOK.md#pair-a-phone-pair)).
- **Phase 11, reach from anywhere (in progress):** with `tls` in the config the bridge serves only `wss://` and `https://`, reloads its certificate when the files change, and warns before it expires; `publicUrl` is the relay address phones pair with (PLAN.md, Decisions: Transport, Certificates).

## Modules

| Module                             | Responsibility                                                                                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/logging/logger.ts`            | `createLogger`: structured JSON-lines logger (pino) on stderr; `forComponent` for a subsystem                                                        |
| `src/pi-rpc/jsonl.ts`              | `JsonlDecoder` / `encodeJsonl`: byte-level JSONL framing                                                                                             |
| `src/pi-rpc/records.ts`            | Record shapes and type guards for pi's stdout (`classifyRecord`)                                                                                     |
| `src/pi-rpc/errors.ts`             | Typed failures: start, command rejected, timeout, process exited                                                                                     |
| `src/pi-rpc/client.ts`             | `PiRpcClient`: one pi child; id-correlated requests; `send` for unanswered records; ordered event delivery; shutdown                                 |
| `src/pi-rpc/prompt-run.ts`         | `runPrompt`: send a prompt, stream text deltas, wait for `agent_settled`, return the final text                                                      |
| `src/cli/rpc-spike.ts`             | `rpc-spike` command: one prompt from the terminal                                                                                                    |
| `src/config/bridge-config.ts`      | `loadBridgeConfig`: reads and validates the JSON config (projects, host, port, pi command, `tls`, `publicUrl`)                                       |
| `src/sessions/session-store.ts`    | `listStoredSessions` / `sessionDirFor`: sessions pi stored for a project, via pi's `SessionManager`                                                  |
| `src/sessions/session-registry.ts` | `SessionRegistry`: allowlist, live sessions (one `PiRpcClient` each), create/resume/close/command                                                    |
| `src/sessions/errors.ts`           | `BridgeRequestError`: a refusal with a protocol error code                                                                                           |
| `src/server/bridge-server.ts`      | `BridgeServer`: HTTP + WebSocket on one port; authenticates upgrades, validates frames, dispatches requests, broadcasts events, drops revoked phones |
| `src/server/pairing-http.ts`       | `handleBridgeHttp`: `POST /pair` and `GET /auth`                                                                                                     |
| `src/server/tls-certificate.ts`    | `loadTls`, `TlsCertificateWatcher`: reads the certificate and key, installs changed files without a restart, logs the expiry                         |
| `src/history/history-since.ts`     | `historySince`: the `get_history` answer for pi's messages and the phone's `since` mark: the fingerprint chain, and only the messages after the mark |
| `src/history/history-images.ts`    | `createHistoryImageShrinker`: a transcript copy whose user photos and tool images fit `HISTORY_IMAGE_MAX_EDGE`, as JPEG, for `get_history`           |
| `src/pairing/pairing-store.ts`     | `PairingStore`: one-time codes and paired clients, hashed, in owner-only files                                                                       |
| `src/cli/pair.ts`                  | `pair` command: issue a QR pairing link, `--list`, `--revoke`                                                                                        |
| `src/cli/serve.ts`                 | `serve` command: runs the bridge until SIGINT/SIGTERM                                                                                                |
| `src/cli/ws-request.ts`            | `ws-request` command: sends one protocol request and prints the frames (a phone stand-in)                                                            |
| `src/net/node-websocket.ts`        | `openNodeWebSocket`: Node's WebSocket with upgrade headers, typed for programs that also load DOM typings                                            |

## Data flow

```text
caller ── request({type}) ──► PiRpcClient ── encodeJsonl({...command, id: "req-N"}) ──► pi stdin
                                                                                          │
caller ◄─ Promise<RpcResponse> ◄─ pending[id] ◄─┐                                         ▼
                                                 ├─ classifyRecord ◄─ JsonlDecoder ◄─ pi stdout (bytes)
listeners ◄──────────── RpcEvent (in order) ◄────┘
logger ◄──────────── malformed / invalid / unmatched records, every stderr line
```

Phase 2 wraps one `PiRpcClient` per live session:

```text
phone ── WS text frame ──► BridgeServer ── parseClientRequest ──► SessionRegistry ──► PiRpcClient (session A) ──► pi
                                                                        │          ──► PiRpcClient (session B) ──► pi
phone ◄── response {id} ◄──────┘                                        │
every phone ◄── event {sessionId} / session_closed ◄── onEvent / onClosed ◄──────────────┘
stored sessions ◄── listStoredSessions ◄── pi's SessionManager ◄── session files on disk
```

## Behaviour contract

These are the guarantees the tests in `test/` assert against the real pinned pi CLI (`@earendil-works/pi-coding-agent`, exact version in `package.json`).

**Framing** (`JsonlDecoder`)

- A record ends at an LF byte only; one CR before the LF is dropped. U+2028/U+2029 inside strings never split a record.
- Records and multi-byte UTF-8 characters split across chunks are reassembled.
- Blank lines are skipped. A non-JSON line yields `{ kind: 'malformed' }` and decoding continues with the next line. Bytes left without a final LF at end of stream yield a malformed "truncated" entry.
- `encodeJsonl` writes exactly one line per record and escapes U+2028/U+2029.

**Requests** (`PiRpcClient.request`)

- Each command gets a unique id `req-1`, `req-2`, …; responses are matched by id, so pi may answer in any order (it does).
- Resolves with the response when `success: true`. Rejects with `PiRpcCommandError` (message includes pi's `error`) when `success: false`, with `PiRpcTimeoutError` after `requestTimeoutMs` (default 30 s), and with `PiRpcExitedError` if pi exits first or has already exited.
- Honours stdin backpressure (waits for `drain`).

**Events** (`PiRpcClient.onEvent`)

- Every stdout record whose `type` is not `response` is delivered to every listener, in stream order. Register before prompting.
- A listener that throws is logged and the error is re-thrown.

**Diagnostics**

- Malformed lines, non-object records, responses with an unknown or missing id: logged at `error` and otherwise ignored; the client keeps serving.
- Each stderr line from pi: logged at `info` with field `stderr`. Never parsed.

**Lifecycle**

- `PiRpcClient.start` resolves once the process has spawned, or rejects with `PiRpcStartError` naming the command (for example when the executable does not exist).
- `close()` closes pi's stdin (pi's documented shutdown request), waits for exit, and sends SIGTERM after `closeGraceMs` (default 5 s). Returns the exit; safe to call twice.
- `exited` resolves with `{ code, signal }` when the process ends; the exit is logged (`info` for code 0, `warn` otherwise).

**Prompt runs** (`runPrompt`)

- Sends `prompt`, forwards each `text_delta` to `onTextDelta`, and resolves after `agent_settled` with `{ disposition, text, aborted, errorMessage }`. `text` is the last assistant `message_end` text, which pi treats as authoritative over the deltas.
- Returns immediately with empty text when pi answers `disposition: "handled"` (no run started).
- Rejects if pi rejects the prompt or exits before settling.

**Config** (`loadBridgeConfig`)

- The file is JSON: `{ "projects": [absolute dirs], "host"?: string, "port"?: number, "pi"?: { "command"?: string, "args"?: string[] } }`.
- Defaults:
  - `host`: `127.0.0.1`.
  - `port`: `7778`. `0` picks a free port, and the bound port is logged in `bridge listening`.
  - `pi.command`: `PIRC_PI_COMMAND`, then `pi`.
  - `pi.args`: `[]`. These are appended after `--mode rpc`.
- Each project must be an existing directory. Projects are resolved through symlinks, and duplicates are dropped.
- `host` must be loopback (`127.0.0.1`, `::1`, `localhost`), a Tailscale address (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`, see `isTailscaleAddress`), or `"tailscale"`. `"tailscale"` resolves at load time to the first non-internal Tailscale IPv4 address in `os.networkInterfaces()`, and fails with "run `tailscale up`" when there is none. LAN addresses and `0.0.0.0` are refused, because plain `ws://` there would expose the secret.
- `tls` (optional): `{ "cert": abs path, "key": abs path }`, both readable when the config loads. With it the bridge speaks only TLS (`wss://`, `https://`) on `host:port`.
- `publicUrl` (optional): a `wss://` URL, the address phones pair with when it is not `host:port` (the relay's public address, which forwards bytes to this loopback listener). It needs `tls`: the route that crosses the internet must be TLS from the phone to the bridge, never plain `ws://` behind a relay.
- `stateDir`: an absolute path. It defaults to `defaultStateDir`: `PIRC_STATE_DIR`, else `$XDG_STATE_HOME/pirc`, else `~/.local/state/pirc`.
- `pi.args` may not contain flags the bridge sets itself:
  - `--mode`;
  - session flags: `--session`, `--session-id`, `--no-session`, `--continue`/`-c`, `--resume`/`-r`, `--fork`;
  - toolset flags: `--tools`/`-t`, `--no-tools`/`-nt`, `--exclude-tools`/`-xt`, `--extension`/`-e`, `--no-extensions`/`-ne`, `--no-mcp`, `--approve`/`-a`, `--no-approve`/`-na`.
- Any problem throws `BridgeConfigError`, whose message names the file and the field.

**Stored sessions** (`listStoredSessions`)

- They are read with pi's own `SessionManager.list` from the pinned pi package, so files are parsed as pi parses them. Sessions started in a terminal appear too.
- The directory follows pi's rules for the environment the sessions run with:
  - `PI_CODING_AGENT_SESSION_DIR` when it is set. All projects then share one directory, and the list is filtered by `cwd`.
  - Otherwise `<PI_CODING_AGENT_DIR or ~/.pi/agent>/sessions/--<cwd with / \ : as ->--`.
  - A `sessionDir` in pi's `settings.json` is not read. This is a known limitation.
- `title` is the display name, else the first non-blank line of the first prompt, else `New session`. pi's own `(no messages)` placeholder counts as no prompt.
- `modified` is pi's last-activity time. The list is sorted newest first.

**Sessions** (`SessionRegistry`)

- **Live sessions.** Each one is a `pi --mode rpc <SESSION_PI_FLAGS> <pi.args>` process running in its project's directory, keyed by the session id pi reports from `get_state`.
- **Fixed toolset.** `SESSION_PI_FLAGS` is `--tools read,bash,edit,write --no-extensions --no-mcp --no-approve`. The model is offered exactly `FIXED_TOOLS`, whatever extensions or MCP servers the user's pi home or the project defines. Trust-gated project resources (`.pi/settings.json`, `.pi/extensions`, `.pi/mcp.json`, project skills) are ignored. Context files such as `AGENTS.md` still load. Tool calls never wait for approval.
- **Dialogs are cancelled.** An `extension_ui_request` with a blocking method (`select`, `confirm`, `input`, `editor`) is answered at once with `{ type: "extension_ui_response", id, cancelled: true }`, through `PiRpcClient.send`, and logged at `warn`. It is still forwarded to phones as an event. Fire-and-forget methods (`notify`, `setStatus`, …) are only forwarded.
- **Create.** pi starts with no session flag, which starts a new session. pi writes the session file only after the first prompt. Until then the session is listed from memory: live, titled `New session`, with its start time as `modified`.
- **Resume.**
  - Resuming finds the stored session in an allowlisted project and starts pi with `--session <file>`.
  - Resuming a session that is already live returns it without starting a second process. Concurrent resumes of one session share one process.
  - If pi reports a different id, the process is closed and the request fails.
- **Close.** The session's pi process is stopped through `PiRpcClient.close`, and every phone gets `session_closed` with `closed`. The session stays stored and can be resumed.
- **Unexpected exit.** If a pi process exits on its own, the session is removed and phones get `session_closed` with `exited`.
- **Commands.** `pi_command` forwards the command as is and returns pi's `data`. pi failures map to error codes:
  - `PiRpcCommandError` becomes `pi_rejected`.
  - start, timeout, and exit failures become `pi_unavailable`.
- **History.** `get_history` reads pi's `get_messages` and answers its `messages` with every image larger than `HISTORY_IMAGE_MAX_EDGE` (1280 px) scaled down to it as JPEG (quality 80), in a user message (the user's own photos) or a tool result (screenshots), using `@silvia-odwyer/photon-node`, the WASM image library pi itself uses (pinned to pi's version). Images that already fit or would not shrink, and images that cannot be decoded, pass through, as does every other role's content. Shrinking takes about 200 ms per image on the bridge's thread, so results are cached by content (the last 64): a chat's images are shrunk once per bridge run. A session's 3.7 MB transcript, 2.9 MB of it four screenshots, comes back at about 1 MB. Why user photos too: one real conversation carried 4.1 MB of photos in 21 user messages, and a first open downloaded all of it (measured 2026-12-20, #39).
- **The user's own commands.** `run_command` starts pi's `bash` command with no deadline (`PiRpcClient.request` with `timeoutMs: null`) under an id the registry chooses, which pi puts on its `bash_execution_update` events. `SessionRegistry` announces the start and the end, keeps each running command with its output so far for `get_history`'s `runningCommands`, and sends at most `LIVE_OUTPUT_LIMIT` (256 Ki characters) of output while it runs, so a command that prints without end cannot fill the connection. If the pi process exits, its commands end as cancelled before `session_closed` is sent. The log records a command's id and exit code, never its text or output.
- **History since a mark.** `historySince` fingerprints pi's messages as a hash chain. The empty history's fingerprint is `''`. Each message's is the hex sha-256 of the previous fingerprint, a newline, and the message's canonical JSON (object keys sorted, so a message pi reloads from its session file hashes the same as the one it built in memory). One pass marks every prefix, so the bridge can check the phone's `since` with no state of its own. Only the messages it sends are shrunk. Each answer is logged at `debug` as `history sent`, with `sessionId`, `from`, `count` and `sent` (the number of messages it carried).
- **Request log.** Each request is logged at `debug` as `request received` with `requestType`, plus `commandType` for a `pi_command`.
- **Refused commands.** `new_session`, `switch_session`, `fork`, and `clone` are refused with `command_not_allowed`.
- **Sessions outlive connections.** A phone disconnecting stops nothing. Another connection sees the same live sessions and receives their events.

**Pairing** (`PairingStore`)

- **Files.** It keeps `clients.json` (`{ id, name, pairedAt, hash }` for each client) and `pairing-codes.json` (`{ hash, expiresAt }` for each pending code) in `stateDir`. The directory is mode 0700 and the files 0600, and each write is atomic (a temp file, then a rename).
- **Hashes only.** A secret or code is never written. Each is stored as its sha-256 and compared in constant time.
- **Codes.**
  - `issueCode` returns 18 random bytes, base64url, valid for `PAIRING_CODE_TTL_MS` (5 minutes). Expired codes are pruned on each issue.
  - `redeem` consumes a matching current code and records the secret's hash under a new 8-hex-character id. Codes are single use.
- **Lock.** Wrong codes increment an in-memory counter, and a right one resets it. At `MAX_PAIRING_FAILURES` (5), `redeem` answers `pairing_locked` until the process restarts.
- **Other operations.** `authorize(secret)`, `isPaired(id)`, `listClients()`, and `revoke(id)` read the files on each call, so `pair` and a running bridge see each other's changes. Operations of one store run one at a time.

**Server** (`BridgeServer`)

- **TLS** (with `tls`). The port speaks only TLS; a plain `ws://` or `http://` client cannot connect. `url` is `wss://host:port`. `bridge listening` carries `tls: true`, and `tls certificate loaded` the `certFile` and `notAfter`.
  - **Reload.** Every `tlsCheckMs` (default 60 s) the server compares both files' inode, size and mtime, following symlinks, so Certbot repointing `live/…` counts. When they changed it reads both and installs them with `setSecureContext` (`info`: `tls certificate reloaded`); new connections get the new certificate, and open ones keep theirs. A pair that cannot be installed yet (a file mid-write, a certificate that does not match its key) logs `warn` `tls certificate not reloaded` and is retried at the next check while the old certificate keeps serving.
  - **Expiry.** At start and at every check: `warn` `tls certificate expires soon` (with `hoursLeft`) within 48 h of `notAfter`, `error` `tls certificate has expired` after it, each at most every 6 h. Renewal itself is outside the bridge (RUNBOOK.md, relay section).
  - A certificate or key that cannot be read at start fails `BridgeServer.start`, and `serve` exits 1.
- **One port, two kinds of traffic.** HTTP (or HTTPS) serves `POST /pair` and `GET /auth` (`pairing-http.ts`, statuses in the protocol README). Every other path is 404, and a known path with the wrong method is 405. WebSocket upgrades go to the protocol.
  - **CORS.** The shell's page lives on its own origin (`http://127.0.0.1:7877`), so both endpoints answer with `access-control-allow-origin: *`, and their `OPTIONS` preflights are allowed (`POST` with `content-type` for `/pair`, `GET` with `authorization` for `/auth`). Without the `/auth` ones the WebView cannot read the 401, and a revoked phone keeps showing "Reconnecting…" instead of returning to pairing (found 2026-12-20).
- **Authentication.** An upgrade must carry `Authorization: Bearer <secret>` of a paired client. Otherwise the bridge answers raw `HTTP/1.1 401` and closes the socket before any frame is sent (`warn`: `refused an unpaired connection`). Each socket remembers its client.
- **Revocation.** Every `revocationCheckMs` (default 2 s) the server re-checks each socket's client against the pairing store. A revoked client's sockets close with `4401`.
- **Liveness.** Every `pingIntervalMs` (default 10 s) the server pings each phone at the WebSocket level. Phones answer without app code (the WebView's `WebSocket`, Node's, and `ws` all reply to a ping on their own). A phone that has not answered its previous ping is terminated without a close frame, so a stalled connection (a radio handoff, a carrier NAT rebind: TCP stays open, no frame gets through) lasts at most two intervals instead of waiting for TCP, about 90 s on mobile data (found 2026-12-20). The bridge logs `warn` `disconnected an unresponsive phone` with `clientId`, then the usual `phone disconnected` with code `1006`. The phone then reconnects and resyncs as after any other drop. From its own side, the phone probes with the `heartbeat` request (#38): `dispatch` answers it at once, with no session involved, so the answer is never queued behind a busy prompt.
- **On connect.** Every accepted connection gets `hello` first. After that it receives every live session's events, in pi's order, and every `session_closed`.
- **Requests.**
  - Requests are handled concurrently, and each gets exactly one `response` with its `id`.
  - A `heartbeat` request is answered at once with `{}`, touching no session, so the phone's liveness probe never waits behind a busy prompt.
  - A frame that is binary, not JSON, or not a valid request gets an `invalid_request` response. Its `id` is `null` when the frame had none. The socket stays open.
  - Unexpected failures are logged at `error` with `{ err }` and answered with `internal_error`. Expected refusals are logged at `info`.
- **Shutdown.** `close()` disconnects phones with code `1001` and stops listening. The caller closes the registry (`serve` does it on SIGINT/SIGTERM).
- **Not yet:**
  - replaying events missed while disconnected (Phase 6). After reconnecting, the phone resyncs with `list_sessions`, `get_state` through `pi_command`, and `get_history`;
  - per-socket backpressure.

## Logging

Every line on stderr is one JSON object:

| Field                              | Always   | Meaning                                               |
| ---------------------------------- | -------- | ----------------------------------------------------- |
| `time`                             | yes      | ISO-8601 timestamp                                    |
| `level`                            | yes      | `trace`, `debug`, `info`, `warn`, `error`, or `fatal` |
| `component`                        | yes      | Subsystem, for example `rpc-spike`                    |
| `msg`                              | yes      | What happened                                         |
| `piCommand`                        | client   | Executable of the pi child the line is about          |
| `sessionId`                        | registry | Session a lifecycle line is about                     |
| `remoteAddress`                    | server   | Address of the phone connection                       |
| `requestId`, `requestType`, `code` | server   | Request a line is about, and its error code           |
| `clientId`, `clientName`           | server   | Paired client a connection line is about              |
| `err`                              | errors   | `{ type, message, stack }`                            |

Each line has exactly one `component`. Use `forComponent(logger, name)` for a subsystem, never `child({ component })`, which pino would write twice. Components: `rpc-spike`, `serve`, `ws-request`, `bridge-server`, `session-registry`.

`PIRC_LOG_LEVEL` sets the minimum level (default `info`); an unknown value is an error.

## Tests

The specs run compiled, under `node --test`, in two tiers (RUNBOOK.md, "The compile stage"). `test/unit/` holds the specs that stay in process (sockets allowed, no child processes) and runs up to two files at a time; `test/contract/` holds the ones that start the pinned pi or a CLI and runs one file at a time. The CLI specs run the compiled commands through `test/support/cli.ts` (`compiledCli`: plain node with the `compiled` condition), never `tsx` or vitest.

A file that needs a bridge starts **one server per file** and resets it between cases (issue #69), where the cases allow it: `bridge-auth` restarts the fixture once, after the case that locks pairing, since the wrong-code counter lives in memory until the bridge restarts; `bridge-server` restarts it for its two fake-pi cases, since the registry fixes pi's command when it is built. Three files start a server per case because the server is what each case tests: `bridge-tls` (the certificate and clock a bridge starts with), `session-toolset` (each case runs a different pi) and `serve-cli` (its bridge is the child process under test). `PIRC_TEST_BRIDGE_LOG=1` copies the bridge's log lines to stderr (`test/support/log.ts`), to count boots (`bridge listening`) or follow a case. `test/support/paths.ts` (`BRIDGE_DIR`) finds the package from the sources and the compiled copy alike; `match.ts`, `wait.ts` and `log.ts` are the same helpers the client's specs use.

| File                                      | Tier     | What it proves                                                                                                                                                   |
| ----------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/unit/jsonl-framing.test.ts`         | unit     | Framing rules above, byte for byte                                                                                                                               |
| `test/unit/logger.test.ts`                | unit     | One `component` per line, for root, `forComponent`, and further children                                                                                         |
| `test/unit/bridge-config.test.ts`         | unit     | Config defaults, overrides, symlink resolution, and every rejection                                                                                              |
| `test/unit/session-store.test.ts`         | unit     | Session directory rules, titles, ordering, shared-directory filtering                                                                                            |
| `test/unit/history-since.test.ts`         | unit     | The history mark: prefixes, rewrites, reloads, the empty mark                                                                                                    |
| `test/unit/history-images.test.ts`        | unit     | User photos and tool screenshots shrunk to the phone edge as JPEG; everything else untouched                                                                     |
| `test/unit/scripted-model-server.test.ts` | unit     | The scripted model's holds and releases, and `reset` for one script per case                                                                                     |
| `test/unit/pairing-store.test.ts`         | unit     | Codes (single use, expiry, several at once), lock and reset, revoke, restart, file modes, no plaintext                                                           |
| `test/unit/bridge-auth.test.ts`           | unit     | Unpaired and unknown secrets refused, `POST /pair` statuses, `GET /auth`, 404/405/413, revocation closes with 4401, CORS for both endpoints and their preflights |
| `test/unit/bridge-liveness.test.ts`       | unit     | Phones are pinged: one that stops answering is dropped without a close frame and the drop is logged; one that answers stays connected                            |
| `test/unit/bridge-tls.test.ts`            | unit     | A TLS bridge: `wss://` hello, plain `ws://` refused, pairing over `https://`, certificate reload (and a mismatched pair waiting), expiry logs, unreadable files  |
| `test/contract/pi-rpc-client.test.ts`     | contract | Requests, events, prompt runs, and failure modes against real pi and fakes                                                                                       |
| `test/contract/pinned-pi-models.test.ts`  | contract | Every model the phone's sheet offers is adopted by the pinned pi                                                                                                 |
| `test/contract/bridge-server.test.ts`     | contract | The whole protocol over a real socket against real pi, plus pi failures                                                                                          |
| `test/contract/session-toolset.test.ts`   | contract | Extensions in the pi home and project add tools to plain pi, but a bridge session offers only `read`, `bash`, `edit`, `write`; dialogs are cancelled             |
| `test/contract/rpc-spike-cli.test.ts`     | contract | The documented `rpc-spike` command: stdout, exit codes, log format                                                                                               |
| `test/contract/serve-cli.test.ts`         | contract | `serve`: listening log, Ctrl+C shutdown (exit 0, sessions stopped), usage, a `tls` config serving only `https://`                                                |
| `test/contract/ws-request-cli.test.ts`    | contract | `ws-request`: printed frames, `--until-settled`, exit codes, self-pairing kept private                                                                           |
| `test/contract/pair-cli.test.ts`          | contract | `pair`: QR code and link that pairs, `--url` (`ws://` or `wss://`), `publicUrl`, TLS default link, loopback warning, `--list`, `--revoke`, usage and port errors |

Other workspaces import this support as `@pirc/bridge/test-support` (`test/support/index.ts`): `@pirc/client` runs its tests against a real bridge built from it, from the compiled copy under `build/`, so the support finds the pinned pi binary and the committed certificates through `test/support/paths.ts` (`BRIDGE_DIR`, found by walking up to this package's `package.json`) rather than by counting `../..`.

The scripted model accepts either a list of text chunks, streamed on every request, or `{ turns }`. With `turns`, request N gets turn N (the last turn repeats), and a turn is either `{ text }` or `{ toolCall: { name, arguments } }`. A tool-call turn makes pi really execute the tool. `reset(script)` arms a new script as if the server had just started, so one server serves a whole spec file, one script per case.

Real sockets throughout: the server tests connect with Node's built-in `WebSocket` (`test/support/bridge-test-client.ts`), TLS tests with the `ws` package and `node:https`, trusting one of two committed self-signed test certificates for `127.0.0.1` (`test/support/tls.ts`, which records how they were made), and the liveness test's silent phone is a raw TCP socket that completes the upgrade by hand and then stops reading. Session tests keep `--no-session` out of pi's flags so sessions persist in the temporary agent directory; a crashing pi is a small executable script written by the test. pi runs fully isolated: an empty temporary agent directory (`PI_CODING_AGENT_DIR`), an empty workspace, `--offline`, and a local scripted OpenAI-compatible server instead of a real model (`test/support/`). No credentials or network are needed.
