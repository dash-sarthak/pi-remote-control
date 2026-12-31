# @pirc/client

The phone's side of the bridge protocol, as platform-neutral TypeScript. It has no React Native or Node imports. `apps/mobile` uses it for everything that crosses the network, and never opens sockets itself (AGENTS.md). Phase 8's `pi-serve` backend is meant to reuse the transcript and mirror.

Platform facilities are injected (`platform.ts`):

- `openSocket(url, headers)`: React Native `new WebSocket(url, undefined, { headers })`; Node `new WebSocket(url, { headers })`.
- `fetch`.
- `getRandomValues`: `expo-crypto` on the phone; `crypto.getRandomValues` in Node.

## Modules

| Module                  | Responsibility                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `src/bridge-client.ts`  | `BridgeClient`: authenticated connection, request/response correlation, reconnection, event fan-out         |
| `src/pairing.ts`        | `pairWithBridge`: scanned link → new secret → `POST /pair` → what to store                                  |
| `src/transcript.ts`     | `transcriptFromMessages`, `applyEvent`: pi messages and events → chat rows (pure)                           |
| `src/session-mirror.ts` | `SessionMirror`: one session's transcript, kept in sync across reconnects; `prompt`, `abort`                |
| `src/pichat-wire.ts`    | pi messages and events → PiChat's wire (a port of pi-serve's `pi-sessions.mjs` mapping; pure)               |
| `src/chat-backend.ts`   | `ChatBackend`: PiChat's api.js calls answered over the bridge (lists, open, prompt, runBash, abort, attach) |
| `src/local-store.ts`    | `LocalStore`: the phone's key-value storage, injected; `MemoryStore` for tests and hosts without it         |
| `src/chat-store.ts`     | `ChatStore`: chats, chat list and workspaces kept on a `LocalStore`, with eviction and text search          |
| `src/errors.ts`         | Typed failures: refused, not connected, connection lost, timeout, protocol violation                        |
| `src/platform.ts`       | The injected socket, fetch, and randomness types                                                            |

## Behaviour contract

**Connection** (`BridgeClient`)

- **Connecting.** It connects on construction, sending `Authorization: Bearer <secret>`.
- **States.** `connecting` → `open` on the bridge's `hello`. After a drop or a failed attempt it goes to `waiting` (with `retryInMs`), then `connecting` again.
- **Retry delays.** The delays are `retryDelaysMs` (default 0.5, 1, 2, 5, 10 s), and the last one repeats. A successful `hello` resets them.
- **Back on screen.** `reconnectNow()` connects afresh at once unless the connection is open or ended for good: it cuts a retry delay short, abandons an attempt still under way, and starts the delays over. The app calls it when it becomes visible. Why: Android may cut a covered app's network, and an attempt made meanwhile hung for seconds after the app was back (measured 2026-12-31).
- **Heartbeat.** While `open`, the client sends a `heartbeat` request every `heartbeatIntervalMs` (default 10 s; `0` disables it). One heartbeat unanswered by the time the next is due drops the socket: a stalled path (a radio handoff, a carrier NAT rebind) looks open to the socket, and a WebView answers WebSocket pings itself, so this is the client's own signal. The drop is handled like any other — in-flight requests fail with `ConnectionLostError`, the state passes `waiting` → `connecting` — so a stall is noticed within two intervals, not the ~90 s TCP takes.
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

- **Steps.** It parses the link (`parsePairingLink`) and makes a 32-byte secret from `getRandomValues`. It then sends `POST /pair` with `{ code, secret, name }` to the bridge's HTTP base (`httpBaseOf`: `https://` for a `wss://` bridge, `http://` for `ws://`) and returns `{ bridgeUrl, secret, clientId }`.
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

## ChatBackend (PiChat's api over the bridge)

The phone runs PiChat's UI unchanged (apps/android/README.md); its `api.js` calls a `ChatBackend`.

