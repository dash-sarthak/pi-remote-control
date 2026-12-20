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
| `vendor/`       | vendored data the server reads (Bypass Paywalls Clean rules)  |
| `build/`        | all build output (gitignored)                                 |

## Install the dependencies (Termux)

```sh
pkg update
pkg install nodejs-lts just git curl unzip   # server, task runner, fetchers
pkg install openjdk-21 aapt aapt2 apksigner  # APK build: javac, zipalign, aapt2, apksigner
pkg install x11-repo && pkg install firefox  # optional: screenshots for `just visual`
```

`nodejs-lts` brings `npm`. `aapt` provides `zipalign`. The pinned
jars (D8, android.jar, JUnit, google-java-format) and web fonts are not Termux
packages: `just setup` downloads them and checks their sha256 hashes.

Also needed:

- **pi**, installed and signed in to your model provider under `~/.pi/agent`
  (see the [pi docs](https://github.com/earendil-works/pi)).
- **Termux:Boot** (optional, from the same store as Termux) to start the
  server when the phone boots; `just lifecycle` installs the boot script.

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

## Credits

PiChat is Sarthak Dash's project, heavily co-authored by AI: Claude
(Anthropic, through Claude Code) and GLM (Z.ai, through pi, often from inside
PiChat itself) wrote much of the code, specs and docs, under Sarthak's
direction. Commits are credited to Sarthak alone; this note is where the AIs
get theirs.

Bundled fonts (Inter, JetBrains Mono) are under the SIL Open Font License;
see `public/vendor/fonts/*-OFL.txt`.
