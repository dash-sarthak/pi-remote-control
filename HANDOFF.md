# HANDOFF.md — immediate next work

Read this instead of rediscovering the session. Delete this file once every
item below is done. Standing context lives in [STATE.md](STATE.md) (findings),
[PLAN.md](PLAN.md) (decisions), [RUNBOOK.md](RUNBOOK.md) (procedures).

## Owner decisions made this session — do not re-ask

1. **PiChat merges into this monorepo as a git subtree under `pichat/`, history
   kept** (no fresh import, no deeper unification — that is a later phase).
2. **Merge policy: autonomous merge on green CI** (mirrored from
   `~/Projects/boutique/utilowl`, the owner's reference model): one issue = one
   branch = one PR with evidence; agents merge their own PRs once CI is green;
   risky changes (deploy config, money, data loss, destructive ops) wait for
   the owner. Branch protection on `main` is owner-side — file it as an issue.
3. **Epics cover open phases only**: phases 5 (finish), 6, 7, 8, 9, 10,
   11 (finish), 12 + one `findings` epic for this session's defects. Done
   phases stay recorded in PLAN.md only.
4. **The four 2026-12-20 findings live in the findings epic** (pin bump,
   bridge ping/pong, user-photo shrink) — the banner question is a separate
   `question`-labeled issue.

**Terminology (owner delegated to the agent; use these words):** a **phase**
is an epic (parent issue, labeled `phase`); a **slice** is a sub-issue under
it; standalone fixes/tasks are plain issues. A GitHub **Project board** groups
issues by parent for the roadmap view. Conventions stay ours: Conventional
Commits (not utilowl's `[gh-n:]` format), `pnpm verify` as the gate, TDD,
harness parity.

## Already done (committed and pushed through `7161164`)

- PLAN.md: local-first decision set (engines, session sync, sync hub,
  dictation, pi version fleet) — commit `275f896`.
- STATE.md created + AGENTS.md doc-map line — `83c9b51`. README rewritten —
  `7161164`. Phone clone at `~/projects/pi-remote-control` is at the same HEAD
  (gh authed there as `dash-sarthak`, `repo` scope).
- Reference projects studied: `~/Projects/boutique/utilowl` (issue → branch →
  PR, evidence, session open/close, merge autonomy) and
  `~/Projects/boutique/odyssey` (repo splits own their contracts). Termux
  Claude setup (`~/.claude/bridge-spawn`, plugins) examined as the owner's
  original phone-work artifact — moved past, do not revive.

## The work, in order

1. **AGENTS.md: add a "Work tracking" section** (our terminology, adapted
   from utilowl): every unit of work starts as a GitHub issue; phases are
   parent issues labeled `phase`, slices/tasks are sub-issues; one issue = one
   branch = one PR (`<type>/issue-<n>-<slug>`); PR body has `Closes #n` plus
   verification evidence (`pnpm verify`, test names) — no PR without
   evidence; `main` moves only through PRs, merge commits, no squash; agents
   merge green PRs autonomously, risky changes wait; merged branches are
   deleted; session open = read STATE.md + `gh issue list`; session close =
   update STATE.md and ship it as a `chore` PR; owner-only questions become
   `question` issues plus a STATE.md line.
2. **Subtree-merge PiChat into `pichat/`, history kept.** Facts verified:
   PiChat default branch is `main` (HEAD `2d5ecb0`), but the phone's live
   checkout runs `preview/flat-surface` (HEAD `6c6eb4b`) — compare the two
   (`git fetch pichat && git log --oneline main..preview/flat-surface` and
   reverse) and merge the branch the phone actually deploys, noting the delta
   in the merge message. Commands:
   `git remote add pichat git@github.com:dash-sarthak/PiChat.git && git fetch pichat`
   then
   `git merge --allow-unrelated-histories -X subtree=pichat pichat/<branch>`.
   Expected conflicts: none (disjoint paths). Then: add the harness-parity
   symlink `pichat/CLAUDE.md -> AGENTS.md` (PiChat ships its own AGENTS.md;
   the parity test in `packages/tooling` demands the symlink beside any
   subdirectory AGENTS.md — run `pnpm test` to prove it). `pnpm-workspace.yaml`
   globs are `apps/*` + `packages/*`, so `pichat/` stays outside pnpm/turbo —
   keep it that way (PiChat builds with its own npm + Justfile + `just check`,
   ~1,614 `node --test` specs; run `just check` inside `pichat/` to prove the
   toolchain survived the move). Do NOT touch the phone's live deployment at
   `~/projects/pichat` in this step — that migration is its own issue.
3. **Labels + board:** create label `phase` (epic marker, e.g. `#1d76db`) and
   `findings` if missing; `question` exists. Then attempt
   `gh project create` — the laptop token may lack the `project` scope; if it
   fails, note it in the branch-protection issue (owner adds the scope, or
   creates the board by hand) and move on.
4. **Create the 9 parent issues** (labeled `phase`; the findings one labeled
   `findings`): Phase 5 — mobile chat UI (finish); Phase 6 — notifications UI;
   Phase 7 — end-to-end verification; Phase 8 — dual-mode client; Phase 9 —
   dictation (per-device); Phase 10 — shared extensions; Phase 11 — reach from
   anywhere (finish); Phase 12 — session sync hub; Findings (2026-12-20).
   Each body: what the phase is (one line from PLAN.md), link to the PLAN.md
   phase, acceptance = its sub-issues closed, `pnpm verify` green.
5. **Create the sub-issues and link them** with the GraphQL mutation
   `addSubIssue(input: { issueId, subIssueId })` (gh has no sub-issue CLI;
   `gh api graphql -f query=...` with node IDs from `gh issue view --json id`).
   Fallback if the mutation is unavailable: checklist of the children in the
   parent body. Sub-issues per phase, from PLAN.md and STATE.md:
   - Phase 5: confirm shell parity on-device, then delete `apps/mobile` and
     its deps (slice 5).
   - Phase 6: foreground-service notification when a run settles while
     backgrounded; missed-event queue + replay on reconnect.
   - Phase 7: one full relay-path E2E pass (real task → steer → kill/reopen →
     resync), recorded in RUNBOOK.md.
   - Phase 8: `pi-serve` backend for `@pirc/client` (base-URL choice); message
     shapes unified in `packages/protocol`.
   - Phase 9: on-device Parakeet dictation in the shell (port PiChat's proven
     stack); laptop transcription service through the relay for weak phones
     (mic chunks up, text back, no audio protocol in the bridge).
   - Phase 10: port PiChat's guards and tools as pi extensions (edit guard,
     `web_search`, `fetch`, credential-file rule) for bridge + standalone.
   - Phase 11: confirm the Wi-Fi ⇄ mobile-data resync on the phone (both
     directions); fix pair-link-while-paired ("the scanned link should win");
     owner actions: disable the laptop's sshd, drop `relay-fw` TCP 2222.
   - Phase 12 (slices from PLAN.md): spike — one real session tail phone →
     laptop over the tunnel, resumed in terminal pi; envelope encryption +
     chunk hash chain + hub endpoint contract; hub service on the VPS (second
     listener or SNI route for the phone's leg, the laptop's leg through the
     existing tunnel); eager watchers on both engines; sessions-list badge +
     port-or-continue; `remote_task`.
   - Findings: bump the pinned pi to 1.10.0 (STATE.md pin-drift entry);
     server-side ping/pong + terminate in the bridge (STATE.md heartbeat
     entry); app-level heartbeat in `packages/protocol` (protocol versioning
     care); shrink user photos in history symmetric to tool results
     (STATE.md shrinker entry).
6. **Standalone issues:** the recents-banner question (`question` label);
   `chore: migrate the phone's PiChat deployment into the monorepo checkout`
   (after the subtree merge; must keep `pi-serve-daemon` and Termux boot
   working); `chore(owner): enable branch protection on main` with the exact
   recommended settings (required PRs, merge commits only, no force pushes,
   admins included) and the `project` scope note.
7. **Close:** update STATE.md (new snapshot: work-tracking live, PiChat
   merged, issues filed with numbers), delete this file, ship both as PRs per
   the new workflow (the first dogfood), then `git pull` the phone clone.