- **Lists.**
  - `workspaces()` gives the bridge's projects (first one the default, `home` null).
  - `recent(limit)` merges every project's sessions, newest first.
  - Both save what they read to the store, and answer from it while the connection is not open, so the drawer works offline and shows at once at boot.
  - `search(query)` returns the listed chats whose title or stored text matches, case ignored. A title match has an empty snippet. A text match has a snippet cut around the match.
- **Sessions.**
  - `create(cwd, choice)` starts one and applies the model choice. A choice pi rejects is tolerated: the session keeps pi's default.
  - `open(cwd, id)` answers at once and resumes the session in the background (`id` null creates one), so the app can show the chat from the phone.
  - Every call that needs the pi process waits for that resume; all callers share one `resume_session`.
  - A `session_not_live` refusal (the process stopped without this phone hearing) resumes again and retries once. `setChoice` applies `set_model` and `set_thinking_level`. `usage(id)` reads `get_session_stats`.
- **Prompting.** `prompt(id, text, images)` sends pi's `prompt`. While pi streams it steers (`streamingBehavior: 'steer'`) and reports whether pi queued it. From idle it records the run: the messages before it plus every event, so an `attach` that comes after the prompt replays it from the start. `abort(id)` clears pi's queue, aborts, and returns the queued texts.
- **The user's own commands.** `runBash(id, command, excluded)` sends `run_command` and returns once the command has started. A chat is running while its agent or any command is, so its streams get one `settled`, when the last of them ends. The backend keeps the running commands from their events and from each history read, and a stream that starts while one runs shows it with its output so far: on this phone, on another, or after a reconnect. `abort` stops them too (`abort_bash`). A command's end forgets the kept history, since pi stores the result without an event.
- **Attaching.** `attach(id, onEvent, signal)` delivers PiChat wire events:
  - A `snapshot` first (pi's messages, model, title, thinking, running), then live events, and `settled` when the run ends.
  - When the phone knows the chat already (heard this run, or stored), the first snapshot shows it as last known before the bridge is asked. The bridge's snapshot follows only if it differs; PiChat replaces its turns wholesale on each snapshot.
  - The read waits for the connection however long it takes, and starts over after a drop.
  - It resolves true on settled, and false when the connection drops after the stream went live (PiChat reattaches). It rejects with an `AbortError` on `signal`.
- **Joining mid-reply.** pi's `message_update` carries only a delta, so the backend keeps the open assistant message's blocks from the raw events. A listener that joins mid-reply gets a `message_start` and the blocks so far before the next delta, the same fold PiChat's state applies.
- **Kept history.** A chat's messages are read once with `get_history` and then kept, current, from pi's own events: each `message_end` appends its message. So `prompt` (which records the transcript before a run) and `attach` (whose snapshot is the transcript) transfer no transcript once the chat has been read: sends, reattaching after a run, coming back to the app, and turns another phone ran all cost none. The kept history is dropped, and read again when next needed, when the connection leaves `open`, the session's pi process closes (`session_closed`), or pi emits an event outside `KEEPS_HISTORY` (compaction, retries, extension entries, anything unknown: events that may rewrite what pi holds). A read is kept only if no event for the session arrived while it was in flight: pi may emit events just after answering, and they can reach the phone before the answer. Measured on the phone (2026-12-19): one chat's transcript took 1.5 to 9.6 s to read over adb, before every send.
- **History since the last read.**
  - Every read is `get_history` `since` the last read's mark (this run's, else the store's). The bridge sends only what pi appended; a chat nothing changed in costs no messages.
  - The answer's messages are appended to the last read's `wireCount` wire messages, or replace them when `from` is 0.
  - After each run settles, the backend reads that run's messages and pi's state in the background and saves the chat, so the next launch opens it as it stands. `whenSaved()` resolves once that background work is done.
- **The store.** `ChatBackendOptions.store` is the phone's `LocalStore`; the default is a `MemoryStore`. `ChatStore` keeps:
  - each chat's wire messages, model, title, effort and `StoredMark` (the bridge's mark, plus `wireCount`, how many of the stored messages it covers);
  - each chat's search text (user and assistant text only);
  - the chat list and the workspaces.

  Its records carry a format version. A record of another version or shape reads as absent, and the chat is read from the bridge again. It keeps the 100 most recently saved chats and saves one chat at a time. The app's IndexedDB adapter is `apps/android/assets/local-store.js`.

