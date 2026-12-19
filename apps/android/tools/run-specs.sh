#!/usr/bin/env bash
# Runs the Java specs on the JVM, no device: the shell's pure glue logic.
# The android.jar is a compile-time and constant-only classpath; no android.*
# call executes here, which is what keeps the specs deterministic and fast.
set -euo pipefail
cd "$(dirname "$0")/.."

jdk_bin=tools/jdk/bin
[[ -x $jdk_bin/javac ]] || {
  echo "missing the pinned JDK; run: pnpm --filter android fetch-tools" >&2
  exit 1
}
junit=tools/java/junit-platform-console-standalone-1.11.4.jar
android_jar=tools/java/android-34.jar
[[ -s $junit && -s $android_jar ]] || {
  echo "missing jars; run: pnpm --filter android fetch-tools" >&2
  exit 1
}

out=build/spec
rm -rf "$out"
mkdir -p "$out/classes"
mapfile -t sources < <(find java/src java/test -name '*.java')
"$jdk_bin/javac" -Xlint:all -Werror -cp "$junit:$android_jar" -d "$out/classes" "${sources[@]}"
"$jdk_bin/java" -jar "$junit" execute --class-path "$out/classes" --scan-class-path
