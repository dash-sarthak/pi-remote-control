# apps/android

The phone app's native shell: a full-screen WebView whose UI lives in the APK assets as plain ES
modules, with small Java bridges for the device boundaries. Built **without Gradle** —
`javac → D8 → aapt2 → zipalign → apksigner` (decision 2026-12-19, [PLAN.md](../../PLAN.md)),
following PiChat's proven pipeline. No Android Studio, no Metro, no Gradle daemon.

## Status: the client stack runs in the shell

The spike proved the toolchain; the glue slice ported PiChat's device boundaries with JVM specs: system bar insets as css variables, keyboard-height settling, haptics mapping, and the pairing secret at rest (AES/GCM under an Android Keystore key). The client slice put `@pirc/client` inside the WebView: the shell serves its assets over a loopback HTTP server (`AssetServer`, JVM-spec'd with real sockets), so the page runs as real ES modules on a stable origin, and a browser platform adapter (WebSocket/fetch globals, `crypto.getRandomValues`, the secret through the glue) satisfies `@pirc/client`'s injected platform. The bridge accepts the upgrade secret in the URL query and answers `/pair` with CORS for this origin. 25 Java specs run on the JVM, no device; the Keystore path and the whole page are exercised on the phone by `verify-on-device`.

## Layout

| Path                          | Contents                                                               |
| ----------------------------- | ---------------------------------------------------------------------- |
| `AndroidManifest.xml`         | `minSdk 26`, `targetSdk 34`, one activity, `INTERNET`+`VIBRATE`        |
| `java/src/dev/pirc/shell/`    | The activity, asset server, insets/keyboard/haptics glue, secret store |
| `java/test/dev/pirc/shell/`   | JVM specs for the pure logic (JUnit console runner)                    |
| `assets/`                     | The app's UI: the page, its modules, and the built `pirc/` client      |
| `tools/fetch-tools.sh`        | Downloads pinned JDK, build-tools, android.jar, r8, JUnit              |
| `tools/run-specs.sh`          | Compiles and runs the JVM specs                                        |
| `tools/build-client.sh`       | Compiles `@pirc/protocol` + `@pirc/client` to browser ES modules       |
| `tools/build-apk.sh`          | Builds and signs `build/apk/shell.apk`                                 |
| `scripts/verify-on-device.sh` | Installs, launches, asserts the markers, screenshots                   |

Every downloaded artifact is pinned by sha256 (`tools/fetch-tools.sh`); the android.jar, r8 and
JUnit pins match PiChat's proven set, the JDK and build-tools pins match the vendors' published
hashes. Downloads and extracts are gitignored. (`setup` is avoided as a script name: it collides
with pnpm's built-in `pnpm setup` command.)

## Use

```sh
pnpm --filter android fetch-tools      # fetch and verify the pinned tools (once)
pnpm --filter android spec             # run the JVM specs (no device needed)
pnpm --filter android apk              # build and sign build/apk/shell.apk
pnpm --filter android verify-on-device # install + launch + assert on the attached phone
```

The signing key `.keystore` is created on the first `apk` and never committed; keep a backup — a
new key means uninstalling the app first.

## Open design points (settled in their slices)

- **Capability tokens for the bridge.** Android injects the bridge into every frame, so the real
  UI must claim a per-page token before calling it (PiChat's `ShellCapability`); adopt it when the
  app page exists (pairing slice).
- **Cleartext.** The manifest permits cleartext (`usesCleartextTraffic`): the page's origin is
  loopback, and the bridge rides the tailnet (PLAN.md, Binding). A stricter model — TLS with a
  pinned key like PiChat's — is a Phase 7 security-review question, not a shell detail.
- **CI.** `fetch-tools`, `spec` and `apk` are not turbo tasks yet (no `build`/`test` script
  names), so `pnpm verify`/`pnpm build` skip this workspace; CI wiring (JDK, tool fetch, specs,
  APK build) lands with the parity work.
- **Java formatting.** PiChat pins google-java-format; adopt it when the first real glue slice
  lands, if the repo wants a gate for `.java` files.
