# @pirc/protocol

The phone ⇄ bridge WebSocket protocol: message types and the type guards both ends use at the socket boundary. `apps/bridge` and `apps/mobile` import it; neither defines message shapes of its own (AGENTS.md).

Version: `PROTOCOL_VERSION = 1`, announced in `hello`. Bump it for any incompatible change.

## Frames

Every frame is one UTF-8 JSON object in a WebSocket text frame, with a `type` discriminator. Unknown extra fields are ignored, so fields can be added without a version bump.

**Phone → bridge: requests.** Each carries a phone-chosen, non-empty string `id`. The bridge answers every request with exactly one `response` carrying the same `id`. Requests may be sent concurrently, and responses can arrive in any order.

| `type`           | Fields                           | `result` on success                                       |
| ---------------- | -------------------------------- | --------------------------------------------------------- |
| `list_projects`  | none                             | `{ projects: ProjectSummary[] }`, in config order         |
| `list_sessions`  | `cwd`                            | `{ sessions: SessionSummary[] }`, newest first            |
| `create_session` | `cwd`                            | `{ session: SessionSummary }` (live, `New session`)       |
| `resume_session` | `sessionId`                      | `{ session: SessionSummary }` (live)                      |
| `close_session`  | `sessionId`                      | `{}`                                                      |
| `pi_command`     | `sessionId`, `command: { type }` | `{ data }`: pi's response `data`, `null` when it has none |

`pi_command.command` is a pi RPC command exactly as pi's `docs/rpc-commands.md` defines it (`prompt`, `steer`, `follow_up`, `abort`, `get_state`, `get_messages`, `set_model`, …), without `id`. The bridge assigns pi-side ids itself. Sessions run in auto mode with a fixed toolset, so there is no approval message: tool calls never wait for the phone.

**Bridge → phone.**

| `type`           | Fields                                        | When                                                                                                                                                                                                       |
| ---------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`          | `protocolVersion`                             | First frame on every connection                                                                                                                                                                            |
| `response`       | `id`, `ok: true`, `result`                    | A request succeeded                                                                                                                                                                                        |
| `response`       | `id`, `ok: false`, `error: { code, message }` | A request failed. `id` is `null` when the frame had no usable id (not JSON, not an object, missing or empty `id`)                                                                                          |
| `event`          | `sessionId`, `event: { type, … }`             | A pi event from a live session (pi's `docs/json.md`), sent to every connected phone in the order pi emitted it. A blocking `extension_ui_request` has already been cancelled by the bridge when it arrives |
| `session_closed` | `sessionId`, `reason: 'closed' \| 'exited'`   | A live session stopped: `closed` after `close_session`, `exited` when its pi process ended on its own                                                                                                      |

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
- `CLIENT_REQUEST_TYPES`, `ERROR_CODES`, `PROTOCOL_VERSION`, and the types above. `ResultByRequest` maps each request type to its `result`.

## Tests

`test/messages.test.ts` covers every request type and every server message type, including rejections, and checks that a rejected request keeps any usable `id`.
