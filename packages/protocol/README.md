# @pirc/protocol

The phone ⇄ bridge WebSocket protocol: message types and the type guards both ends use at the socket boundary. `apps/bridge` and `apps/mobile` import it; neither defines message shapes of its own (AGENTS.md).

Version: `PROTOCOL_VERSION = 5`, announced in `hello`. Bump it for any incompatible change. Version 2 added authentication: every connection must belong to a paired client. Version 3 added `get_history`, which the phone relies on, version 4 added the `heartbeat` request, and version 5 added `run_command` and `runningCommands`, so an app and a bridge of different versions report `incompatible` instead of failing on the first chat.

## Pairing and authentication

The bridge serves two plain-HTTP endpoints on the WebSocket's host and port. A client must pair once, then authenticate every connection.

1. **The pairing link.** On the laptop, `pair` issues a one-time code and shows it as a QR code of `pirc://pair?bridge=<ws or wss url, URI-encoded>&code=<code>` (`formatPairingLink` / `parsePairingLink`). The code is random, single use, and valid for five minutes.
2. **`POST /pair`** (`PAIR_PATH`). The phone generates a secret: 32 random bytes as 64 lowercase hex characters (`isClientSecret`). It stores the secret privately and sends `{ code, secret, name }` as JSON (`PairRequest`, `parsePairRequest`). `name` is 1–100 characters, a device label for `pair --list`. The answer is a `PairResponse` (`isPairResponse`):

   | Status | Body                                                | Meaning                                                       |
   | ------ | --------------------------------------------------- | ------------------------------------------------------------- |
   | 200    | `{ ok: true, clientId }`                            | Paired. Keep the secret                                       |
   | 400    | `{ ok: false, error: { code: 'invalid_request' } }` | The body is not JSON, or not a valid `PairRequest`            |
   | 413    | `{ ok: false, error: { code: 'invalid_request' } }` | The body is over 4 KiB                                        |
   | 403    | `{ ok: false, error: { code: 'invalid_code' } }`    | The code is unknown, expired, or already used: scan a new one |
   | 429    | `{ ok: false, error: { code: 'pairing_locked' } }`  | Five wrong codes in a row. The bridge must restart            |

3. **Connecting.** Every WebSocket upgrade sends `Authorization: Bearer <secret>` (`authorizationHeader`, read back with `presentedSecret`). Without a paired secret, the bridge answers the upgrade with HTTP 401 and sends no frame.
4. **`GET /auth`** (`AUTH_CHECK_PATH`). This answers 204 for a paired bearer secret and 401 otherwise. A phone whose WebSocket was refused uses it to tell "pair again" (401) from "bridge unreachable" (no answer).
5. **Close codes.** `CLOSE_CODE_UNPAIRED` (4401) means the phone's pairing was revoked: drop the secret and pair again. `CLOSE_CODE_SHUTDOWN` (1001) means the bridge is stopping: reconnect later.

The transport is `wss://` through the relay, with TLS ending at the bridge (PLAN.md, Decisions: Transport), or plain `ws://`, which the bridge allows only on loopback and on Tailscale addresses, where WireGuard encrypts and authenticates the traffic. The pairing endpoints follow the WebSocket URL's scheme: `https://` for `wss://`, `http://` for `ws://`.

## Frames

Every frame is one UTF-8 JSON object in a WebSocket text frame, with a `type` discriminator. Unknown extra fields are ignored, so fields can be added without a version bump.

**Phone → bridge: requests.** Each carries a phone-chosen, non-empty string `id`. The bridge answers every request with exactly one `response` carrying the same `id`. Requests may be sent concurrently, and responses can arrive in any order.

