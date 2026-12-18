# @pirc/client

The phone's side of the bridge protocol, as platform-neutral TypeScript. It has no React Native or Node imports. `apps/mobile` uses it for everything that crosses the network, and never opens sockets itself (AGENTS.md). Phase 8's `pi-serve` backend is meant to reuse the transcript and mirror.

Platform facilities are injected (`platform.ts`):

- `openSocket(url, headers)`: React Native `new WebSocket(url, undefined, { headers })`; Node `new WebSocket(url, { headers })`.
- `fetch`.
- `getRandomValues`: `expo-crypto` on the phone; `crypto.getRandomValues` in Node.

## Modules

| Module                  | Responsibility                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `src/bridge-client.ts`  | `BridgeClient`: authenticated connection, request/response correlation, reconnection, event fan-out |
| `src/pairing.ts`        | `pairWithBridge`: scanned link → new secret → `POST /pair` → what to store                          |
| `src/transcript.ts`     | `transcriptFromMessages`, `applyEvent`: pi messages and events → chat rows (pure)                   |
| `src/session-mirror.ts` | `SessionMirror`: one session's transcript, kept in sync across reconnects; `prompt`, `abort`        |
| `src/errors.ts`         | Typed failures: refused, not connected, connection lost, timeout, protocol violation                |
| `src/platform.ts`       | The injected socket, fetch, and randomness types                                                    |

## Behaviour contract

**Connection** (`BridgeClient`)

- **Connecting.** It connects on construction, sending `Authorization: Bearer <secret>`.
- **States.** `connecting` → `open` on the bridge's `hello`. After a drop or a failed attempt it goes to `waiting` (with `retryInMs`), then `connecting` again.
- **Retry delays.** The delays are `retryDelaysMs` (default 0.5, 1, 2, 5, 10 s), and the last one repeats. A successful `hello` resets them.
- **`unpaired` (terminal, stops retrying):**
  - the socket closed with `4401` (revoked); or
  - an attempt that never opened, followed by `GET /auth` answering 401.

  An unreachable bridge, or any other `/auth` answer, is retried instead.

- **`incompatible` (terminal).** The `hello` carries another `protocolVersion`. **`closed`** (terminal) comes from `close()`.
- **Requests.** `request({ type, … })`:
  - assigns an id, resolves with the result validated by `isResultFor`, or rejects with:
    - `BridgeRequestError` (with `code`);
    - `NotConnectedError` (not `open`, so nothing was sent);
    - `ConnectionLostError` (the connection dropped while the request was in flight);
    - `RequestTimeoutError` (default 30 s);
    - `ProtocolError` (a malformed result).
  - Requests are **never resent** after a drop, because a prompt must not run twice.
- **Events.** `onEvent(sessionId, event)` and `onSessionClosed(sessionId, reason)` receive every live session's frames in order. `onStateChange` reports every state.
- **Node quirk.** Node's WebSocket reports a refused or unreachable handshake with only an `error` event: no `close` follows, and `readyState` stays `CONNECTING`. An `error` before `open` therefore ends the attempt. A later `close` for the same socket is ignored.

**Pairing** (`pairWithBridge`)

- **Steps.** It parses the link (`parsePairingLink`) and makes a 32-byte secret from `getRandomValues`. It then sends `POST /pair` with `{ code, secret, name }` and returns `{ bridgeUrl, secret, clientId }`.
- **Failures.** It throws `PairingError` with one of these codes:
  - `invalid_link`: the text is not a pairing link; nothing is sent;
  - `unreachable`: the request failed;
  - `unexpected_response`: the answer is not a `PairResponse`;
  - or the bridge's own `invalid_request`, `invalid_code`, or `pairing_locked`.

**Transcript** (`transcriptFromMessages`, `applyEvent`)

- **Item kinds.** Items are `user` (text, image count), `assistant`, and `notice`.
  - An `assistant` item holds `text`, `thinking`, and `tool` blocks, plus `streaming`, `stopReason`, `model`, and `errorMessage`.
  - A `tool` block holds `id`, `name`, `args`, `argsText`, `status` (`pending` → `running` → `done` or `error`), and `output`.
  - A `notice` item is a compaction or branch summary, a displayed custom message, or `$ command` for a direct bash execution.
- **From messages.** System messages are skipped. A tool result fills in the matching tool call by `toolCallId`.
- **From events.**
  - `message_start` opens an item. `message_update` deltas edit the block at `contentIndex`. `message_end` replaces the item with the authoritative message, keeping the tool status and output already seen.
  - An update without a `message_start` (joining mid-reply) opens an assistant item lazily.
  - `tool_execution_*` events and `toolResult` messages update their tool block.
  - `agent_start` and `agent_settled` set `running`. `queue_update` sets `queue`.
- **Robustness.** Unknown or malformed input is ignored. Keys are `i1`, `i2`, … in creation order, so streaming and snapshot assign the same keys.
- **Verified against real pi.** Live events alone, folded through `applyEvent`, equal `transcriptFromMessages(get_messages)` after the run settles. This holds for a text reply and for a real `bash` tool call.

**Mirror** (`SessionMirror`)

- **Lifecycle.** Construction has no side effects. `start()` subscribes to the client, and `dispose()` unsubscribes and returns to `idle`. `start()` may then be called again, as when a screen unmounts and mounts. `version` increases on every change, for React's `useSyncExternalStore`.

- **`start()`.** It sends `resume_session`, so a stored session becomes live, then `get_state` and `get_messages` give the transcript and the `running` state. On failure the status is `failed`, and `start` rethrows the request's error.
- **Live events.** These apply only while the mirror is `ready`.
- **Refresh after a run.** After every `agent_settled`, the messages are read again so the transcript matches pi's record exactly. The refresh is dropped if newer events arrived meanwhile.
- **Resync after a reconnect.** After every reconnect (`open` again) the status goes `resyncing`, the session is loaded again, then back to `ready`.
- **Closed.** `session_closed` sets `closed` and keeps the transcript.
- **Commands.** `prompt(text, whileRunning = 'followUp')` sends pi's `prompt` command, adding `streamingBehavior` while a run is active. `abort()` sends `abort`.

## Tests

The tests run against a **real bridge** with the pinned pi and the scripted model (`test/support/test-bridge.ts`, built on `@pirc/bridge/test-support`). Fake WebSocket servers stand in only where the bridge cannot misbehave on purpose: a wrong protocol version, no answer, a dropped connection mid-request, or a malformed result.

| File                          | What it proves                                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/bridge-client.test.ts`  | States, typed results, refusals, not connected, reconnect after restart, revoke, unknown secret, retry delays, incompatible, timeout, lost, malformed |
| `test/pairing.test.ts`        | Link → working secret, distinct secrets, reused code, invalid link, unreachable, non-bridge answer                                                    |
| `test/transcript.test.ts`     | Messages → rows; streaming text, thinking, tool calls, mid-reply join, errors, queue, malformed input                                                 |
| `test/session-mirror.test.ts` | Prompt and tool runs equal pi's record (with and without refresh), reconnect resync, resume stored, closed elsewhere, missing session                 |
