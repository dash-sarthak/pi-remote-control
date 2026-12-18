# pichat

pi + GLM remote control for this phone. Architecture, milestones and risks: [PLAN.md](PLAN.md).
This file is the binding engineering standard. Pi auto-loads it for every session in this repo.

## Prime directive

Quality is enforced by machine, not by review. `just check` runs every gate
(format → typecheck → tests → Java tests) and must pass before any
commit. If a gate is red, the change is not done.

## How code is written

- **Test first.** Every behavior starts as a failing BDD spec. Watch it fail,
  then write the minimum implementation that turns it green, then refactor.
- **BDD names.** Spec names are sentences a person can read:
  - JS: `describe("session registry", () => { it("resumes the most recent session for a cwd", ...) })`
  - Java: `@DisplayName("resumes the most recent session for a cwd")` on snake_case methods
- **Agent-first code.** Write for a reader that infers context: precise names,
  small pure functions, types as contracts. Do not narrate the code.
- **Docstrings over comments.** JSDoc/Javadoc state contracts: params, returns,
  throws, invariants. Comments are allowed only for genuinely esoteric code,
  which should be avoided in the first place. Never write banner or separator
  comments (`// --- x ---`), section headers, or comments that restate code.
- **Settle what can be settled once.** When a value can only take a small,
  known set of states (a fixed-height header, a layout constant, a lookup
  table), derive it once — at design time as a CSS/JS constant, or once at
  startup and cached — instead of measuring or recomputing it at runtime.
  Observers, polling and per-frame work are for values that genuinely vary
  without bound; reaching for one needs that reason stated in its
  docstring.
- **Formatting.** Spaces only, 2-space indent, in every language. Tools own the
  format: prettier for JS/HTML/CSS/JSON/MD, google-java-format for Java. Never
  hand-align; run `just fmt` and accept the output.

## File edits

- **One standard edit tool, one shape.** Every agent changes files only
  through `edit` (pi extension in `src/edit-tool.mjs`, loaded by pi-serve
  into every session — chats, project chats, and later sub-agents). It
  takes four flat strings: `path` + `oldText` + `newText` replaces the
  one place oldText matches (`''` deletes); `path` + `content` writes a
  whole file, new or existing. One change per call — several changes
  are several edit calls in the same response (one turn); to insert, put a
  nearby line in oldText and that line plus the new lines in newText.
  Keep it flat: nested arguments are where GLM's calls broke, and
  multi-change batches failed about three times as often (logs).
  Broken calls are answered with the right call filled in for that
  path (and more firmly when they repeat); `newText` alone creates a
  missing file. After two responses in a row that only edited files,
  the result tips the model to group its edits — every response
  re-sends the whole chat.
- **Text is the anchor.** A change applies wherever oldText uniquely
  matches the file as it is now — no read-first or staleness refusals.
  Whitespace, indentation, line breaks and trailing commas a formatter
  changes still match, and the replacement is re-indented to the file.
  A miss shows the file's current text nearest to oldText, to copy into
  the retry; a change already in place answers "No change".
- **Nothing edits around it.** Bash must not change file contents: the
  edit guard (`src/edit-bash-guard.mjs`) refuses `sed`/`perl`/`awk`
  in-place edits, redirects and `tee` into existing files, `cp`/`mv`/`dd`
  onto files, inline scripts that read a file and write one back
  (`python3 - <<EOF`, `node -e`), patch appliers and interactive editors
  — bash edits are invisible in the app, which counts and diffs only
  edit-tool calls. Scratch output (`/dev/null`, the temp directory) is
  fine. Known, accepted gaps: script files and `just` recipes that
  write, `curl -o`, `rm` and git state changes.
- **Rules are hooks, added as modules.** A rule vetoes (`beforeEdit`) or
  transforms (`transform`) an edit; the built-in protects credential
  files (`src/edit-rules.mjs`). User rules are `.mjs` modules dropped
  into `~/.pichat/edit-rules/`, loaded once at server start.

## Layout

| Path         | Contents                                                        |
| ------------ | --------------------------------------------------------------- |
| `src/`       | pi-serve server (M1) — `.mjs`, zero runtime dependencies        |
| `public/`    | web UI — vanilla ES modules, no bundler                         |
| `test/`      | node:test specs, named `*.test.mjs`                             |
| `fixtures/`  | spec fixture files (outside `test/` so the runner ignores them) |
| `java/src/`  | APK shell glue (M2) — no product logic                          |
| `java/test/` | JUnit 5 specs                                                   |
| `native/`    | pi-serve's seal (N-API C, `prctl` non-dumpable); `just native`  |
| `tools/`     | pinned tool fetchers; downloaded jars are gitignored            |
| `vendor/`    | pinned third-party data pi-serve reads (BPC site rules)         |
| `build/`     | all build output, gitignored                                    |

## Language rules

### JavaScript (typed via JSDoc)