| `type`           | Fields                                                | `result` on success                                               |
| ---------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| `heartbeat`      | none                                                  | `{}` — the liveness probe (below)                                 |
| `list_projects`  | none                                                  | `{ projects: ProjectSummary[] }`, in config order                 |
| `list_sessions`  | `cwd`                                                 | `{ sessions: SessionSummary[] }`, newest first                    |
| `create_session` | `cwd`                                                 | `{ session: SessionSummary }` (live, `New session`)               |
| `resume_session` | `sessionId`                                           | `{ session: SessionSummary }` (live)                              |
| `close_session`  | `sessionId`                                           | `{}`                                                              |
| `get_history`    | `sessionId`, optional `since`                         | `{ messages, from, count, fingerprint, runningCommands }` (below) |
| `run_command`    | `sessionId`, `command`, optional `excludeFromContext` | `{}`, once the command has started (below)                        |
| `pi_command`     | `sessionId`, `command: { type }`                      | `{ data }`: pi's response `data`, `null` when it has none         |

`get_history` answers what pi's `get_messages` would, except for images. Every image larger than `HISTORY_IMAGE_MAX_EDGE` (1280 px on its longest edge), whether in a user message (the user's own photos) or one a tool handed back (an app screenshot, an image file `read`), comes back scaled down to it as JPEG, aspect kept, unless that would not make it smaller. Images that already fit and every other field are unchanged. Live events still carry images at full size. Why: a session's screenshots were 2.9 MB of its 3.7 MB transcript, and the phone downloaded all of it on every open (measured 2026-12-19); one conversation carried 4.1 MB of user photos in 21 messages (measured 2026-12-20).

`get_history` sends only what the phone lacks. Its answer marks the whole history: `count` is how many messages pi holds, and `fingerprint` identifies those messages (a `HistoryMark`; the empty history's is `{ count: 0, fingerprint: '' }`). The phone keeps the mark and sends it back as `since` on its next read. If pi's first `since.count` messages still have that fingerprint, the answer holds only the messages after them, with `from` set to `since.count`; that is no messages at all when nothing changed. Otherwise, `from` is 0 and every message comes back. That happens when pi compacted or rewrote the history, when the mark names more messages than pi holds, or when no `since` was sent. Every answer satisfies `from + messages.length === count`. The fingerprint is opaque to the phone, which never computes one; the bridge's algorithm is in apps/bridge/README.md (History). Why: once the phone keeps chats in its own store, opening one should cost what changed since it was last read, not the whole transcript. `since` was added within v3 before any release, so the version stayed 3.

`pi_command.command` is a pi RPC command exactly as pi's `docs/rpc-commands.md` defines it (`prompt`, `steer`, `follow_up`, `abort`, `get_state`, `get_messages`, `set_model`, …), without `id`. The bridge assigns pi-side ids itself. Sessions run in auto mode with a fixed toolset, so there is no approval message: tool calls never wait for the phone.

**The user's own commands.** `run_command` runs a shell command in a live session's project, as terminal pi's `!` does; with `excludeFromContext: true` (terminal pi's `!!`) pi keeps its output from the model. The answer comes once the command has started. The command has no deadline, outlives the connection, and is stopped with pi's `abort_bash`. Every phone hears it as `event` frames that share an `id`:

- `bash_execution_start`: `{ id, command, excludeFromContext }`, from the bridge.
- `bash_execution_update`: `{ id, delta }`, from pi. The bridge stops sending these after 256 KiB of output.
- `bash_execution_end`: `{ id, output, exitCode, cancelled }`, from the bridge. `output` is what pi stores: the whole output, or its end when it is long. `exitCode` is `null` when the command was stopped or could not run.

Once ended, it is a `bashExecution` message in the session (pi holds one that ends during a reply back until the reply is over). While it runs, `get_history` lists it in `runningCommands` as `{ id, command, excludeFromContext, output }`, with the output so far, so a phone that reconnects picks it up. A phone that hears a command start or end between its `get_history` request and the answer asks again. Why the bridge adds the start and the end: pi answers its `bash` command only when it is over and announces neither, so another phone, or the same one after a reconnect, could not tell that a command runs.

