# pitalk toolchain hub. Standards: AGENTS.md. Plan: PLAN.md. Run `just` to list recipes.

set shell := ["/data/data/com.termux/files/usr/bin/bash", "-cu"]

junit-jar := 'tools/java/junit-platform-console-standalone-1.11.4.jar'
gjf-jar := 'tools/java/google-java-format-1.23.0-all-deps.jar'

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
    javac -Xlint:all -Werror -cp {{junit-jar}} -d build/java/test-classes java/test/pitalk/*.java
    java -jar {{junit-jar}} execute --class-path build/java/test-classes --scan-class-path

check: fmt-check typecheck test test-java

# Screenshot a server page with a phone-sized viewport into build/shots/.
# Usage: just shot [path] — the server must be running on 127.0.0.1:7777.
shot path='/':
    #!/usr/bin/env bash
    set -euo pipefail
    name=$(printf '%s' '{{path}}' | tr '/' '_')
    mkdir -p build/shots
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/${name}.png" \
        --window-size 412,915 "http://127.0.0.1:7777{{path}}"
    ls -la "build/shots/${name}.png"

# Boot pi-serve in the foreground (Ctrl-C to stop).
serve:
    node src/main.mjs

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
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/chat-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/chat.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/home-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/home.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/drawer-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/drawer.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/browser-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/browser.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/menu-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/menu.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/photos-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/photos.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/models-fixture.png" \
        --window-size 412,915 "http://127.0.0.1:8899/tools/visual/models.html" 2>/dev/null
    firefox --headless --no-remote --profile "$(mktemp -d)" --screenshot "$PWD/build/shots/product-home.png" \
        --window-size 412,915 "http://127.0.0.1:7777/" 2>/dev/null
    node tools/visual/ui-smoke.mjs
    ls -la build/shots/
