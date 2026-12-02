# pitalk toolchain hub. Standards: AGENTS.md. Plan: PLAN.md. Run `just` to list recipes.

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
    javac -Xlint:all -Werror -cp {{junit-jar}}:{{android-jar}} -d build/java/test-classes java/src/pitalk/*.java java/test/pitalk/*.java
    java -jar {{junit-jar}} execute --class-path build/java/test-classes --scan-class-path

check: fmt-check typecheck test test-java apk

# Build and sign the shell APK into build/apk/pitalk.apk (no Gradle).
apk:
    bash tools/build-apk.sh

# Install the built APK over adb (pair wireless debugging first).
install-apk:
    adb install -r build/apk/pitalk.apk

# Screenshot a server page with a phone-sized viewport into build/shots/.
# Usage: just shot [path] — the server must be running on 127.0.0.1:7777.
shot path='/':
    #!/usr/bin/env bash
    set -euo pipefail
    name=$(printf '%s' '{{path}}' | tr '/' '_')
    mkdir -p build/shots
    node tools/visual/ff-shot.mjs "http://127.0.0.1:7777{{path}}" "$PWD/build/shots/${name}.png"
    ls -la "build/shots/${name}.png"

# Boot pi-serve in the foreground (Ctrl-C to stop). Holds a wake lock so
# Android cannot reap the server while it sits in the background.
serve:
    #!/usr/bin/env bash
    set -euo pipefail
    termux-wake-lock
    trap 'termux-wake-unlock' EXIT
    node src/main.mjs

# Restart pi-serve in the background, fully detached from this shell's
# stdin: a long-lived server that inherits stdin keeps its caller's pipe
# open, which makes any scripted restart hang until timeout. Waits for the
# health endpoint, reports the log on failure. Use this everywhere instead
# of hand-rolled kill/nohup.
restart:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p build
    old=$(ps aux | grep '[n]ode src/main.mjs' | awk '{print $2}')
    if [ -n "$old" ]; then
        kill $old 2>/dev/null || true
        sleep 1
    fi
    termux-wake-lock
    nohup node src/main.mjs > build/serve.log 2>&1 < /dev/null &
    disown
    for _i in $(seq 1 40); do
        if node -e "fetch('http://127.0.0.1:7777/api/workspaces').then(() => process.exit(0), () => process.exit(1))" 2>/dev/null; then
            echo "pi-serve up (pid $(pgrep -f 'node src/main.mjs' | head -1)); log: build/serve.log"
            exit 0
        fi
        sleep 0.5
    done
    echo "pi-serve did not come up within 20s; last log lines:" >&2
    tail -5 build/serve.log >&2
    exit 1

# Serve the repo tree for visual fixtures on 127.0.0.1:8899 (foreground).
visual-serve:
    node tools/visual/serve.mjs

# Shoot fixture views and run the live UI smoke. Self-contained: starts
# pi-serve and the fixture server itself, tears both down on exit.
visual:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p build/shots
    node tools/visual/serve.mjs & FSERV=$!
    if curl -sf -o /dev/null "http://127.0.0.1:7777/api/workspaces"; then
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
            if node -e "fetch('http://127.0.0.1:$1/').then(() => process.exit(0), () => process.exit(1))" 2>/dev/null; then return 0; fi
            sleep 0.25
        done
        echo "server on port $1 never came up" >&2; return 1
    }
    wait_for 8899
    wait_for 7777
    for view in chat home drawer browser menu photos models message-menu delete-confirm select search search-recents search-held search-picking search-pick-confirm thought usage drawer-more; do
        node tools/visual/ff-shot.mjs "http://127.0.0.1:8899/tools/visual/${view}.html" \
            "$PWD/build/shots/${view}-fixture.png" 2>/dev/null
    done
    node tools/visual/ff-shot.mjs "http://127.0.0.1:7777/" "$PWD/build/shots/product-home.png" 2>/dev/null
    node tools/visual/ui-smoke.mjs
    ls -la build/shots/