**Heartbeat.** While connected, the phone sends a `heartbeat` request every 10 s (the client's `heartbeatIntervalMs`). The bridge answers at once, with no session involved, so the answer is never queued behind a busy prompt. A heartbeat still unanswered when the next is due means no frame is coming back: the client drops the socket and reconnects as after any other drop. Why: a path can stall without a close frame (a radio handoff, a carrier NAT rebind) and the socket looks open for the ~90 s TCP takes to give up on mobile data — while a WebView answers WebSocket pings by itself, so the phone's app code has no signal of its own (measured 2026-12-20).

**Bridge → phone.**

| `type`           | Fields                                        | When                                                                                                                                                                                                                                                              |
| ---------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`          | `protocolVersion`                             | First frame on every connection                                                                                                                                                                                                                                   |
| `response`       | `id`, `ok: true`, `result`                    | A request succeeded                                                                                                                                                                                                                                               |
| `response`       | `id`, `ok: false`, `error: { code, message }` | A request failed. `id` is `null` when the frame had no usable id (not JSON, not an object, missing or empty `id`)                                                                                                                                                 |
| `event`          | `sessionId`, `event: { type, … }`             | A pi event from a live session (pi's `docs/json.md`), or the start or end of a command the user ran (above), sent to every connected phone in the order pi emitted it. A blocking `extension_ui_request` has already been cancelled by the bridge when it arrives |
| `session_closed` | `sessionId`, `reason: 'closed' \| 'exited'`   | A live session stopped: `closed` after `close_session`, `exited` when its pi process ended on its own                                                                                                                                                             |

**Shapes.**

- `ProjectSummary`: `{ cwd, name }`. `cwd` is absolute and symlink-resolved, and identifies the project on the wire. `name` is its last path segment.
- `SessionSummary`: `{ id, cwd, title, modified, live }`. This is PiChat `pi-serve`'s `{ id, title, modified, cwd }` plus `live`, so that a phone can use either backend (PLAN.md Phase 8).
  - `id`: pi's session id.
  - `title`: the session's display name, else the first non-blank line of its first prompt, else `New session`.
  - `modified`: epoch milliseconds.

## Error codes

| `code`                | Meaning                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `invalid_request`     | The frame is not JSON, is binary, or is not a valid request. `message` says what is wrong           |
| `project_not_allowed` | `cwd` is not one of the bridge's allowlisted projects (compare against `list_projects`)             |
| `session_not_found`   | No allowlisted project stores a session with that id                                                |
| `session_not_live`    | The session exists but has no running pi process: `resume_session` it first                         |
| `command_not_allowed` | `new_session`, `switch_session`, `fork`, `clone`: they would swap the session out from under its id |
| `pi_rejected`         | pi answered the command with `success: false`. `message` includes pi's reason                       |
| `pi_unavailable`      | pi could not be started, did not answer in time, or exited before answering                         |
| `internal_error`      | The bridge failed unexpectedly. Details are only in the bridge log                                  |

## API

- `parseClientRequest(value)`: the bridge validates each phone frame with it. Returns `{ ok: true, request }` or `{ ok: false, id, reason }`.
- `isServerMessage(value)`: the phone validates each bridge frame with it. It checks the frame shape, not the contents of a success `result`.
- `isResultFor(type, result)`: the phone validates a success `result` for its request type with it. It uses `isProjectSummary` and `isSessionSummary`. `pi_command` only needs a `data` field. `get_history` needs a `messages` array (its contents are pi's) and a valid mark with `from + messages.length === count`. `isHistoryMark` checks a `since` or a stored mark.
- `CLIENT_REQUEST_TYPES`, `ERROR_CODES`, `PROTOCOL_VERSION`, and the types above. `ResultByRequest` maps each request type to its `result`.
- Pairing: `formatPairingLink`, `parsePairingLink` (parsed by hand, because React Native's `URL` lacks full `searchParams`), `isClientSecret`, `authorizationHeader`, `presentedSecret`, `parsePairRequest`, `isPairResponse`, `PAIRING_ERROR_CODES`, `PAIR_PATH`, `AUTH_CHECK_PATH`, `CLOSE_CODE_UNPAIRED`, `CLOSE_CODE_SHUTDOWN`.

## Tests

`test/messages.test.ts` covers every request type and every server message type, including rejections, and checks that a rejected request keeps any usable `id`.

`test/pairing.test.ts` covers link round trips (including IPv6), rejected links, secret and header handling, pair request and response validation, and the version and close-code constants.

`test/results.test.ts` covers the accepted and refused result shapes for every request type.
