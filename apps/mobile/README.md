# mobile

The phone app (Expo SDK 58, expo-router, React Native 0.88; Android and iOS only). Project docs live at the repository root: [README](../../README.md), [PLAN](../../PLAN.md), [RUNBOOK](../../RUNBOOK.md). Trying it on a phone is in RUNBOOK.md, "Try the app on your phone".

Everything that crosses the network goes through [`@pirc/client`](../../packages/client/README.md). The app never opens sockets or calls the bridge directly (AGENTS.md).

## Structure

| Path                                   | Responsibility                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/_layout.tsx`                  | Root layout: `AppShell` with the real phone (`nativePlatform`)                                                                  |
| `src/app-shell.tsx`                    | `AppShell`: platform context, `ConnectionProvider`, the screen stack, and the connection banner                                 |
| `src/platform/platform.ts`             | `AppPlatform`: everything taken from the device (socket, fetch, randomness, name, storage, scanner)                             |
| `src/platform/native.ts`               | The real phone: React Native WebSocket with headers, `expo-crypto`, `expo-device`, secure storage, camera                       |
| `src/platform/pairing-storage.ts`      | `PairingStorage`; `secureStorePairingStorage` keeps `{ bridgeUrl, secret, clientId }` under `pirc.pairing`                      |
| `src/state/connection.tsx`             | `ConnectionProvider`, `useConnection` (`loading`, `unpaired`, or `paired` with the client and state), `useWhenOpen`             |
| `src/app/pair.tsx`                     | Pairing: QR scanner or pasted link, with a message for every `PairingError` code                                                |
| `src/app/index.tsx`                    | Projects (`list_projects`); sends an unpaired phone to `/pair`                                                                  |
| `src/app/project.tsx`                  | A project's sessions (`list_sessions`, newest first, live ones badged "Running"), and "New session"                             |
| `src/app/session.tsx`                  | One session through a `SessionMirror`: the transcript as markdown bubbles and tool cards, with a steer/queue composer and abort |
| `src/components/composer.tsx`          | The chat composer: message box and send; while pi runs, Steer/Queue chips and Stop                                              |
| `src/components/markdown.tsx`          | `MarkdownBubble`: assistant text as markdown with Prism-highlighted fenced code, styled from tokens                             |
| `src/components/tool-card.tsx`         | `ToolCard`: one tool call — name, queued/running/done/failed, arguments, output                                                 |
| `src/components/connection-banner.tsx` | Connecting, unreachable (retrying), unpaired ("Pair again"), or incompatible                                                    |
| `src/components/qr-scanner.tsx`        | `expo-camera` QR scanner, behind a camera-permission prompt                                                                     |
| `src/components/ui.tsx`                | Screen, title, body, button, list row, and loading primitives, from `theme/tokens.ts` only                                      |

## Behaviour

- **Launch.** A stored pairing is read from secure storage. With none, the app opens `/pair`. With one, it connects and shows the projects.
- **Pairing.** It succeeds through either the camera or a pasted link. The secret is stored, and the app goes to the projects. A failed pairing keeps the person on `/pair` with a message saying what to do next.
- **Lists.** Lists load whenever the connection (re)opens, so they refresh by themselves after the laptop was unreachable.
- **The banner.** It shows on every screen while the connection is not open:
  - "Connecting to your laptop…" on the first attempt;
  - "Can't reach your laptop. Retrying…" while it retries;
  - "This phone is no longer paired with your laptop." with **Pair again**, which forgets the pairing and opens `/pair`;
  - a version-mismatch notice.
- **Sessions.** Opening a session starts a `SessionMirror`: it resumes the session, loads it, follows live events, and resyncs after reconnects. The mirror is built without side effects, started when the connection is open, and disposed on unmount. `useSyncExternalStore` re-renders on each change through `mirror.version`.
- **The chat.** Assistant replies render as markdown; fenced code is highlighted by the library's built-in Prism (`@ronradtke/react-native-markdown-display`) while the scheme's tokens colour everything around it. While a reply streams, unclosed markdown is sealed mid-stream and a cursor shows on the last text block. Tool calls render as `ToolCard`s that follow queued → running → done/failed, with the arguments and the output. Sent messages bubble on the right; steered and queued messages show as notices until pi picks them up.
- **Sending.** The composer sends prompts through the mirror. While pi runs, it offers **Steer** (into the running turn) and **Queue** (a follow-up after it), plus **Stop**, which aborts; when the run settles the controls return. A stopped session disables the composer.

## Build and bundling

- `pnpm --filter mobile build` runs `expo export --platform android` into `.expo/bundle-check` (gitignored). It proves the whole app bundles without a phone; CI runs it as part of `pnpm build`.
- `metro.config.js` maps a relative `./name.js` import to `./name.ts`. The workspace packages use `.js` import paths, as Node and `tsc` require, and Metro does not map them.
- Plain `ws://` and `http://` to the bridge work in Expo Go. A standalone build will need cleartext traffic allowed for Tailscale addresses (not built yet).

## Tests

`pnpm --filter mobile test` runs jest (`jest-expo`, React Native Testing Library 14, and `expo-router/testing-library`).

- **Real code under test.** `test/app.test.tsx` renders the **real screens with real navigation** (`renderRouter`) and the **real `@pirc/client`**.
- **What is faked.** Only the device boundaries, through `AppPlatform`:
  - the network: `FakeBridge` (`test/support/fake-bridge.ts`), an in-memory bridge that speaks `@pirc/protocol`, including pairing, auth, revocation, going offline, and pi's side of a session: `get_state`/`get_messages`, prompts answered like pi (the user message recorded, `agent_start` following), mid-run prompts answered with a `queue_update`, aborts settling, and live events for streamed replies and tool executions;
  - the camera: a pressable "Fake camera" that scans queued text;
  - secure storage: `MemoryPairingStorage`.

  The client's network behaviour against the real bridge is tested in `packages/client`.

- **RNTL 14 is async.** `render`, `fireEvent`, and the other core APIs return promises: always `await fireEvent…`. An un-awaited event lands after the next query and leaks into later tests.
- **Fake timers.** `renderRouter` switches on jest's fake timers. `findBy…` and `waitFor` advance them, but a bare `setTimeout` sleep in a test never resolves.
- **TypeScript 6** includes no `@types` packages by default, so `tsconfig.json` names `jest`. `test/support/expo-router-matchers.d.ts` types `toHavePathname`.

| Test file           | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/app.test.tsx` | First launch opens pairing. Scanning or pasting pairs and stores the secret. Bad, used, or unreachable codes explain themselves. A stored pairing skips pairing. Sessions are listed newest first with live ones badged. New session opens. A stored session resumes with its messages. Assistant markdown renders formatted with highlighted code. Sending starts a run and bubbles the message. Replies stream under a cursor and settle without it. Tool calls show a card with name, progress, and output. While pi runs, prompts go as steer or follow-up, and Stop aborts. The offline banner comes and goes. Revocation leads to "Pair again" and pairing |

## Dependencies of note

- `@ronradtke/react-native-markdown-display` (exact pin): markdown parsing (markdown-it), Prism code highlighting (prism-react-renderer), and a streaming mode that seals unclosed markdown. Chosen over hand-rolling a parser (owner decision, PLAN.md, 2026-12-18). Jest must transform it (`transformIgnorePatterns` in `package.json`) because it ships JSX in `dist`; the copy button's icon font is only used with `onCopyCode`, which the app does not pass, so nothing beyond Expo Go's bundled fonts is needed.