- **Disconnects.** Any non-open state drops recordings, open messages, kept histories (remembered as last known, for the next stream's first snapshot) and liveness, and ends every live attach with false; an attach still reading retries once the connection opens. Calls wait for the connection (`connectTimeoutMs`, default 15 s); a terminal state rejects them with `NotConnectedError`.
- **Boot.** `waitForWorkspaces()` is `workspaces()` that waits out any outage however long it lasts, retrying each time a wait times out or the connection drops; it rejects only once the connection has ended for good (unpaired, incompatible, closed). PiChat's boot awaits it, so an app started while the laptop is unreachable finishes booting when the laptop comes back.

## Tests

The specs run compiled, under `node --test`, in two tiers (`test/unit/` and `test/contract/`; RUNBOOK.md, "The compile stage"). The unit tier stays in process, with no bridge and no pi, up to two files at a time; the contract tier starts a real bridge and the pinned pi, one file at a time.

The contract specs run against a **real bridge** with the pinned pi and the scripted model (`test/support/test-bridge.ts`, built on `@pirc/bridge/test-support`). **One bridge per file (#68):** `before` starts it and `after` disposes it, and `TestBridge.reset(script)` between cases closes every session (its pi child with it), forgets the sessions pi stored, revokes every pairing, arms the model with the next case's script, and starts the server listening again when a case left it stopped, so each case meets a clean bridge without a new process tree. The one case that needs a different server (TLS) has its own file. Fake WebSocket servers stand in only where the bridge cannot misbehave on purpose: a wrong protocol version, no answer, a dropped connection mid-request, or a malformed result. `PIRC_TEST_BRIDGE_LOG=1` copies the bridge's log lines to stderr, to count boots (`bridge listening`) or to follow a case.

| File                                   | What it proves                                                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/unit/chat-store.test.ts`         | Saved chats read back across restarts, eviction, foreign formats, text search with snippets, lists                                                    |
| `test/unit/pichat-wire.test.ts`        | pi-serve's own mapping specs, ported: messages, events, thinking timer, model info, usage                                                             |
| `test/unit/transcript.test.ts`         | Messages → rows; streaming text, thinking, tool calls, mid-reply join, errors, queue, malformed input                                                 |
| `test/unit/pairing-link.test.ts`       | Invalid links, an unreachable bridge, a non-bridge answer, and the HTTP base of a `ws://` or `wss://` bridge URL; in-process sockets only             |
| `test/contract/bridge-client.test.ts`  | States, typed results, refusals, not connected, reconnect after restart, revoke, unknown secret, retry delays, incompatible, timeout, lost, malformed |
| `test/contract/pairing.test.ts`        | Link → working secret, distinct secrets, reused code                                                                                                  |
| `test/contract/pairing-tls.test.ts`    | A `wss://` link pairing over `https://` with a TLS bridge, then connecting over `wss://`                                                              |
| `test/contract/chat-backend.test.ts`   | Lists, create/open, replay equals pi's record, steering, abort, mid-reply join by another phone, drop and reattach, signal abort, stored resume       |
| `test/contract/local-history.test.ts`  | Relaunch with the laptop down opens from the store; reopen sends nothing; only another phone's turn is sent; stale mark; offline lists and search     |
| `test/contract/session-mirror.test.ts` | Prompt and tool runs equal pi's record (with and without refresh), reconnect resync, resume stored, closed elsewhere, missing session                 |
