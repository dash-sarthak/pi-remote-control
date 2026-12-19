# apps/android

The phone app's native shell: a full-screen WebView whose UI lives in the APK assets as plain ES
modules, with small Java bridges for the device boundaries. Built **without Gradle** —
`javac → D8 → aapt2 → zipalign → apksigner` (decision 2026-12-19, [PLAN.md](../../PLAN.md)),
following PiChat's proven pipeline. No Android Studio, no Metro, no Gradle daemon.

## Status: spike

Proves the toolchain and the JavaScript-to-Java path. The page calls `shellBridge.ready(...)` on
boot, and the shell logs a `pirc` marker to logcat; `verify-on-device` asserts it on a real phone.

## Layout

| Path                          | Contents                                                         |
| ----------------------------- | ---------------------------------------------------------------- |
| `AndroidManifest.xml`         | `minSdk 26`, `targetSdk 34`, one activity, `INTERNET` only       |
| `java/src/dev/pirc/shell/`    | The shell activity and its bridges (JUnit specs alongside, soon) |
| `assets/`                     | The app's UI, loaded from `file:///android_asset/`               |
| `tools/fetch-tools.sh`        | Downloads pinned JDK, build-tools, android.jar, r8, JUnit        |
| `tools/build-apk.sh`          | Builds and signs `build/apk/shell.apk`                           |
| `scripts/verify-on-device.sh` | Installs, launches, asserts the ready marker, screenshots        |

Every downloaded artifact is pinned by sha256 (`tools/fetch-tools.sh`); the android.jar, r8 and
JUnit pins match PiChat's proven set, the JDK and build-tools pins match the vendors' published
hashes. Downloads and extracts are gitignored. (`setup` is avoided as a script name: it collides
with pnpm's built-in `pnpm setup` command.)

## Use

```sh
pnpm --filter android fetch-tools      # fetch and verify the pinned tools (once)
pnpm --filter android apk              # build and sign build/apk/shell.apk
pnpm --filter android verify-on-device # install + launch + assert on the attached phone
```

The signing key `.keystore` is created on the first `apk` and never committed; keep a backup — a
new key means uninstalling the app first.

## Open design points (settled in their slices)

- **How the WebView loads ES modules.** `file://` origins restrict module scripts; the options are
  an embedded loopback server serving the assets (PiChat-style, zero dependencies) or
  WebViewAssetLoader (needs androidx AARs). Until then the spike page uses a classic script.
- **CI.** `fetch-tools` and `apk` are not turbo tasks yet (no `build`/`test` script names), so
  `pnpm verify`/`pnpm build` skip this workspace; CI wiring (JDK, tool fetch, APK build) lands with
  the parity work.
- **Java formatting.** PiChat pins google-java-format; adopt it when the first real glue slice
  lands, if the repo wants a gate for `.java` files.