- Source is `.mjs` / `.js`. Type safety and lint-class checks come from JSDoc
  plus `tsc --checkJs --strict` with `noUnusedLocals`, `noUnusedParameters`,
  `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noImplicitOverride` —
  there is no build step and no runtime deps; the server must stay runnable
  by `node` alone, plus its own seal addon (`native/nodump.c`, built by
  `just native` with Termux clang — the one thing Node cannot do: make the
  process non-dumpable so same-user processes cannot read its memory).
- Specs use `node:test` with `assert/strict`.
- UI code separates pure modules (state, protocol — under test) from thin DOM
  rendering (kept minimal, not unit-tested).
- All UI JavaScript lives in `.js` ES modules, never inline in HTML, so tsc
  sees it.

### Java

- Glue only: WebView shell, permissions, bridges. Product logic belongs in JS,
  or in pure Java classes that have specs.
- JUnit 5 with `@DisplayName` sentences. Compiles with `-Xlint:all -Werror`.
- google-java-format (Google style, 2-space) is the only accepted format.

### HTML / CSS

- prettier owns the surface form. The static shell in `public/` stays
  minimal (meta, mount points, stylesheet/script links); the real DOM is
  generated by JS modules, which the typechecker and specs cover.
- Colors live only in themes: `public/styles/themes/<name>.css`, each
  setting exactly the color contract in `test/themes.test.mjs`. The first
  line of `tokens.css` imports the active one; `tokens.css` and `app.css`
  write no colors of their own (black/white for scrims excepted).
- `test/shell.test.mjs` pins the shell's invariants: charset, viewport,
  external module scripts, no inline script bodies, app mount point.
- Re-adding html-validate or stylelint requires demonstrating a failure class
  that prettier, tsc, and the shell specs actually missed.

## Supply-chain policy

Dev tooling runs with the full Termux user — the GLM API key, git identity,
the home directory. Treat every dependency as code that executes with those
privileges.

- Minimal tree: the entire dev toolchain is 3 zero-transitive-dependency
  packages (`typescript`, `@types/node`, `prettier`). Reach for an external
  package only when platform APIs cannot solve the problem or the platform
  path is clearly more finicky. Lint-class tooling (eslint, stylelint,
  html-validate) was deliberately dropped for tsc strict + tsconfig lint
  flags + the shell spec; re-adding any of it requires demonstrating a missed
  failure class.
- Runtime dependencies are forbidden. Platform APIs first (`node:http`,
  `EventSource`, `node:test`); if one is truly unavoidable, that is an
  escalated decision, not a normal change.
- Dev dependencies are exact-pinned in `package.json`; the committed lockfile
  is the source of truth. Install only via `just setup` (`npm ci`), which
  refuses drift. Lockfile diffs are code diffs — review every version bump.
- `.npmrc` sets `ignore-scripts=true`: package lifecycle scripts never
  execute at install time. A package that needs an install script is the
  wrong package.
- The registry is pinned to `registry.npmjs.org` in `.npmrc`; no environment
  or global registry overrides apply inside this repo.
- JVM tool jars are pinned by URL and sha256 in `tools/fetch-java-tools.sh`;
  the hashes are the real pin.
- Bypass Paywalls Clean's site rules are vendored as data, not code:
  `tools/fetch-bpc.sh` downloads the release package, refuses it unless its
  sha256 matches the pin written in the script, and `src/bpc-cli.mjs` keeps
  what a request can use of each rule as `vendor/bpc/sites.json`. pi-serve
  reads that JSON; nothing from the package is ever executed at runtime.
  `just bpc` re-vendors; `tools/fetch-bpc.sh --check` says whether upstream
  moved on. The diff of `vendor/bpc/sites.json` is the review.
- Before proposing any new dependency, verify: pure JS (no native addons), no
  install scripts, healthy maintainership, small transitive tree — and state
  which platform feature it replaces.
- `just audit` (manual, needs network) surfaces known advisories. It is
  advisory, not a gate; the gate is the frozen lockfile.

## Environment (Termux)

- Everything runs on-device: `node`, `javac`/`java` (Termux OpenJDK 21),
  `just`. JVM tool jars live in `tools/java/` (pure Java, fetched pinned).
- `package-lock.json` is committed; dependencies are exact and reproducible.

## Operational rules

- **Never restart or kill pi-serve from inside a hosted session.** Agent
  tool calls run as children of the server process; restarting it severs
  the conversation mid-run. Run `just restart` from a Termux shell instead
  (it stops the old server, starts detached with stdin from `/dev/null`,
  and waits for the health endpoint). The server lazily re-opens known
  sessions from disk, so clients recover across restarts.
- **Copy edit text from the file as it is now, not from memory.**
  Formatting (`just fmt`) reflows files; the edit tool forgives
  whitespace and line-break changes, not changed words. When an edit
  misses, copy oldText from the current text its error shows.

## Commits

- Commits are credited to the repository owner alone: no `Co-Authored-By`
  trailers and no other AI attribution in commit messages, whichever agent
  wrote the change.

## Definition of done

1. A BDD spec exists and was seen failing (red) before its implementation.
2. The implementation is minimal and the spec is green.
3. `just check` passes end to end.
