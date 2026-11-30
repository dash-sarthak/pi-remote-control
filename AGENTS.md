# pitalk

pi + GLM remote control for this phone. Architecture, milestones and risks: [PLAN.md](PLAN.md).
This file is the binding engineering standard. Pi auto-loads it for every session in this repo.

## Prime directive

Quality is enforced by machine, not by review. `just check` runs every gate
(format → typecheck → lint → JS tests → Java tests) and must pass before any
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
- **Formatting.** Spaces only, 2-space indent, in every language. Tools own the
  format: prettier for JS/HTML/CSS/JSON/MD, google-java-format for Java. Never
  hand-align; run `just fmt` and accept the output.

## Layout

| Path         | Contents                                                 |
| ------------ | -------------------------------------------------------- |
| `src/`       | pi-serve server (M1) — `.mjs`, zero runtime dependencies |
| `public/`    | web UI — vanilla ES modules, no bundler                  |
| `test/`      | node:test specs, named `*.test.mjs`                      |
| `java/src/`  | APK shell glue (M2) — no product logic                   |
| `java/test/` | JUnit 5 specs                                            |
| `tools/`     | pinned tool fetchers; downloaded jars are gitignored     |
| `build/`     | all build output, gitignored                             |

## Language rules

### JavaScript (typed via JSDoc)

- Source is `.mjs` / `.js`. Type safety comes from JSDoc plus
  `tsc --checkJs --strict` — there is no build step and no runtime deps; the
  server must stay runnable by `node` alone.
- Specs use `node:test` with `assert/strict`.
- UI code separates pure modules (state, protocol — under test) from thin DOM
  rendering (kept minimal, not unit-tested).
- All UI JavaScript lives in `.js` ES modules, never inline in HTML, so tsc and
  eslint see it.

### Java

- Glue only: WebView shell, permissions, bridges. Product logic belongs in JS,
  or in pure Java classes that have specs.
- JUnit 5 with `@DisplayName` sentences. Compiles with `-Xlint:all -Werror`.
- google-java-format (Google style, 2-space) is the only accepted format.

### HTML / CSS

- prettier + `stylelint-config-standard` + `html-validate:recommended`.
- Semantic HTML; accessibility attributes are correctness, not polish.

## Environment (Termux)

- Everything runs on-device: `node`, `javac`/`java` (Termux OpenJDK 21),
  `just`. JVM tool jars live in `tools/java/` (pure Java, fetched pinned).
- `package-lock.json` is committed; dependencies are exact and reproducible.

## Definition of done

1. A BDD spec exists and was seen failing (red) before its implementation.
2. The implementation is minimal and the spec is green.
3. `just check` passes end to end.
