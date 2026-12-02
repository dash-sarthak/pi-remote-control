# PiChat

A phone app for [pi](https://github.com/earendil-works/pi) running on the
same Android phone. A small Node server (`pi-serve`) hosts pi sessions inside
Termux and streams them over HTTP + SSE on `127.0.0.1:7777`. A Gradle-free
WebView APK renders the chat UI from that server.

```
PiChat APK (WebView)  ──HTTP + SSE, loopback──▶  pi-serve (Node, pi SDK, Termux)  ──▶  model
```

Everything builds and runs on the phone: no desktop, no cloud bridge.

## Layout

| Path            | Contents                                                      |
| --------------- | ------------------------------------------------------------- |
| `src/`          | pi-serve server, `.mjs`, zero runtime dependencies            |
| `public/`       | web UI, vanilla ES modules, no bundler                        |
| `test/`         | `node:test` specs (`*.test.mjs`)                              |
| `java/`         | APK shell glue (WebView, insets, haptics) and its JUnit specs |
| `tools/`        | build, font and jar fetchers, server supervisor, boot script  |
| `tools/visual/` | UI fixtures rendered to screenshots by `just visual`          |
| `build/`        | all build output (gitignored)                                 |

## Requirements

Termux with `node`, `just`, OpenJDK 21 (`javac`, `java`, `keytool`), and the
Android build tools (`aapt2`, `zipalign`, `apksigner`). pi must be installed
and signed in under `~/.pi/agent`. Termux:Boot is optional, for starting the
server at boot.

## Use

```sh
just setup        # npm ci (frozen lockfile), then the pinned jars and fonts
just serve        # run pi-serve in the foreground
just restart      # (re)start pi-serve detached, under the supervisor
just lifecycle    # install the Termux:Boot script and shell helpers
just apk          # build and sign build/apk/pichat.apk
just check        # every gate: format, typecheck, specs, Java specs, APK
just visual       # render the UI fixtures to build/shots/
```

The signing key (`.keystore`) is created on the first `just apk` and is never
committed. Keep a backup: a new key means uninstalling the app first.

## Docs

- [AGENTS.md](AGENTS.md): the binding engineering standard (TDD with BDD
  specs, `just check` green before every commit, supply-chain rules).
- [PLAN.md](PLAN.md): architecture, milestones, risks.
- [STATE.md](STATE.md): where the project stands, decisions, gotchas, next steps.

Bundled fonts (Inter, JetBrains Mono) are under the SIL Open Font License;
see `public/vendor/fonts/*-OFL.txt`.
