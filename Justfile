# pitalk toolchain hub. Standards: AGENTS.md. Plan: PLAN.md. Run `just` to list recipes.

set shell := ["/data/data/com.termux/files/usr/bin/bash", "-cu"]

junit-jar := 'tools/java/junit-platform-console-standalone-1.11.4.jar'
gjf-jar := 'tools/java/google-java-format-1.23.0-all-deps.jar'

default:
    @just --list

setup:
    npm ci --no-fund --no-audit
    bash tools/fetch-java-tools.sh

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
    firefox --headless --no-remote --screenshot "$PWD/build/shots/${name}.png" \
        --window-size 412,915 "http://127.0.0.1:7777{{path}}"
    ls -la "build/shots/${name}.png"
