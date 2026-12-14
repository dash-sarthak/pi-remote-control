# pichat toolchain hub. Standards: AGENTS.md. Plan: PLAN.md. Run `just` to list recipes.

set shell := ["/data/data/com.termux/files/usr/bin/bash", "-cu"]

junit-jar := 'tools/java/junit-platform-console-standalone-1.11.4.jar'
gjf-jar := 'tools/java/google-java-format-1.23.0-all-deps.jar'
android-jar := 'tools/java/android-34.jar'
r8-jar := 'tools/java/r8-9.5.34.jar'

default:
    @just --list

setup:
    npm ci --no-fund --no-audit
    bash tools/fetch-java-tools.sh
    bash tools/fetch-fonts.sh
    bash tools/fetch-artifact-vendor.sh
    just native

audit:
    npm audit

typecheck:
    npx tsc -p tsconfig.json

fmt:
    npx prettier --write .
    java -jar {{gjf-jar}} --replace $(find java -name '*.java')

fmt-check:
    npx prettier --check .
    java -jar {{gjf-jar}} --dry-run --set-exit-if-changed $(find java -name '*.java')

test:
    node --test

test-java:
    set -euo pipefail
    mkdir -p build/java/test-classes
    javac -Xlint:all -Werror -cp {{junit-jar}}:{{android-jar}} -d build/java/test-classes java/src/pichat/*.java java/test/pichat/*.java
    java -jar {{junit-jar}} execute --class-path build/java/test-classes --scan-class-path

check: fmt-check typecheck native test test-java apk

# Build pi-serve's seal (native/nodump.c): the N-API addon that makes the
# server non-dumpable. napi symbols resolve against node at load time.
native:
    mkdir -p build/native
    clang -O2 -Wall -Werror -shared -fPIC -I"$PREFIX/include/node" -Wl,--unresolved-symbols=ignore-all -o build/native/nodump.node native/nodump.c

# Build and sign the shell APK into build/apk/pichat.apk (no Gradle).
apk:
    bash tools/build-apk.sh

# Install the built APK over adb (pair wireless debugging first).
install-apk:
    adb install -r build/apk/pichat.apk

# Screenshot a server page with a phone-sized viewport into build/shots/.
# Usage: just shot [path] — the server must be running on https://127.0.0.1:7777.
shot path='/':
    #!/usr/bin/env bash
    set -euo pipefail
    name=$(printf '%s' '{{path}}' | tr '/' '_')
    mkdir -p build/shots
    node tools/visual/ff-shot.mjs "https://127.0.0.1:7777{{path}}" "$PWD/build/shots/${name}.png"
    ls -la "build/shots/${name}.png"

# Boot pi-serve in the foreground (Ctrl-C to stop). Holds a wake lock so
# Android cannot reap the server while it sits in the background.
serve:
    #!/usr/bin/env bash
    set -euo pipefail
    termux-wake-lock
    trap 'termux-wake-unlock' EXIT
    node src/main.mjs

# Restart pi-serve in the background under the supervisor, fully detached
# from this shell's stdin: a long-lived server that inherits stdin keeps its
# caller's pipe open, which makes any scripted restart hang until timeout.
# Stops the supervisor first so it cannot resurrect the server mid-restart,
# then starts it again detached; the supervisor owns the server from here on.
# Waits for the health endpoint, reports the logs on failure.
restart:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p build
    just native
    export NODE_EXTRA_CA_CERTS="$HOME/.pichat/identity/cert.pem"
    pkill -f '^bash .*tools/pi-serve-daemon' 2>/dev/null || true
    old=$(bash tools/pi-serve-pid || true)
    if [ -n "$old" ]; then
        kill $old 2>/dev/null || true
        sleep 1
    fi
    # a server from before the seal is still visible to pgrep
    pkill -f '^node src/main[.]mjs' 2>/dev/null && sleep 1 || true
    termux-wake-lock
    for i in 4 3 2 1; do [ -f build/daemon.log.$i ] && mv -f build/daemon.log.$i build/daemon.log.$((i + 1)); done || true
    [ -f build/daemon.log ] && mv -f build/daemon.log build/daemon.log.1 || true
    setsid nohup bash tools/pi-serve-daemon > build/daemon.log 2>&1 < /dev/null &
    for _i in $(seq 1 40); do
        if node -e "fetch('https://127.0.0.1:7777/').then(() => process.exit(0), () => process.exit(1))" 2>/dev/null; then
            echo "pi-serve up (pid $(bash tools/pi-serve-pid || echo '?'), supervisor $(pgrep -f '^bash .*tools/pi-serve-daemon' | head -1)); logs: build/daemon.log build/serve.log"
            exit 0
        fi
        sleep 0.5
    done
    echo "pi-serve did not come up within 20s; last log lines:" >&2
    tail -5 build/serve.log >&2
    tail -5 build/daemon.log >&2
    exit 1

# Install the always-on lifecycle: the boot script for Termux:Boot and the
# shell helpers in ~/.bashrc. Idempotent; safe to re-run after edits. Never
# restarts the server — the supervisor only starts pi-serve when it is down.
lifecycle:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p ~/.termux/boot
    install -m 700 tools/start-pichat ~/.termux/boot/start-pichat
    touch ~/.bashrc
    grep -qF 'pichat/tools/pi-serve-helpers.sh' ~/.bashrc || \
        printf '\n# pichat server helpers (see projects/pichat/tools/pi-serve-helpers.sh)\n[ -f "$HOME/projects/pichat/tools/pi-serve-helpers.sh" ] && . "$HOME/projects/pichat/tools/pi-serve-helpers.sh"\n' >> ~/.bashrc
    echo "boot: ~/.termux/boot/start-pichat; helpers: ~/.bashrc sources tools/pi-serve-helpers.sh"

# Edit-tool success rate and token usage per tool version, from every pi
# session log (trashed chats included). Read-only.
edit-stats:
    node src/edit-stats-cli.mjs

# Serve the repo tree for visual fixtures on 127.0.0.1:8899 (foreground).
visual-serve:
    node tools/visual/serve.mjs

# Shoot fixture views and run the live UI smoke. Self-contained: starts
# pi-serve and the fixture server itself, tears both down on exit.
visual:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p build/shots
    export NODE_EXTRA_CA_CERTS="$HOME/.pichat/identity/cert.pem"
    node tools/visual/serve.mjs & FSERV=$!
    if curl -sf -o /dev/null --cacert "$NODE_EXTRA_CA_CERTS" "https://127.0.0.1:7777/"; then
        PSERV=''
    else
        node src/main.mjs & PSERV=$!
    fi
    cleanup() {
        [ -n "$PSERV" ] && kill $PSERV 2>/dev/null || true
        kill $FSERV 2>/dev/null || true
    }
    trap cleanup EXIT
    wait_for() {
        for _i in $(seq 1 40); do
            if node -e "fetch('$1/').then(() => process.exit(0), () => process.exit(1))" 2>/dev/null; then return 0; fi
            sleep 0.25
        done
        echo "server at $1 never came up" >&2; return 1
    }
    wait_for http://127.0.0.1:8899
    wait_for https://127.0.0.1:7777
    for view in chat queued jump home drawer browser menu photos documents preview screenshot models delete-confirm select search search-recents search-held search-picking search-pick-confirm thought edit usage artifact drawer-more drawer-expanded drawer-expanded-end trash trash-restore trash-picking stream pair pair-wrong; do
        node tools/visual/ff-shot.mjs "http://127.0.0.1:8899/tools/visual/${view}.html?fast" \
            "$PWD/build/shots/${view}-fixture.png" 2>/dev/null
    done
    node tools/visual/ff-shot.mjs "https://127.0.0.1:7777/" "$PWD/build/shots/product-home.png" 2>/dev/null
    node tools/visual/ui-smoke.mjs
    ls -la build/shots/
