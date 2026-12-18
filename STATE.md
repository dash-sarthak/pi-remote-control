# STATE.md — where pichat stands

Resume point for a fresh session. Binding standards: [AGENTS.md](AGENTS.md).
Architecture and milestones: [PLAN.md](PLAN.md). This file records _done_,
_decisions_, _gotchas_, and _next_.

## Status snapshot (2026-12-18, midday) — fetch: the first real week's failures, read

**Audit of 133 `fetch` calls in nine chats (16–18 Dec), each failure replayed
against the live site; five bugs fixed, `just check` green (1,614 specs);
needs `just restart` to reach the model.** The user's report: fetch fails on
sites Firefox + BPC opens every time.

- **The 29 errors, by cause.** Session timestamps are batch-end times (pi
  stamps every result of a parallel tool batch when the slowest one ends —
  a `yt-dlp` call made two fetches look like 147 s), so each case was
  re-run live.
  - **Cloudflare managed challenge: 11 errors, 11 sites** (Ámbito, Búsqueda,
    El Ciudadano, The Diplomat, Commons Library, ex-ante.cl, Cámara de
    Chile, OHCHR, Social Blade, speakrj, pcserverandparts): `cf-mitigated:
challenge`, a 5–6 KB interstitial for every user-agent, Googlebot
    included. Not BPC's territory: in Firefox the browser passes the
    challenge with JS; a plain HTTP client has a non-browser TLS
    fingerprint and no JS. **Structural; open** — the decision is below.
  - **Our own bugs, fixed today** (8 calls):
    1. `src/article.mjs`: a page that wraps **every paragraph in a
       component of its own** (BBC `p < div.GridItem < div.Grid <
div[data-component=text-block]`, CFR `p < div < div.col-span-8`)
       scored each wrapper for one paragraph, so the article came back as
       its longest paragraph and short enough to look walled. A
       paragraph's score now goes to the nearest ancestor holding more
       than one element. BBC: 205 → 12,088 characters.
    2. `CHALLENGE_MARK` took `challenge-platform` for an interstitial;
       Cloudflare's script detection
       (`/cdn-cgi/challenge-platform/scripts/jsd/main.js`) rides on every
       page it proxies. Short real pages (CFR, socialcounts) came back
       "blocked (HTTP 200)". The mark is gone; `cf-chl`, `__cf_chl`,
       `cf_chl_opt` and the titles stay.
    3. `assess` took a subscription **appeal after a whole article** for a
       cut (Times of Israel closes every article with "For as little as
       $6 a month…") and sent the reader to the archives for nothing. The
       prompt now counts only when the text is short, like the other two
       signs.
    4. An error said "Nothing was read." and dropped the notes — a connect
       timeout, a redirect loop and "Googlebot was already refused" were
       invisible. The error is now `Could not read …: …` then `On the
way: …` with every note.
    5. BPC parity: BPC sends `X-Forwarded-For: 66.249.66.1` with every
       Googlebot request; we sent none. Now both the rule-driven and the
       fallback Googlebot request do (`GOOGLEBOT_IP`, `headersFor`); the
       five sites in the logs that admit Googlebot (Guardian ×3, Jewish
       Chronicle, gov.br) and La Diaria, which asks as Googlebot by rule,
       still read whole.
  - **Not the tool's**: 5 × 404 on paths the model guessed (vidiq ×3,
    youtubers.me, hypeauditor), `maxChars: 200000` past the 100k bound
    (validation), nexlev 429 ×4 and playboard 453 (SPAs with no text for
    a fetch), bairesparatodos connect timeout, api.worldbank.org 38–45 s
    (a slow JSON API at the budget's edge), noxinfluencer redirect loop,
    Tico Times ×2 — Sucuri's 307 whose script sets a cookie.
- **False "Paywalled" on text that was whole**: BBC ×2 and Times of Israel
  (bugs 1 and 3). Al-Monitor was a real wall (BPC: "fetch from
  archive.is") and even the archive copy held only the free part.
- **BPC's full potential, measured against the pinned package (4.5.1.5;
  `just bpc-check` says upstream has not moved).** Request shaping is
  ported whole: 92 Googlebot rules, 4 Facebook, referers, custom headers,
  `random_ip`, cookie hold/drop. Not portable, so not ported:
  `block_regex` (433 rules), `cs_code` (142), overlay removal. **Portable
  and dropped** — `KEPT` in `src/bpc.mjs` prunes them out: `ld_json_url`
  (52 rules: WordPress REST `/wp-json/wp/v2/posts/<id>`, whose
  `content.rendered` is often whole where the page is trimmed),
  `ld_json` (28: JSON-LD `articleBody` replaces the text; we take it only
  when the HTML holds under 60% of it), `ld_json_next`/`_source` (6),
  `ld_archive_is` (3, covered by our generic archive step), `add_ext_link`
  (80: BPC's own link is `archive.today?run=1&url=`, i.e. _save it now_ —
  we only look for copies that exist). Deliberately not mirrored: BPC's
  mobile Googlebot UA (it mirrors the browser's device; desktop Googlebot
  is what every site in the logs admitted).
- **Open, for a decision.** (1) A **render route**: when the HTTP chain is
  refused, the app's own WebView loads the page and hands back the DOM —
  a real Chromium answers the challenge, carries a browser fingerprint
  and runs the scripts that fill SPA shells; the capture broker is the
  pattern; it needs a WebView with no bridge and its own cookie jar.
  (2) Port `ld_json_url`, and ask archive.today to save when no copy
  exists (BPC's `run=1`). (3) Sucuri's cookie redirect, decodable without
  a browser by a whitelisted expression evaluator (string literals,
  `+`, `String.fromCharCode`) — never `eval` of network text.

## Status snapshot (2026-12-16, morning) — fetch: pages read whole, paywalls bypassed

**Built in one session; `just check` green; needs `just restart` to reach
the model.** Design: PLAN.md §4.1 "Page fetching". The user's ask: a
separate `fetch` tool like `watch_video` — no bash, no curl — with Bypass
Paywalls Clean ([bpc_uploads](https://gitflic.ru/project/magnolia1234/bpc_uploads))
invoked whenever the agent fetches a URL, so paywalled articles don't stop
it.

- **The tool** (`src/fetch-tool.mjs`, `fetch`): a url in, the page's
  markdown out under a header — title, site/byline/date, URL, `Read: …`,
  `Note: …`, and `Paywalled: …` when only the free part was had. JSON,
  text and PDFs come back as text. `maxChars` 1k–100k, default 20k.
  Registered in `main.mjs` beside `youtube_search`; its guideline tells the
  model never to curl or wget a page.
- **The chain** (`src/page-reader.mjs`): request shaped by the site's rule
  → as Googlebot → under its own name (`pichat-fetch/1.0`; a header value
  must be ASCII — a typographic apostrophe threw) → with the cookies the
  site set, minus the rule's drops → archive.today → the Wayback Machine.
  45 s budget, 15 MB body cap (archive.today snapshots inline every
  graphic: the FT's is 10.8 MB). A copy is taken only when it says more
  than the live page; an archived challenge page is refused.
- **BPC as data** (`src/bpc.mjs`): `tools/fetch-bpc.sh` pins
  `bypass_paywalls_clean-latest.xpi` by sha256 (it caught a mistyped pin),
  `src/bpc-cli.mjs` evaluates `sites.js` in a vm sandbox **at vendoring
  time only** and keeps the request-relevant keys as
  `vendor/bpc/sites.json` (125 KB: 573 default rules, 12 updates, 371
  custom, 417 no-fix). Precedence mirrors BPC's own setup: an update
  replaces the default of the same title, a custom rule the default for its
  domain, an exception the group's rule for its domains. Cross-realm
  gotcha: sandbox objects fail `instanceof RegExp` and `assert.deepEqual`;
  they are recognised by `Object.prototype.toString` and copied with
  `Array.from`. `just bpc` re-vendors, `just bpc-check` reports upstream.
- **Extraction** (`src/html.mjs` tolerant parser, `src/article.mjs`):
  Readability-style scoring in which **any block holding only inline text
  is a paragraph** — archive.today rewrites every `<p>` into
  `<div style="display:block">` and strips classes, so a page can hold
  thousands of words and no `<p>`. Chrome pruned by tag, role and class
  name; standalone ad/share/related lines dropped. Parser: 169 ms for
  10.8 MB.
- **Measured live from this phone**: the Guardian answers 403 to a plain
  request and lets Googlebot through — whole in 1.2 s; Business Insider and
  the NYT read whole, directly, under BPC's own rules in under 1.2 s; FT
  and Bloomberg (Cloudflare refuses everything) whole from archive.today in
  7–12 s; an arXiv PDF in 0.9 s; a JSON API as JSON. The Wayback Machine
  answers 429 to this IP today (my own CDX probing triggered it) — handled,
  archive.today is asked first.
- **Found by the specs, not by reading**: a shared unlisted-plan object
  leaked one site's headers into the next; a test fake that ignored
  `redirect` hid a missing `redirect: 'manual'`; `new Response(string)` is
  `text/plain`, not HTML.
- **Not done**: rendering `details.route`/`verdict` on the tool card in the
  UI; a periodic `just bpc-check` nudge.

## Status snapshot (2026-12-15, evening) — retina: agents watch video

**All seven build-order steps built and committed, `just check` green;
steps 1–4 live since the restarts, 5–7 need another `just restart`.**
Design: [retina.md](retina.md) (binding; its §12 build order). Done in one
session (two provider quota cut-offs aside):

- **Shell fix** (073bc17, retina §9): root cause was pi's `which bash`
  — this Termux has no `which`, so pi fell back to dash. pi-serve
  resolves bash from PATH once at start (`src/shell-tool.mjs`; the
  `shellPath` setting wins), registers pi's own `bash` tool bound to it
  via `customTools` (pi lets a custom tool replace a built-in by name),
  and runs the user's `!` commands on the same shell. **Verify after
  restart: ask the model to run `echo $BASH_VERSION; time true`.**
- **watch_video sees** (cbc7c12): the mobile innertube clients (visionOS,
  iOS, Android, ANDROID_VR) return `storyboards.playerStoryboardSpecRenderer
.spec` — three levels, 48×27 / 80×45 / 160×90 (no 320×180 without the
  web client). `src/storyboards.mjs` parses it, `src/ffmpeg.mjs` runs
  ffmpeg bytes-in/bytes-out and stamps every tile with its time
  (drawtext; `text='0\:12'` — the colon must be escaped even quoted),
  `src/sponsorblock.mjs` fetches segments once (sponsor 4:37–5:35, intro
  1:02–1:05 on the test video, as measured). For a seeing model
  (`ctx.model.input` includes `image`) watch_video returns up to 6
  stamped sheets (800×450 ≈ 460 tokens each; a range picks the covering
  ones; a long video's are spaced evenly) between the header and the
  transcript; a text-only model gets none. Sheets are cached under
  `~/.pichat/videos/<key>/sheets/` and warmed with the link. Live: first
  watch 2.8 s, a range watch from cache 8 ms. yt-dlp's `sb` formats parse
  as levels too.
- **The video index** (fa2ba11, `src/video-index.mjs`): the background
  worker. yt-dlp downloads ≤480p h264+audio into `~/.pichat/videos/<key>/
source.mp4`, ffmpeg finds cuts (`scale=160:-2,select='gt(scene\,0.35)'`,
  full decode 10 s), one tile per shot 500 ms after its cut (halfway
  through shorter shots), a filler every 10 s inside long shots, flashes
  <500 ms merged, same-picture tiles dropped (dHash over a 9×8 **RGB**
  thumbnail + mean colour — a grey hash calls a red card and a blue card
  the same picture), tiles 320 px wide stamped and tiled 4×4 into sheets,
  then tone (`silencedetect` pauses, `ebur128` momentary loudness ≥ median
  +6 LU for ≥1 s, integrated LUFS) → `index.json`. **Measured on
  kQf7sUyjQ_o (5:40): 24 s** — download 6.8 s (18 MB), detection 10 s,
  extraction 5 s, 5 sheets 1 s, tone 1 s; 56 shots, 67 tiles. watch_video
  says how indexing stands and, once ready, shows the shot sheets + the
  tone line instead of the storyboard. Open: Parakeet for videos without
  captions (watch_video still refuses those), a UI progress label (only
  the model reads the status line today).
- **video_frame** (bdc17a6, `src/frame-tool.mjs`): looks `[{t, crop?,
size?, span?}]` → one image each (JPEG, `format=yuvj420p`), named in a
  line. Measured: a seek from the 480p copy ≈ 220 ms, a 4-frame strip
  300 ms. `full` (≤1568 px) fetches a 1080p stretch with `yt-dlp
--download-sections` (**11 s**, kept under `<key>/full/`) and **locates
  the moment by matching the indexed copy's frame** (dHash+colour over the
  stretch's frames) because yt-dlp cuts where keyframes let it (0.3 s off
  here); falls back to the copy with a note. Vision-gated via
  `visionTools`. UI: "Looking closely at the video…", "looked at N video
  moments". The full chain was run live on the test video (Equus screen
  readable at 1568×882; strip catches the 3:21.5→3:22 cut).
- **The pre-turn pick** (d7fe373, `src/retina.mjs`): in the messages
  route, before `run.start`, every message about a watched video (linked,
  else the last `watch_video`/`video_frame` call in the transcript) is
  searched by its words in `<root>/<key>/cues.sqlite` (FTS5 over the
  caption cues, porter unicode61; terms from `termsOf`: possessives
  stripped, links and clock times dropped, stop/video words out). Hits
  cluster 90 s apart (`clustersOf`; a cluster ends at the next cue's
  start); the densest is the window, others are "also mentioned", a
  cluster inside a SponsorBlock segment is skipped and labelled (unless
  it is the only one). Seeing models get the window as frames from the
  indexed copy (`looksToJpegs`, spread over the budget: ≤30k ctx → 2,
  ≤100k → 4, above → 8) plus one stamped strip of 320 px tiles for the
  other mentions (`stripOf`; `hstack` needs ≥2 tiles, one is stamped
  alone); until the index is ready, the storyboard sheets covering the
  window (`watch.sheetsFor`); never more than `MAX_PHOTOS` images with
  the user's photos first. A text-only model gets the `[retina]` line
  and the matched lines. Deictic follow-ups ("zoom there") resolve to the
  `[m:ss]` times in the model's last reply (±3/8 s), else the window
  sent last, kept per session in memory. Live on the test video: "the 28
  bones" → the wireframe-horse frame at 0:22 (231 ms first time, cached
  after); "now the horse's hocks" → 4 frames 3:19–4:31 + a 0:35 tile
  (1.4 s the first time).
- **Context eviction** (3f8fde3, `src/eviction.mjs`): a pi `context`
  extension; once the chat's context is half full (100k tokens when the
  window is unknown) the pictures of every `watch_video`/`video_frame`
  result but the two most recent become a line saying how to see them
  again, and stay out; the user's photos are never touched. Not yet seen
  live (needs a chat that reaches 50%).
- **Local uploads** (093b2a1): a video picked with + → Document rides the
  document path. `public/documents.js` knows mp4/mov (ftyp at byte 4),
  WebM/Matroska (EBML) and AVI, limit 200 MB (`limitFor(head)`;
  non-videos still stop at 20 MB); the store streams it in, then
  `prepare` runs `src/local-video.mjs`: the index takes the file in place
  (`ensure(watched, { source })`), `src/asr.mjs` reads the sound as a
  16 kHz wav and has Parakeet hear it with word timings (`t0`/`t1`),
  grouped into cues at pauses; the result is kept as a watched video
  `<root>/<key>.json` with `upload: { id, path, heard, shots, sheets }`
  (key = first 16 hex of the sha256, url `upload:<sha>`; a failed hearing
  is retried next time). The message carries `<document kind="video" … key
duration shots sheets heard>` with the heard lines; `blockFor` waits up
  to 8 s for the work, else says it is still being indexed.
  `watch_video` takes a key as `url`; `video_frame` takes a key as
  `video` (indexes the file in place via the `kept` dep); the pick takes
  `uploads` (the server collects video keys from the message's documents),
  shows the video whole as its shot sheets when the message has no terms,
  and finds an upload again from the message's `<document kind="video">`
  block or the session's last video. Live on 20 s of the test video: save
  12 ms, index + hear 3.3 s, 6 shots, 4 cues ("ThoroughBench" heard as
  "Thorbench" — the name errors the design predicted); follow-up "gpt 6
  astra" → frames at 0:04, 0:09.
- **Guard against the provider's safety filter** (eviction.mjs, same
  day): GLM's code 1301 is an input-side 400 that kills a chat for good —
  the refused picture stays in the saved history and every turn re-sends
  it. The design session died that way at 21:39 IST on the opening
  segment's contact sheet; the measurements are in retina.md §9. The
  `context` extension now drops the failed turn's pictures on the next
  request (then all video pictures, then all pictures), with a note to the
  model, and resets after a turn succeeds. `src/session-repair-cli.mjs`
  unbricks a dead file (used on the design session: 9 pictures → notes,
  original in `~/.pichat/trash/`); restart before opening it again.
- **Gotcha (toolchain)**: a pi-serve started without `LD_PRELOAD`
  (no termux-exec) cannot run npm's `.bin` shims (`#!/usr/bin/env`), so
  `npx prettier`/`npx tsc` fail and `just check` dies with exit 127 —
  fixed (8898d7f) by running the tools through `node` (paths named once
  in the Justfile). Run `just restart` from a Termux login shell anyway.
- **Gotcha (provider)**: the GLM plan's 5-hour cap (HTTP 429, code 1308,
  "已达到 5 小时的使用上限") ends a hosted turn mid-work; the edits
  before it are on disk. Long sessions re-send the whole chat every turn.
- **Open**: ASR for _linked_ videos without captions (uploads are heard;
  a YouTube video with no captions is still refused by watch_video); a UI
  label for indexing progress; `siti`/blurdetect upgrades; OCR/captioner;
  reading accuracy of storyboard vs shot sheets on GLM (§11.2); ingest
  time on a 30–60 min video (§11.4); the eviction seen live.
- **Gotcha**: `test/identity.test.mjs` "is refused by a client that
  trusts a different identity" is flaky (~1 in 20, before these changes);
  rerun when it bites `just check`.

## Status snapshot (2026-12-14, evening) — security holes

**Built and committed, `just check` green; device check pending (new APK in
~/shared/outbox + `just restart` from Termux):**

- **Hole 2 closed** (3409ace): `ShellCapability` — every main-frame page
  start mints a token; only the app page (`https://127.0.0.1:7777/`, path
  `/`) may claim it, once; every `PiChatShell` method takes it first and
  refuses without it. `public/bridge.js` claims at boot and fills it in;
  `held()` claims late if the boot claim raced the page start. Old APK +
  new page ⇒ no bridge (mic, haptics) until the new APK is installed.
- **Agent tools see fixtures only** (0c03f31, user's pick "never real"):
  found while tracing hole 2 — `test_app` ran model scripts inside the real
  app (`/?bench`, same origin) and returned what they read, and
  `screenshot_app` captured the live screen. Now refused at tool, broker
  (`FIXTURES_ONLY`) and page; bench mode, `act` steps and `api.js`'s
  read-only guard are gone. Fixtures open sealed: iframe
  `sandbox="allow-scripts"` + pi-serve's `FIXTURE_CSP` (sandbox, connect-src
  'none', frame-src 'none', 'unsafe-eval' for the runner), CORS `*` without
  credentials on fixture-route files only (opaque origins need it for
  modules/fonts), `public/fixture-agent.js` injected before `</head>`,
  answering `ready`/`insets`/`locate`/`evaluate` by postMessage. The app is
  `visibility: hidden` under a fixture (`.fixture-up`). Frames (fixtures,
  artifacts) open only once `shell.held()`.
- **Cross-site refusal**: `/api/*` and `/view/*` answer 403 `cross-site`
  when `Sec-Fetch-Site` is present and not `same-origin`/`none` — stops a
  sealed fixture navigating itself to `/view/<id>`, and websites.
- **New hole found**: `~/.pichat/identity/clients.json` is writable by any
  Termux process — rogue code can add its own "paired" hash and is let in
  after the next restart. The vault below replaces it.

- **Non-dumpable pi-serve** (e502811): `native/nodump.c` built by
  `just native` (in setup, check, restart); `sealProcess()` is main's first
  act and fails closed. A sealed process is hidden from pgrep, so pi-serve
  writes `build/pi-serve.pid` and `tools/pi-serve-pid` finds it (signalable
  but invisible = ours; a visible pid is a reused one). restart/stop keep a
  pkill fallback for a pre-seal server. **Re-run `just lifecycle`** so the
  boot script in ~/.termux/boot picks up the pidfile check.
- **tools-token removed** (f7f6e26): pi-serve deletes the old file at
  start; ff-shot shoots fixtures only; ui-smoke retired; `just visual` is
  fixture-only (no live server).

**Vault — designed, not built (next).** User decisions 2026-12-14:
fingerprint unlock, tools-token removed, GLM key moves into the vault
(terminal `pi` loses it), **recovery key**: setup shows a 24-word key once;
typing it reopens the vault on a fresh install (Keystore keys die with an
uninstall, cleared data or a removed screen lock).

- **UI split**: the web page shows the unlock / setup views (like today's
  pairing view, reached via open `GET /api/vault` → none/locked/unlocked);
  Java does the crypto through bridge calls (`vaultCreate(code)`,
  `vaultUnlock()`): BiometricPrompt, Keystore wrap/unwrap, native POST of
  VK over `PiServeLink`, then sets the session cookie and reloads. VK never
  enters page JS.

- **Boot locked**: pi-serve starts knowing no secret. The app, after a
  BiometricPrompt, unwraps the vault key (VK, 32 random bytes, wrapped by
  an Android Keystore AES-GCM key that needs strong auth per use) and posts
  it over the pinned TLS link. pi-serve checks it against a check blob;
  then mints a **per-boot session token in memory** — the cookie/bearer
  for everything after. Impostor (stolen key.pem, pi-serve killed) gets
  nothing without the fingerprint; an unexpected prompt is the tell.
  Pairing becomes "create the vault" (still behind the notified code).
- **Non-dumpable**: `native/nodump.c` (N-API, `prctl(PR_SET_DUMPABLE, 0)`)
  built by Termux clang with
  `-shared -fPIC -I$PREFIX/include/node -Wl,--unresolved-symbols=ignore-all`;
  spiked in ~/tmp/sbx: loads via `process.dlopen`, seals, and a child
  shell then cannot read the parent's `/proc/<pid>/environ`.
- **At rest, AES-256-GCM under VK**: transcripts (pi's
  `SessionManager.inMemory(cwd, options, entries)` fed decrypted entries;
  pi-serve persists appended entries encrypted itself — no pi patching),
  trash, artifacts, `~/.pichat/files`, videos; GLM key via
  `AuthStorage.inMemory()`; auth.json removed after migration. Existing
  plaintext migrated on first unlock. key.pem stays plaintext (TLS must run
  before unlock; stealing it only allows impersonation, see above).
- Order: nodump → tools-token removal → vault core + app unlock → GLM key
  → transcripts → files/artifacts/videos.

## Status snapshot (2026-12-14)

**pi-serve answers only the paired app — live and proven on the phone.**
Builds on the pinned identity below (2026-12-13). Hole 1 is closed.

- **Rules** (`src/pairing.mjs`): `/api/*` and `/view/*` answer 401
  `unpaired` unless the caller presents a paired secret (cookie
  `pichat_client` or `Authorization: Bearer`); static files and
  `/api/pair*` stay open. `POST /api/pair/code` posts a six-digit code as a
  high-priority notification with a **Copy** button (`notifyPairing`,
  full paths: actions run under `dash -c` without PATH). Each code: one
  attempt, five minutes. 10 s between codes only while one is still
  waiting. Five wrong in a row lock pairing until restart (notified).
  Paired secrets are kept as sha-256 in `~/.pichat/identity/clients.json`
  (0600, newest five). Dev tools use `~/.pichat/identity/tools-token`
  (bearer; ff-shot sets it as the cookie for live shots, ui-smoke sends
  it). Health checks hit the open `/`.
- **App**: `ClientSecret` — 32 random bytes in the app's private file
  `client-secret`; set as an HttpOnly, Secure, SameSite=Strict cookie
  before the first load (load waits for `setCookie`'s callback).
  `PiServeLink` = pinned connection + bearer for mic, capture, bench.
  Never baked into the APK: APKs are world-readable.
- **Page**: `public/pairing-view.js` runs before boot when `GET /api/pair`
  says unpaired: home layout, "Pair this app", six digit boxes mirroring a
  transparent numeric input laid over them (taps raise the keyboard,
  paste works, the sixth digit submits), refusal line, and a
  "Send a new code" link. Pure logic in `public/pairing.js`. Fixtures
  `pair`, `pair-wrong` are in `just visual`. Design: option B of
  `~/shared/renders/pairing/` (user liked the Metro option most, but it
  needs a full redesign).
- **Proven on the phone**: paired by typed code, then again by Copy →
  paste, "Send a new code" worked.
- **Decision**: the app never runs Termux commands (no RUN_COMMAND,
  no `allow-external-apps`); recovery stays `just restart` in Termux.

## Status snapshot (2026-12-13)

**pi-serve has an identity the app checks: https only, pinned key.** Spec'd,
`just check` green, and **live and proven on the phone (2026-12-14)** — new
APK installed, `just restart` run from a Termux shell, every first-check
green (see the proof line below).

- **Threat model (user, 2026-12-13)**: a prompt-injected agent or rogue
  program must not read or send out the user's conversations or keys
  (e.g. to z.ai or any server). Projects may be seen. Decision: keep pi for
  now; build security around it.
- **Identity**: `src/identity.mjs` makes a P-256 key + self-signed cert
  (CN=pi-serve, SAN IP 127.0.0.1, ten years; written with a tiny DER
  encoder because Termux has no openssl CLI) in `~/.pichat/identity/`
  (dir 0700, files 0600; `.pem` is already edit-protected). The pin is
  base64 sha-256 of the SPKI (curl `--pinnedpubkey` format).
  `createServer({ tls })` serves https; `main.mjs` always passes it.
- **App**: `tools/build-apk.sh` writes `node src/identity-cli.mjs` into
  asset `server-pin`. `ServerPin` trusts only that key; the WebView's
  `onReceivedSslError` proceeds only for a pi-serve url whose cert matches
  (needs Android 10 for the cert; older phones refuse), else cancels and
  shows `IdentityPage` (retries every 5 s). Mic, capture and bench uploads
  use `ServerPin.open` (pinned `HttpsURLConnection`). Cleartext is off
  app-wide. A new pi-serve key ⇒ rebuild + reinstall the APK.
- **Tooling**: health checks and ui-smoke use `https://` with
  `NODE_EXTRA_CA_CERTS=~/.pichat/identity/cert.pem` (curl: `--cacert`);
  ff-shot opens its WebDriver session with `acceptInsecureCerts` (it only
  renders). Fixture identity for specs: `fixtures/identity/` (test-only key).
- **Proven on the phone (2026-12-14)**: the WebView pin path is green end
  to end in a real chat — app loads over the pinned https (no IdentityPage),
  streaming works (SSE through `onReceivedSslError`), dictation works
  (user-dictated message), `web_search` ran, screenshot captured, and a
  react artifact opened from its card into the viewer: rendered through
  babel inside the sandboxed iframe over `/view/<id>`, and a real touch on
  it fired React handlers (counter 0→1, hue shift, filmed frames).
- **Refusal proven on the phone (2026-12-14)**: pi-serve stopped, an
  impostor https server with a fresh key on 7777, app brought forward
  with `am start`: every handshake aborted by the app (`alert certificate
unknown`), no HTTP request reached the impostor, retries every 5 s (the
  identity page's cadence, not the offline page's 2 s). Real pi-serve
  back via `just restart`.
- **Holes found, still open (next)**:
  1. ~~pi-serve authenticates no caller~~ — closed 2026-12-14 by pairing
     (snapshot above).
  2. `addJavascriptInterface` injects `PiChatShell` into every frame,
     artifact iframes included (per Android docs; not tested on-device) —
     model-written artifacts could call `micStart`/`copy`.
  3. Same-user Termux processes can read pi-serve's memory
     (`/proc/<pid>/mem`, verified) and `~/.pichat/identity/key.pem`; TLS
     pinning does not stop rogue code inside Termux.
  4. Transcripts are plaintext `.jsonl` under `~/.pi/agent/sessions/`.

## Status snapshot (2026-12-11)

**Artifacts landed server-side and end to end in a throwaway-server probe; the
app card + viewer are wired and spec'd, phone-side tap check + live probe
remain.** Commit series on top of 6fba2b3.

- **What an artifact is**: a component the model writes inline in an
  `artifact` tool call (React JSX or a self-contained HTML page), saved under
  `~/.pi/agent/sessions/<session-id>/artifacts/<artifact-id>/` (`artifact.json`
  - `main.jsx` / `index.html`, entry map in `src/artifacts.mjs`). User-requested
    layout: keyed by session id under .pi; trash/restore move the whole
    `artifacts/` folder along (pi-sessions `trash`/`restore`, spec'd with the
    fake pi over real files).
- **Serving**: `GET /view/<id>` composes a page — react artifacts get the
  vendored react+react-dom+babel script tags, their code embedded as JSON with
  every `<` escaped (`\u003c`), and `ARTIFACT_BOOTSTRAP` which babel-transforms
  (presets env[esmodules]+react), runs with React/ReactDOM/require shims, and
  renders the **default export** via `createRoot`; failures land on the page,
  never blank. html artifacts serve verbatim. Every response carries
  `ARTIFACT_CSP = sandbox allow-scripts; default-src 'none'; script-src 'self'
'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src 'self'
data:; connect-src 'none'; base-uri 'none'` — opaque origin, no fetch to
  `/api` even though pi-serve listens on the LAN IP; the iframe adds
  `sandbox="allow-scripts"` (no allow-same-origin) as the second layer.
  `'unsafe-eval'` is required: babel-standalone transforms with eval.
- **Vendor**: `tools/fetch-artifact-vendor.sh` pins react@18.3.1 UMD,
  react-dom@18.3.1 UMD (UMD died with 18), @babel/standalone@7.26.4 by sha256
  into `public/vendor/artifact/` (gitignored, in `just setup`, toolchain specs
  pin the pins). ~3 MB disk, no CDNs at runtime, works offline. Verified in a
  vm sandbox: UMD needs `self` in the context; react-dom's CJS branch
  `require`s react, so browser-style (self→global) is the way to test.
- **Wire contract**: the tool's result text ends with
  `pichat-artifact <uuid>` (ARTIFACT_MARKER, lives in `public/conversation.js`
  — the transcript is what survives restarts, so the card parses it from
  `artifactOf(step)`, never from runtime details). Tool ctx gives the session:
  `ctx.sessionManager.getSessionId()`.
- **App**: artifact card (document-card styling) under the activity row;
  tap → `openArtifact` → full-screen `.viewer` sheet (z-index above preview,
  in `dismissTop`, `overlayAboveDrawer`, `tabSwipeBlocked`, `pickerBackPath`,
  `backToHome`, both state resets) with `view/<id>` in a sandboxed iframe,
  rebuilt per artifact, emptied on close so a closed artifact stops running.
  Fixture `tools/visual/artifact.html` (in the visual recipe);
  `just visual` + ui-smoke green; fixture shot shows the card under "Used
  artifact".
- **Proven live**: throwaway server on :7778 + ff-shot — a real photosynthesis
  React demo (JSX, useState, buttons) rendered correctly from `/view/<id>`,
  CSP header exact. **Proven live in the real app (2026-12-11)**: asked
  "show me a small interactive demo of Kubernetes" in this chat; the tool
  answered with the marker format (pi-serve had been restarted — the tool is
  registered), the card opened into the viewer, and the phone screenshot
  shows the artifact running in the sandbox: user scaled desired replicas
  3→4→5, the events log shows ReplicaSet scheduling and container starts.
  The full chain — tool call → card → tap → viewer sheet → `/view/<id>` →
  babel+React → interaction — works on-device.
- **Gotchas hit**: tsc caught the store taking a loose language string (the
  boundary is the model — validate, don't trust types); backticks inside the
  bootstrap template literal needed escaping; the vm spec's helper returned
  `{ page }` while tests destructured `rendered` (saw red, fixed the shape).

## Status snapshot (2026-12-10, later)

**watch_video landed (b17d515); pi-youtube-tools evaluated, not installed.**
The previous session's in-flight YouTube stack (`youtube.mjs` innertube
client, `yt-dlp.mjs` fallback, `captions.mjs`, `watch-tool.mjs`, UI
labels) is committed; `just check` green end to end (80 JS tests, tsc,
prettier, Java, APK).

- Live probe on this phone caught a bug every offline fixture missed:
  all three request sites destructured `text` off the undici Response
  and called it without a receiver — `TypeError: Illegal invocation`.
  Red first: the youtube fixture now returns `FakeResponse`s that
  brand-check like undici; the fix keeps the response and calls
  `.text()` on it. **Lesson: a fake must honor the platform contract,
  not just the happy shape** — closures survive destructuring, real
  undici does not.
- Verified live after the fix: `dQw4w9WgXcQ` → full metadata, 6 caption
  tracks, 61 cues, from the phone's own network.
- **pi-youtube-tools (eiei114, npm) rejected**: two of its three tools
  (video details, transcript) duplicate strictly worse versions of ours
  — 8,000-char transcript cap vs our 160K inline + file-backed range
  reads, 300-char description, needs a Data API key + quota, one
  transitive dep (`youtube-transcript-plus`), peer-pinned to pi 1.6.0
  (we run 1.8.0), and `/youtube:login` is a pi-TUI surface PiChat does
  not have. Its additive third, `youtube_search` (Data API v3, 100
  quota units per search → ~100/day free), is one GET — if the user
  wants search it gets built into `youtube.mjs` (BDD, no deps), key via
  `YOUTUBE_API_KEY`. **Awaiting the user: search wanted? API key
  creatable?**
- **Not live yet**: pi-serve was not restarted (never from inside a
  hosted session — `just restart` from Termux), so `watch_video` is in
  no session yet. After restart: verify the tool in a real chat, the
  "Watching a video…" labels, and link prewarm.

**youtube_search landed (896d1cc) — search without any key.** YouTube's
own `youtubei/v1/search` (same clients and session as a watch, no API
key), yt-dlp's `ytsearch10` behind it when every client sends nothing.
Up to ten hits, one per line: length, channel, views, publish time,
link. The tool ships the conservative guideline (search when the user
asks for videos on a topic; facts stay with web_search) — loosen only
if it under-triggers. Live on this phone: `kashmir documentary` served
10 full hits from the fast path in seconds. **Two live findings, both
spec'd first:** the four mobile clients answer search with
`compactVideoRenderer` (not `videoRenderer`) and carry length/views/
published in `runs` form, not `simpleText`; when YouTube refused
entirely, the yt-dlp fallback carried the query by itself. Restart
pending to reach sessions; when live, check the guideline's trigger
behaviour in a real chat ("find me a video about X").

## Status snapshot (2026-12-10)

**Dictation heat: measured, root-caused, duty fix landed; zipformer
chosen (2026-12-10).** Complaint: the phone heats whenever the voice
model runs; an earlier session blamed screen brightness — wrong. A 1 Hz
sampler (thermal zones, cpu freqs, per-process utime+stime and VmRSS;
script lives only in `$TMPDIR/voice-watch/sample.sh` — recreate, don't
look for it) caught a full ~3.8 min dictation:

- `parakeet-serve` (Parakeet TDT 0.6B v3 q8, 668 MB model, CPU-only,
  2 threads, spawned per dictation, gone ~10 s after the last pass)
  peaked at 765 MB RSS. Hottest CPU zone 50 °C at mic-open → **95–96 °C
  within 2 s of the first decode pass**, pinned there for the whole
  dictation, prime cluster throttling 3.3 → 2.4 GHz; ~58 °C again within
  seconds of decode stopping. Heat tracks decode, not the screen.
  pi-serve's node: ~15 s CPU in the window — noise. MemAvailable min
  2.37 GB — no memory pressure. **128.5 CPU-seconds** for the recording.
- Root cause: `nextPassDelayMs` (public/voice.js) gave a pass slower
  than the 500 ms rhythm a delay of 0 — back-to-back passes, decode duty
  ~100% while speaking. The 15 s window cap + 1.2 s overlap bound each
  pass; nothing made the phone cool between them.
- **Fix committed (b6fa321)**: `nextPassDelayMs = max(PASS_EVERY_MS −
elapsed, elapsed)` — a slow pass rests as long as it worked (duty
  ≤ ~50%), quick passes keep the 500 ms rhythm. Reaches the app on its
  next page load; **not yet verified with a real dictation on device**.

**Zipformer REJECTED on real dictation (2026-12-10 07:26) — voice is back
on Parakeet (9cc3016).** The user's first real take (25 s, natural speech
with fillers, phone mic, healthy level: peak 18k, rms 1.3k) came out as
"OKAM DASTING WHAT THE MORE DEARS PERFORM SLAKE ARE…"; Parakeet on the same
pcm: "Okay, I'm testing what the model performs like. Uh I can already see
there are some issues…" — near-perfect. The raw unsqueezed wav through the
zipformer is just as bad, so the pipeline is not the cause. Cause: the
model is **LibriSpeech-only** (960 h of read audiobooks; HF card → icefall
`Zengwei/icefall-asr-librispeech-streaming-zipformer-2023-05-17`). The
jfk smoke test that chose it was the wrong test. **Lesson: judge voice
models on the user's own takes, not clean samples** (the take is kept at
`$TMPDIR/user-take.pcm` — ephemeral). `src/zipformer.mjs`, the fetch
script and `zipformer-serve` stay: the sherpa-onnx install, C API wiring,
LD_LIBRARY_PATH fix and port are reusable for a better sherpa model. The
duty-cycle fix (b6fa321) is live on Parakeet and still unmeasured on
device.

**Voice engine: streaming zipformer (sherpa-onnx) — user approved
2026-12-10; all-caps accepted for now.** Q4 Parakeet was already tried in
a previous session and measured slower than q8 on this phone — do not
retry (dequant overhead; decode is compute-bound). Streaming whisper
tiny/base rejected as a half-step (autoregressive + per-chunk re-encode,
worse accuracy). Chosen: **sherpa-onnx v2.0.4 streaming zipformer English
int8**, drop-in for the live pass; the user wants to see how it performs
before any polish.

- Smoke-tested on this phone with the official prebuilt Termux binaries
  (`sherpa-onnx-v2.0.4-android-aarch64-termux-shared.tar.bz2`, 25.5 MB —
  CLI + shared libs + headers, no build): 11 s jfk.wav, 2 threads —
  **RTF 0.051** (Parakeet ≈ 0.3, per the comment in
  `tools/parakeet-serve.cpp` — ~6× less CPU), **peak RSS 144 MB**
  (Parakeet 765 MB), model 73 MB on disk, recognizer load 1.6 s,
  transcript near-perfect (2 slips in 20 words) but ALL CAPS, no
  punctuation; results and per-token timestamps print to stderr.
- Pins (sha256; probe artifacts sit in `$TMPDIR/sherpa-probe` —
  ephemeral, the setup step re-fetches): libs tarball
  `3f4332795bed6fccc0984fc19f715bf6858f0155d285148aa6a3158d6a0a6c31`;
  `encoder-epoch-99-avg-1-chunk-16-left-64.int8.onnx`
  `0d072fd4ef956294ba9db9e9a71a541ac70659095ec4934c8453d8b2fe740187`;
  `decoder…left-64.int8.onnx`
  `98da299f471e38bb4e1a8df579b8cc9122d6039576a77e357b3c60f17dd83b02`;
  `joiner…left-64.int8.onnx`
  `d944208d660d67c8d72cd2acaeac971fa5ceb8c80e76c1968148846fedd6e297`;
  `tokens.txt`
  `49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb`.
  Model files from HF `csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26`
  (resolve/main); tarball from the GitHub v2.0.4 release.
- Next session's build order:
  1. **DONE** `tools/fetch-sherpa.sh [dir]` (default `~/sherpa-onnx`,
     142 MB installed): libs tarball unpacked to `bin/ lib/ include/`
     (a `.libs.sha256` stamp records the verified archive; tarball not
     kept), model as `models/streaming-zipformer-en-2023-06-26/
{encoder,decoder,joiner}.int8.onnx` + `tokens.txt`. A wrong hash
     fails the run, nothing half-installed (spec'd in
     `test/toolchain.test.mjs` with a fake curl). Re-run verifies only.
     Installed on this phone; installed copy re-smoked: jfk RTF 0.050.
     Not in `just setup` — `src/zipformer.mjs`'s setup step will run it.
  2. **DONE** `tools/zipformer-serve.cpp` — `zipformer-serve -m
<model-dir>`, same line protocol as `parakeet-serve` (wav path per
     line → `{text, words:[{word,endMs}]}`; unreadable → `{error}`; empty
     wav → no words; blank line ignored). Fresh stream per wav, whole wav
     then 0.3 s silent tail + InputFinished, greedy, 2 threads, no
     endpointing. Word = tokens from a leading-space (or ▁) token on;
     `endMs` = last token's emission time ×1000. Spec
     `test/zipformer-serve.test.mjs` compiles it into
     `build/zipformer-serve-test/` (rebuilt when the source is newer) and
     drives the real binary on whisper.cpp's `samples/jfk.wav`; skips
     with "run tools/fetch-sherpa.sh" when the install or sample is
     missing. ~480 ms per 11 s pass after a 1.6 s load.
     - **Gotcha — must run with `LD_LIBRARY_PATH=~/sherpa-onnx/lib`.**
       Termux's clang driver hard-codes `-rpath=$PREFIX/lib` ahead of any
       `-rpath` given, and Termux's `onnxruntime` package (1.32, in
       `$PREFIX/lib`) shadows the bundled 1.28.2 → "cannot locate symbol
       OrtGetApiBase". No `patchelf` on the phone. So link
       `-lsherpa-onnx-c-api -lonnxruntime` (both, so the exe pins the
       soname) with no rpath, and the spawner (`serveEnv`, step 3) sets
       `LD_LIBRARY_PATH`. The stock `bin/sherpa-onnx` CLI needs it too.
     - **Raw-wav quirk, resolved for the real path:** on the raw jfk wav
       the serve says "…FOR YOU **AS BUT** YOU CAN DO…" where the stock
       CLI says "**ASK WHAT**" (tail length, endpointing, chunked feeding
       all ruled out). Through the port — `transcribeFile` squeezes long
       pauses first — the serve says "ASK WHAT" too. Not chased further.
  3. **DONE, LIVE** `src/zipformer.mjs` — `zipformerPaths(home)`
     (`~/sherpa-onnx`: `lib`, `include`, `model`, `models[4]`, `serve` =
     `bin/zipformer-serve`), `zipformerStatus` (same `{cli, model,
ready}` shape: `cli` = built serve, `model` = c-api lib + all four
     model files), `zipformerSetupSteps` (pkg clang+curl only if missing
     → `bash tools/fetch-sherpa.sh <dir>` → clang++ `serveBuildArgs`),
     `serveBuildArgs` / `serveEnv` (one source — the step-2 spec builds
     and spawns with them), `createZipformerPort` (same face as
     `createVoicePort`; passes go through `transcribeFile`, so a serve
     failure falls back to a parakeet-cli spawn when whisper.cpp is
     installed). `whisper.mjs` gained exports, no behaviour change:
     `createSetupRun({plan, runner})` (`createVoiceSetup` delegates),
     `toolsOnPath(env, tools)`, `createServeSession({serve, args, env})`.
     **Fixed on the way (pre-existing):** the serve child had no `error`
     listener — a serve binary that exists but cannot exec crashed
     pi-serve; now the pass rejects and falls back to the cli (spec in
     whisper.test.mjs). `src/main.mjs` wires `createZipformerPort`;
     swapping Parakeet back is that one call → `createVoicePort` with
     `tools/parakeet-serve.cpp`.
     - Live 2026-12-10 07:23: setup flow run for real (download step
       verified, serve compiled in ~1 s), `just restart` after checking
       no run/dictation in flight; `/api/voice` → ready; a jfk pass via
       `/api/voice/audio` + `/transcribe` → correct text, 22 words,
       2.1 s first pass incl. load (~260 ms for a 6 s window warm);
       `zipformer-serve` **146 MB RSS** (Parakeet 765 MB).
     - Correction to the heat notes above: nothing in the code stops the
       serve child after a dictation — it lives until pi-serve restarts
       (`createServeSession` has no idle timer). Fine at 146 MB idle.
  4. **Next:** all-caps kept (user's explicit call — no normalizer
     yet). A real dictation on device with the 1 Hz sampler (recreate
     `$TMPDIR/voice-watch/sample.sh`: thermal zones, cpu freqs, per-process
     utime+stime and VmRSS) to confirm the duty fix and the engine swap
     compound — compare against the Parakeet run: 95–96 °C within 2 s,
     128.5 CPU-s for ~3.8 min.

## Status snapshot (2026-12-09)

**One plan — GLM Coding Pro; Kimi gone (2026-12-09).** The user dropped the
Kimi subscription and moved to GLM Coding Pro. Each mode keeps a ranking
of its own; both are, for now, the user's order: **GLM-5.4 · High** (the
default), GLM-5.3 Flash · Max, GLM-5.4 · Medium, GLM-5.3 Flash · High.
The user is trying 5.4 · High in conversation; if it proves too slow
there, Flash · Max moves first in `CHOICES.conversation` — a one-line
reorder. **GLM-5.3 (not Flash) is out for good** (user: not useful; it is
also the dearest model on the plan and text-only). **Needs `just
restart`** — until then the running server serves the old choices route;
the UI sends the choice in force on every create, so new chats are right
regardless.

- Facts measured: plan level `pro`, read live from
  `open.bigmodel.cn/api/monitor/usage/quota/limit` (raw key or Bearer):
  12,000 credits / 5 h, 60,000 / week; the reply also carries
  `percentage` and `nextResetTime`. Credit multipliers per 10k tokens
  (input / cached / output; docs.z.ai/devpack/overview): GLM-5.4
  4.6 / 1.1 / 16, GLM-5.3 6.9 / 1.7 / 24, 5.3-Flash 1.15 / 0.28 / 4 — a
  promo rate, half its usual 2.3 / 0.56 / 8, until 2026-12-24. Off-peak is
  half price: everything but Mon–Fri 14:00–18:00 UTC+8 (11:30–15:30 IST).
  One quota for every model on the plan: 5.3 costs 1.5× 5.4 per token,
  Flash ¼ until 12-24 and ½ after — drop the promo clause from Flash's
  note in `model-plan.js` once it lapses.
- The user's own use since 11-20 (3,375 GLM calls): credits are dominated
  by the cached context re-read each call — 5.4 at ~61k cached ≈ 8.9
  credits/call, 5.3 ≈ 14.1, Flash 2.9–5.2. The last week (≈ 8.4k credits,
  mostly Flash) would be ≈ 30k on 5.4 and ≈ 47k on 5.3: the weekly cap is
  the one to watch. 5.3 is the dearest choice on the plan and text-only —
  dropped at the user's ask.
- `public/model-plan.js`: `CHOICES` is `Record<ChatMode, readonly [Choice,
...Choice[]]>`, each mode's list built from four named choices; `PLAN`
  names the plan; `defaultChoice(mode)` is the mode's first; `choiceOf`
  / `quotaHit` / `sameChoice` stay. Gone: `fallbackChoice` and the Kimi
  quota regex. A model appears only at the efforts chosen for it — the
  user never picks an effort.
- `src/quota-fallback.mjs` → `src/quota-book.mjs`: the book stays (it
  drives the sheet's "limit is used up · back at HH:MM"); the extension is
  `quotaWatchExtension`, hooking only `message_end`. No model switch, no
  carry-on, no Kimi usage page.
- Server: `GET /api/models/choices?cwd=` answers
  `{ mode, choices, default, out }`; a new chat with no choice starts on
  its mode's first, out of quota or not (nowhere else to go).
- Sheet: a flat list per mode under "Best for project work first" /
  "Best for conversations first"; each note says what the choice is for
  and what it costs against the default; rows dim while the plan is out.
- pi: `~/.pi/agent/settings.json` → `zai-coding-cn` / `glm-5.4` /
  `defaultThinkingLevel: high` (read back through `SettingsManager`).
  **New `~/.pi/agent/models.json`**: `modelOverrides` for
  `zai-coding-cn/glm-5.4` sets `thinkingLevelMap.medium: "medium"` (the
  full map — an override replaces it; `max` stays opt-in). pi's catalog
  hides medium for the GLM coding models, and pi-ai's `clampThinkingLevel`
  would silently run "medium" as high. Verified: the registry offers
  low/medium/high/max for 5.4 (Flash keeps low/high/max — its API has no
  medium); `setThinkingLevel('medium')` sticks through the SDK; the
  endpoint takes `reasoning_effort: medium` as its own tier (reasoning
  tokens on one prompt: low 51, medium 80, high 312). Not repo-managed —
  a fresh device needs it again.
  **`auth.json` still holds the `kimi-coding` key** — a protected file;
  the user removes it with `/logout` in pi.
- Specs: model-plan (11: both modes' order, a ranking per mode, no 5.3,
  effort pairs, cost note, `choiceOf`, `defaultChoice`), quota-book (4),
  server (default choice, choices route with `cwd`), state (`choiceMode`,
  chip on home, the default held while out of quota); the runs specs'
  fake session now ends on `DEFAULT` (5.4, sees photos), so the
  photo-refusal specs set the text-only model first. `just check` green
  (1,148 node specs, JUnit, APK). Seen: the sheet in the live app and on
  device with three rows; the four-row sheet only in headless fixture
  shots (`build/shots/models-*-09.png`, both modes, `?out`) — the app was
  in the background. **Still to see on device**: the four-row sheet, and
  a real chat on GLM-5.4 · Medium after the restart.
- Effort data (public, KingBench 4 — one reviewer, six app builds, /60):
  GLM-5.4 Low 25.2, Medium 24.1, High 28.8, Max 33.2; GLM-5.3 27.5;
  Claude Opus 5.5 34.7. On a short 25-check probe Low passed 25/25 and
  High/Max 20/25 (overthinking timeouts). 5.4 · Max is the tier near
  Opus 5.5, at the price of "marathon thinking" (output at 16×).
- Not done: the sheet does not show quota left — the endpoint above has
  it; offered to the user.

**Composer breathes; the chip loses its chevron (2026-12-09, later).**
User: now the chip stands as tall as the buttons, the expanded composer
feels congested — the draft sat 4 px above the button row. Built:
`.composer-shell` top padding space-3 → space-4, `.composer-bar` gains
`margin-top: var(--space-2)` (compact mode lays the bar out as
`display: contents`, so it is untouched); the model chip drops its
chevron — the pill already reads as a button. Measured on device through
`test_app`: draft-to-bar gap 4 → 12 px, room above the draft 12 → 17 px,
box 88 → 101 px tall; the chip holds one icon. Two shell specs pin it
(red → green). New fixture `tools/visual/composer.html` (expanded by
default, `?compact` for the resting layout; it joins `screenshot_app`'s
list only after the next restart). **Not yet seen by the user on device**
— the CSS reaches the app on its next page load. Next if asked: a
two-line minimum for the empty draft (`fitTextarea` and `.dictation-text`
must keep the same box). User-verified on device the same day: dictation
keeps recording across app switches, message intact.

**A touch more opaque box, red recording, one Stop (2026-12-09, later).**
`--surface-alpha` 98% → 99% in tokens and the composer's own 96% override
is gone, so the box and the flyout tops share one value by construction
(no menu can be more see-through than the box). `.round.mic.recording`
is `--destructive-subtle` / `--destructive` again (it had become a plain
stop square in 8384c37). `sendButtonMode` never stops a reply while the
mic records — the mic is the one Stop, send still sends the dictation.
Measured on device: box alpha 99%, one "Stop dictation" in the bar over a
streaming reply.

**Rail off the icons; the agent's commands draw like the composer's; tool
photos square (2026-12-09, later still).** User screenshots: (1) a line
ran through every step icon — the rail started at the icon's centre and
its "mask" (an unpositioned icon's background) paints under a positioned
line. Now the rail runs from below its own icon to just above the next
one (3px of air, offsets pinned on a 40px head; `.step-head .icon` is
pinned to the head's first line — `align-self: flex-start` plus a margin
— so a wrapped head cannot move it); the mask is gone. (2) A failed bash
step was a wall of pink: red title over red output, the command
indistinguishable from the error. Now a bash step expands into the card a
command from the composer gets (`shellRun`, one builder for both; the
`thought` fixture's bash result carries pi's exit line). The whole
command wraps in the card's head (capped at 12rem, scrolls), the output
stays neutral, and only the status is red: `exit N`, read by
`shellOutcome` (conversation.js) from pi's trailing "Command exited with
code N"; `failed` when a refusal carries no code; a tick plus the time
when it worked. The step's title stays one line when expanded
(`.step.open .step-title:not(.mono)`). (3) A photo a tool hands back is
a square thumbnail again, three to a row, `object-fit: cover`, tap opens
it whole — the squares came in with the metro commit (5ad210e) and left
with its revert (0d82b09). 8 shell specs + 4 conversation specs, red →
green; `just check` green (1,159 node specs). Headless only so far
(`build/shots/t3-{thought,screenshot,shell}-09.png`): **still to see on
device** — the rail across a run of collapsed steps and the bash card's
head (the app was in the background).

**Command card, second pass (2026-12-09, noon).** User: the command folds
to one line and opens on tap; no tick and nothing spinning — "Running…"
stands where the output goes until it arrives; a long press anywhere on a
command card copies command + output, as a long press on a thought copies
it; your own photos are the same squares. Built:

- `shellRun` takes `commandKey` / `commandOpen`; the command line is a
  `data-toggle` of its own — `c<row>:<step>` inside an activity row,
  `s<row>` for the composer's — and `stepPrint` and the shell row's print
  carry the flag, so the row rebuilds when it folds or opens. `.shell-command`
  is `nowrap` + ellipsis; `.shell-run.command-open .shell-command` wraps,
  capped at 12rem.
- Status: `exit N · time` (red), `failed`, `stopped`, the bare time, or
  nothing; while running with nothing printed, `p.shell-waiting` says
  "Running…" (plain).
- `commandCopy(segment, step)` (conversation.js): the command, then what
  it printed as the card shows it. app.js gains the `command` press
  target (`.transcript .shell-run`; step read off the command line's
  key), confirmed by a haptic like a thought.
- `.message.user .photo` is the tool thumbnail rule; the `:only-child`
  and `.wide` rows are gone.
- 5 shell specs + 6 conversation specs, red → green; `just check` green
  (1,168 node specs). Headless: shell + photos fixtures
  (`build/shots/t4-*-09.png`). **Not exercised on device**: the tap on
  the command line, the long-press copy, the "Running…" line.

## Status snapshot (2026-12-07)

**Live labels + "Thought for Ns" — finished the dead session's work (2026-12-07,
evening).** The previous session died with the tree broken: it added
`liveLabel` to conversation.js and imported it into render.js without
deleting the local there — duplicate declaration, the render module did
not parse, every page blank; it chased the blank fixture shot as a state
bug and never ran `node --check`/tsc. Finished spec-first from its
transcript's design: `liveLabel` (conversation.js, pure, four labels
only — every halt is Thinking…, a running tool names its work: Running a
command / Reading a file / Editing a file, never the command text),
render.js imports it. The live row keeps its edits' diff counts
(`activityChanges` was already in the print). "Thought for Ns":
`createThinkingTimer` (pi-sessions.mjs, clock injected) wraps the wire
stream and emits `thinking_end {index, durationMs}` at the next
block/message boundary and on settle, so an abort cannot leave a timer
open; the fold lands it on the thinking block (`durationMs`), surviving
finalize; `thoughtLabel` says "Thought for 2.1 seconds" (tenths when
needed; old transcripts stay "Thought"); the closed row says it, summed
across the row's thoughts, while the inner step head stays plain
"Thought" — the time lives on the row only; the print carries it at the
row level. Live proof: a disposable
session prompted over the API mid-capture streamed exactly one
`thinking_end` — note durations exist only on live streamed replies; a
reply replayed from the stored transcript (a restart mid-reply, a chat
reopened later) has no per-block times to show. Second blank-shot cause found in the edit
fixture itself: a top-level `return` in the inline module script
(?live branch) — a parse error that blanks the page; rewritten as
if/else, `edit` joined the `just visual` loop, and the thought fixture
streams a timed turn. Both shots verified on-device headless.

**Stale live row fixed + steps lose their card (2026-12-07, afternoon).**
Reviewing the paced-streaming work surfaced a regression from keyed row
reuse: the print did not capture live-ness, so when answer text started
streaming after an activity row, the row was kept with its live DOM —
spinning dots and "Thinking…" for the whole answer. Fixed spec-first:
`transcriptPrint(laid, shown, liveIndex)` marks the live row's print
(`state.js` passes the last row's index while streaming), so the row it
leaves behind is rebuilt. Also fixed the stale docstring above
`trailingNodes` (still said "Thinking…").

**DeepSeek-style steps (user, 2026-12-07):** the expanded steps list is
no longer a card — `.steps` lost its background/border/radius, and a
1px timeline rail (`.step:not(:last-child)::before`, masked behind each
icon) connects the steps, spanning expanded bodies exactly. Thought text
expands bare onto the chat surface (dimmed `.thinking-text`, unchanged);
tool output and diffs keep a card, now `var(--card)` since the old
`var(--background)` vanished on the bare transcript. Pinned by three
shell specs; `thought` fixture now interleaves thought → tool → thought
with the thought and the tool expanded. The "Thought for Ns" elapsed
label landed the same evening (snapshot above).

**Kimi halt + burst — fixed: paced streaming + keyed row reuse (2026-12-07).**
The previous session's diagnosis stood: answer/thinking deltas dirtied the
whole transcript, so every release re-parsed all markdown and the main
thread fell behind — frames coalesced into one giant paint (the burst), and
nothing painted in between (the halt). Two slices, both spec-first:

- `public/pacing.js` — `createPacer`: deltas queue and release on a 16 ms
  cadence, `releaseChars` = max(4, ⌈remaining/6⌉) characters per tick, so an
  upstream burst paints as even progress. Non-delta events flush first
  (order never rearranged); `drop()` on detach/re-attach — the server
  replays the buffered run on reconnect, so stale pending deltas must not
  apply twice. Wired in `app.js`'s attach loop.
- Keyed row reuse — `reusedRows(previous, next)` in `conversation.js`
  (pure, specced): a row whose print is unchanged at its position keeps its
  DOM; another session or a status change keeps nothing. `render.js` builds
  per-row groups (`transcriptRows`), retags `data-segment`/`data-enter` on
  kept rows (indices shift), rebuilds only the rest, and `applyEntrances`
  now clears a kept row's finished entrance. A streaming delta remakes one
  row instead of the whole transcript.
- `tools/visual/stream.html` — drives the real render path with lumpy
  bursts through the real pacer; `window.__stream` counts kept/built nodes
  per paint. `?fast` finishes inside ff-shot's quiet window for `just
visual`. On-device run pending (app must be foreground).
- Deliberate: the live row still re-parses its own markdown per release —
  now the only per-delta cost, bounded to one row. DeepSeek-style thought
  structure and the "Thought for Ns" label remain filed below (item 10).

## Status snapshot (2026-12-06)

**Model choices + quota fallback — server BUILT (6a4cf4e), UI next
(2026-12-06, night).** User asks: no separate effort picking — offer
model+effort combos ranked by intelligence and session length, separate
for conversation and project; per-mode defaults; on a plan's quota limit,
switch to the other plan automatically.

- Facts measured: both plans list their models at `GET {baseUrl}/models`;
  Kimi `kimi-for-coding` = K2.8 Preview, plan also has k3, k3-256k,
  k3.1-pro(-highspeed, 2× cost), kimi-for-coding-highspeed. One Kimi quota
  for all models (`/coding/v1/usages`: 5 h window + monthly); 362 turns at
  ~117k context used one whole 5 h window. GLM Lite: 2,000 credits / 5 h,
  10,000 / week (`open.bigmodel.cn/api/monitor/usage/quota/limit`);
  credits = (in×m + cached×m + out×m)/10k, GLM-5.4 4.6/1.1/16, GLM-5.3
  6.9/1.7/24 (dominated by 5.4), 5.3-Flash 1.15/0.28/4; off-peak half.
  **Both plans filter politics** (Kimi `content_filter`, GLM code 1301 on
  a plain Tiananmen/Taiwan question) — neither is uncensored.
- `public/model-plan.js` ranking: project K3·High, K3.1 Pro·High,
  GLM-5.4·High, GLM-5.4·Max, K2.8·High, 5.3 Flash·Max; conversation
  5.3 Flash·Max (user pick after measuring: ~2.6 credits/turn vs ~9 for
  GLM-5.4·High, 0 errors in a 72-turn research chat; 2× slower), K3·High,
  GLM-5.4·High, GLM-5.4·Max.
- `src/quota-fallback.mjs` (pi extension): Kimi 429 → switch during pi's
  retry backoff (verified live: K3 → GLM-5.4, "pong" in 6.7 s); GLM 1308
  (pi does not retry) → `agent_before_settle` carries on with a hidden note
  (verified with a local stub provider). Book resets on server restart.
- Server: `GET /api/models/choices?cwd=`, new chats without a model start
  on the mode's best choice, model switch takes `{provider, id, thinking}`.
- **Not yet**: the UI still sends pi's settings default (`kimi-for-coding`)
  on new chats and shows the old sheet + effort row. Next: render the
  ranked-choice sheet (`~/shared/renders/model-choices/round1`), then
  build it, send `choice` on create, show the switch in the transcript
  (the failed reply's error row stays in pi's transcript).

**Visual mode round 6 + two-size header (2026-12-06, later still).** User
asks, built and specced, not yet tried on device (reload the app):

- **Anchor**: `Pick.anchor` = the first word picked; it stays picked and
  is underlined (`text-pick-anchor`); the moving end's word is tinted
  deeper (`text-pick-end`, no longer underlined). Moving back past the
  anchor flips the moving end, so dragging up/left grows the pick above
  it (`moveBy`, `jumpTo`); by character the end may narrow into the
  anchor first. `swapEnds(text, pick)` anchors the word at the far end.
- **Ask pi refers, never re-sends**: `toMarkdown(nodes, { refer: true })`
  writes photos as `[photo 2 of the 3 I sent with "…"]` / `[the image
from your tool result]` and documents as `[my document x.pdf, sent
earlier]` (same session, pi has them). Copy keeps `![photo]()`.
- **Long press**: 550 ms to start Visual mode (`PICK_PRESS_MS`; others
  stay 450 via `createLongPress({ delayOf })`); a drag after a long press
  or during a pick never claims the drawer (`pressedThisTouch` guard in
  `moveDrawer`).
- **Clean screen in Visual mode**: `#app.visual-mode` fades the header,
  hides code/reply copy buttons, dims tool rows (thought text stays).
- **Header**: back to 72 px (`--header-h` 4.5rem) as the large size;
  `.app-header.compact` tucks in, transform/opacity only (user: text
  scaling was "too jumpy", wanted a subtle tuck): the bar rises 16 px
  (72 → 56 px), buttons and title slide to centre at full size, the
  subtitle tucks up behind the title and fades; shell spec forbids
  `scale` there. `headerAfterScroll` (scroll.js):
  24 px one way while the finger/fling holds the chat — down → compact,
  up → large; large at the top and on opening a chat; compact when a
  reply starts streaming. The change is not scroll-linked: one 420 ms slide (`--ease-slide`,
  ease-out quint, no overshoot — the spring was "too bouncy" and its
  overshoot let the chat peek through a 1 px gap above the bar), bar
  and contents together (stagger dropped), all on `will-change:
transform` layers. The raised bar
  casts its fill 1rem above its top edge so no movement shows a gap. The
  size only changes once the scroll settles or the reader has asked for
  it for `HEADER_HOLD_MS` (1 s) — `headerShown` in scroll.js; fast
  back-and-forth never animates (user: a 1–2 s delay is fine). Renders: `~/shared/renders/header-height/`,
  `~/shared/renders/visual-mode/round5/`.

**Visual mode round 5 — careless-proof trackpad, markdown picks, thought
text; header 56 px; streaming follow (2026-12-06, later).** User asks:
"idiot-proof" selection (a misplaced finger that moves selected a lot,
and moving back was a hassle), picks over code/photos copy as markdown,
picking in thought blocks, a smaller top bar, and following a reply that
is still streaming when a scroll stops on it. Built, specced, not yet
tried on device (web only, no APK needed; reload the app):

- `trackpad.js` rewritten: 8 px slop before anything steps; axis lock
  (off-axis needs 24 px and 2× the on-axis travel since the last step);
  char/word at once, sentence/paragraph unlock one at a time after
  100 ms of held speed; every step is a mark on the path and moving back
  past a mark's middle **retraces** it (finger back at the start = the
  pick the touch began with); char steps in the last 50 ms before lift
  are retraced; `tapped()` = < 300 ms and never left the slop. app.js
  keeps `slidePicks` (pick before each step) for retracing.
- A tap while picking acts only if clean (`tapped()` and
  `press.takeClick()`): the lift of a slide / long press / resting
  finger no longer jumps or ends the pick (GLM's 03:18 session suspected
  the lift killed press-and-drag picks; never confirmed on device). A
  long press while picking no longer restarts the pick.
- `pickmarkdown.js` (pure, specced) + `pickedMarkdown` in textmap.js
  (reads the live DOM clipped to the range — never `cloneContents`, a
  cloned photo would decode again each repaint). Markdown only when the
  pick reaches over a code block, photo (`![photo]()`), table or document
  (`[name]()`); a pick inside one code block stays raw code. Copy and
  Ask pi use it; the strip says "Markdown · N characters". Code blocks
  carry `data-lang`. Checked in headless Firefox on the chat fixture.
- `PICKABLE` (exported from textmap.js) includes `.thinking-text`; a long
  press on open thought text starts a pick.
- Header shrunk to 56 px — superseded by round 6's two sizes.
- Scroll settle: if the reply is streaming and its last text block (or
  open thought) shows between header and composer (`seesStreaming` in
  scroll.js), glide to the bottom and stay pinned; otherwise stay put.

**In flight 2026-12-06 — every animation at 120 fps (user ask).** Measured
with the bench in the real app (OnePlus 13, CPH2691, Android 16, WebView
157): rAF frames at a 16.6 ms median, so the app ran at 60 Hz. Built
`RefreshRate` + `ShellActivity.askForFullRefreshRate` (window prefers
the fastest mode at the current resolution; JUnit spec). **Needs the new
APK** (`~/shared/outbox/pichat-120hz.apk`), then re-measure. Next, by evidence: time
frames during the tray morph and the drawer (bench script: a `run` step
that times rAF around clicks on `Add` / `Close` / `Open menu`). Suspects
for missing 8.3 ms: the composer morph animates `height` (plus
`--composer-h` re-laying the transcript every frame), disclosures animate
`grid-template-rows`, the document bar `width`. Plan: rebuild those with
transform/opacity only, and a spec that pins app.css animations to
transform/opacity/filter.

**Measured on the 120 Hz APK (2026-12-06):** taps reach 8.3 ms frames, but
the refresh manager still flips between 60 and 120 (one run had the tray
at a flat 16.7 ms); tap handlers run 0–2 ms (Event Timing), so drops are
rate switches plus layout. Then built: the WebView votes for the high
frame-rate category (API 35+, reflective) and its own long-press haptic
is off (the user felt two buzzes per long press). **Needs
`~/shared/outbox/pichat-120hz-2.apk`**, then re-run the touch bench.

**Visual mode round 4 (2026-12-06):** the bottom trackpad left no room to
slide down → the whole chat is the trackpad in visual mode (user's pick
over hold-to-repeat): transcript touch handlers drive the same tiers,
`.transcript.visual { touch-action: none }`, a slide may begin mid-touch
right after the long press (press-and-drag). Strip: swap · status · copy ·
Ask pi. Not yet benched on device (`flow4.js` pattern: touches on
`.transcript`).

**Visual mode (text picking), round 3 (2026-12-06):** user named it
visual mode (Vim). Trackpad speed tiers (`PICK_TIERS` in app.js, smoothed
speed in trackpad.js): < 0.12 px/ms char (9 px), < 0.5 word (14 px),
< 1.2 sentence (22 px), else paragraph (30 px); lines 22 px. `moveBy(text,
pick, steps, size)`; `boundaryOf` adds `char`; motor pulse `char` =
PRIMITIVE_TICK. The chat stops snapping to its bottom while picking
(`followsBottom()`), so the view follows the moving end up and down; a new
pick is revealed above the strip. Strip: one slim row in the composer's own material (75% alpha was "too translucent") (swap ·
pad with "Visual · N characters" · copy · Ask pi). User feedback driving
it: selection hidden behind the big opaque card. Bench script for the
follow-scroll check: tmp `flow3.js` pattern (long press, slide up 22×11 px).
**Needs `~/shared/outbox/pichat-select.apk`** for the char tick.

**Text picking, round 2 (2026-12-06, after the user's first try):** no
auto-copy (round Copy button copies + ends); trackpad also moves by line
(22 px, `lineOffset`/`caretRect` in textmap.js keep the column; words
14 px); chips and Message removed; **Ask pi** quotes the pick (`asQuote`)
into the composer and focuses it (user said "directly sends it in a new
message" — built as quote + keyboard; offered to auto-send instead).
Haptics: selection steps drive the Vibrator with composition primitives
(word CLICK 0.7, sentence CLICK 1.0, paragraph THUD; EFFECT_* fallbacks),
VIBRATE permission. **Needs `~/shared/outbox/pichat-select.apk`.**
Vertical slide not yet benched on device.

**Text picking — BUILT 2026-12-06 (cfbb510, fixes 6d3071b).** Bench on
device (synthetic touches): long press picked "What", a 60 px slide moved
the end 4 words, Sentence grew to 187 chars, highlight painted. Found and
fixed there: the page clipboard refused the long press's copy (no user
activation while the finger is down) → all copies go through
`PiChatShell.copy` (ClipboardManager), `clipboard.js` falls back to the
page's; and the pick was painted before the transcript rebuilt. Real
finger feel not yet tried.
User asks: picks copy themselves (terminal style); select in place in the
chat; long press starts; layout `pichat-select/round1/panel.png`; haptics
firm up with the boundary passed. Pure: `textpick.js` (word/sentence/
paragraph stops via Intl.Segmenter, moveBy reports the strongest boundary
crossed, grow, swapEnds, jumpTo), `trackpad.js` (14 px per word),
`textmap.js` `flatten` (blocks joined by \n, table cells by \t). DOM:
`buildTextMap`/`rangeOf`/`offsetFromPoint` (per-character rects, only in
the touched message). State `textPick: { pick, copied }`; Back ends it.
Painted with the CSS Highlight API (`text-pick`, moving-end word
underlined via `text-pick-end`) — headless Firefox lacks it, so fixture
shots show no highlight; check on device. Haptic kinds word/sentence/
paragraph → TEXT_HANDLE_MOVE / CONTEXT_CLICK / VIRTUAL_KEY (**needs
`~/shared/outbox/pichat-select.apk`**). Copy on pad lift, chip, tap, start;
Message copies the whole message (`messageText`). Removed: message menu
(Copy / Select text), select-text sheet, markdown `select` mode,
`.selectable`. Device checks: long-press start, slide feel (step width),
haptic strengths, highlight colours, auto-scroll of the moving end.

**Menus, decided 2026-12-06:** no menus grow out of the composer (the user
rejected round 6, and a × in the composer read as "stop the reply"). Every
menu is a bottom flyout on the **flyout surface**: solid (100%) at the bottom, fading to exactly the chat box's opacity (`--flyout-alpha-top: var(--surface-alpha)`, 98%) at the top. User rule: no point of a menu may show more background than the chat box (40% and 85% tops were too transparent). Applies to: long-press
menus, model switcher, usage, + menu, folder picker (38e199d). Menus have
no × (tap outside / Back). Search, trash and select-text are full panels
and keep their × for now. Fixed: the compact composer's + and send sat 4px
low (an empty tray grid row). The 120 Hz APK verified: taps hold 8.3 ms
frames, idle drops to 60 Hz; single slow frames remain on tray/drawer
open (layout-animated height, grid-template-rows) — next.

## Status snapshot (2026-12-05)

**Resume with Next → 5, step 3 (PDF)** — user will start it in a new session.
Steps 1 (photo standard size + instant photo chips via a worker) and 2
(Document picker, upload store, text documents, cards) are built and
committed; **not yet live on device** until the user runs `just restart`
(device checks listed under Next → 5). Then **Next → 1b** (prompt pieces),
**Next → 2** (memory). **Verified on device 2026-12-04:** the drawer drag
("works perfectly"). Everything below is committed and `just check` is green
(749 node specs, 63 JUnit). **Production, single user (2026-12-04)**: the user lives in the app —
gesture/scroll feel regressions are outages; leave the server running (restart from a Termux
shell only). **Verified on device 2026-12-03**: screenshot
bridge end to end — plain `screenshot_app` capture of the live app and
a `models` fixture capture (iframe up + taken down, real fonts, PixelCopy
path); user sent a real 3-photo message (delivery + transcript render
OK). **Still waiting on the user**: photo preview gestures
(tap/long-press, pinch, swipe) — nothing on device exercises them yet.

**On device 2026-12-04:** the vendored fonts and the scroll-to-bottom
button were seen working in the user's screenshots ("looks so good").
Not yet confirmed on device: queued mid-reply sends + Stop handing them
back, and whether mode awareness changes how GLM treats conversations.

**Measuring 2026-12-05 → 2026-12-19 — edit tool success rate and tokens:**
User restarted 06:49 IST with the grouped-calls version; measure two
weeks. `just edit-stats` (src/edit-stats.mjs + -cli.mjs, read-only)
reports per phase — pi's edit baseline, flat one-call-per-turn (06:17–
06:49), flat grouped (from 06:49) — edit success, failure kinds, loose
matches, bash edits refused, changes per edit turn, tokens and pi's cost
estimate. Add a phase in the CLI whenever the edit tool changes. Baseline:
468 edit calls, 85.0% success (not found 33, refused 29), 2.18 changes per
edit turn, ~50k context per change, edit turns 24% of context. Check-ins
scheduled for 2026-12-12 and 2026-12-19.

**One-week check-in 2026-12-12** (grouped phase, 1,589 edit calls, five
models): success 94.6% overall — glm-5.3-flash 95.8%, glm-5.4 96.6%,
kimi-for-coding 98.7%, k3.1-pro 100% (10), k3 83.3%. Not-found misses
recover 31/31 (29 on the very next call) and ambiguity 3/3 — the
nearest-text error works. What failed to recover: bad arguments, 22 of
39 — all 24 path-only calls are k3 (it says it will fill the values in,
then sends path alone again; loops of 4, 3 and 17, the 17 in a chat also
run in the pi CLI, whose built-in edit takes an `edits` array, so its
history held two edit schemas). Also: newText without oldText meaning a
new file (every traced case — the next call created it), one glm-5.4
response writing four whole files that hit the output limit (pi ran none
of them), and 2 pi-CLI sessions on pi's built-in edit. Tokens: per change
~102k context vs ~50k — edit turns now sit in longer chats (181k vs 109k
context), and glm-5.3-flash groups little (1.30 changes per edit turn;
40% of its edit turns are followed straight by another edit-only turn;
glm-5.4 2.48). The $84 cost estimate is mostly glm-5.4 ($35.60) and k3
($26.02), not the tool. Fixes (phase "plus grouping tip…", from 14:00Z,
needs `just restart`): a broken call gets both call shapes filled in for
its path, and from the 2nd in a row a plain "the text did not reach the
tool — do not resend the same call"; newText alone creates a missing
file (an existing one is refused, not wiped); after two edit-only
responses in a row the result tips once per prompt to group edits; a
guideline puts long whole files one per response. Checked in real pi
with the faux model. Open, for the user: pi CLI sessions still get pi's
built-in edit.

**Done 2026-12-05 — edits grouped per response to save turns (live since 06:49):**
Token check (logs): edit turns are ~20% of turns and ~24% of input
tokens; a turn re-sends ~109k context tokens (mostly cached). Old batches
carried ~2.2 changes per turn, so one change per call and per turn would
cost roughly +15–20% input overall; per change, call size is the same
(batching saved ~25 tokens/change), and the tool definitions are ~480
chars smaller than pi's edit + write. The edit description and
guidelines now ask for several edit calls in the same response (spec in
`test/edit-tool.test.mjs`). Real GLM-5.3-Flash run outside pi-serve with
the working tree: 3 cart.js edits in one turn, 2 new files in the next,
0 errors.

**Done 2026-12-05, later — the edit tool cut to one flat shape (live since 06:17):**
User ask: "so simple agents cannot make a mistake"; why does GLM send
broken arguments? Logs: 2,309 tool calls, 3 with broken arguments — all
`edit`, all inside the nested `edits` array (one shows GLM's native
`</arg_key>…<arg_value>` call format leaking into the JSON); bash, read,
write (flat strings) never broke. Failure rate by shape: write 0% (111),
edit with 1 change 5.3% (245), 2 changes 13.8% (94), 4+ 16.3% (49).

- **Surface is four strings**: `path`, `oldText` and `newText` to
  replace; `path` and `content` to write a whole file (creates with
  folders, or replaces). One change per call. Gone: the `edits` array,
  `all`, `{ text, after | before }` inserts, separate create/rewrite.
  Results say Created / Rewrote / Edited. Missing newText is an error
  that names it (not a silent delete).
- **Habits from other tools still land**: prepareArguments folds
  `edits` arrays/objects/strings (one change → flat; several → applied
  in order, all or nothing — pi keeps the extra field, checked live),
  `file_path`, `old_string`/`new_string`, `old_str`/`new_str`,
  `create`/`rewrite` → content. The withdrawn `write` now errors.
- Engine is one `replaceText` (exact, then loose; nearest-text misses;
  already-applied and no-op answer "No change").
- **Verified**: `just check` green, and a faux-model session through
  real pi 1.7.0: flat edit, legacy batch, Claude-style names, create
  with folders, a miss showing current lines, missing newText named,
  sed -i refused. **Verified live 2026-12-05** after `just restart`: a
  real GLM-5.3-Flash chat (scratch folder, chat trashed after) did a
  rename + logic change, a JSDoc insert, an append and a new test file
  in 4 edit calls — all flat (oldText/newText, content), `~/` paths, 0
  errors, 0 bash edits; inserts via the anchor-line pattern; its test
  passed.

**Done 2026-12-05 — the edit tool made dependable (needs `just restart`):**
User ask: editing must work every time — no "changed since you read it"
refusals, no breakage after `just fmt`; edit is the one tool for editing.
Evidence first: 579 logged edit calls, 70 failures (12%) — ~20 guard
refusals, 21 misses where GLM had viewed the file via `sed -n`/`grep -n`/
`cat`, ~10 misses from remembered text after `just fmt`/tests; plus 42
bash edits (sed -i, `python3 - <<EOF` rewrites, `cat >>`).

- **Text is the anchor** (`src/edit-ops.mjs`): no read-first or stale
  refusals (anchored-edits rule and read-guard removed). Exact match
  first, then loose — whitespace/indent/line breaks (a space kept only
  between two words), trailing commas before a closing bracket,
  typographic quotes/dashes — unique either way; loose replacements are
  re-indented when only indentation differs; the result notes loose ops.
- **Misses teach**: a not-found error shows the current lines nearest to
  oldText (word-similarity window), numbered, plus "the file changed
  since this session last read or edited it" when it did; ambiguity
  lists every occurrence's line; a failing batch says nothing was
  written. A change already in place (oldText gone, newText present
  once) and a no-op edit answer success "No change", so retries are safe.
- **Inserts anchor on text**: `{ text, after | before }` insert whole
  lines next to the anchor's line; `{ text }` appends. `line` numbers
  are gone (stale after any reflow) and refused with the replacement.
  A trailing newline on text no longer adds a blank line.
- **Paths**: `~` expands to home like pi's read (it used to resolve to
  `<cwd>/~`, and `create` would have made a literal `~` folder).
- **Bash guard** (`src/edit-bash-guard.mjs`): only regular files outside
  /dev, /proc and the temp dir count — `>/dev/null`, `&>/dev/null` and
  `tee /dev/stderr` were refused before. Now sees multi-line commands,
  `&`, subshells/groups/backticks, `do`/`then` bodies, wrappers (env,
  VAR=, sudo, timeout, xargs, find -exec, fd -x), `sh -c` strings,
  `sed -i.bak`/`--in-place=`/`-Ei`, `perl -i.bak`, `awk -i inplace`,
  `x>file`, `>|`, `&>`, follows `cd`, skips heredoc bodies, and refuses
  inline interpreter scripts that both read and write a file. Over the
  42 logged bash edits it refuses 38; the 4 allowed write temp files.
- Windows line endings deliberately not handled (Termux only).
- **Verified**: `just check` green (676 node specs, 63 JUnit, APK), and
  a scripted faux-model session through real pi 1.7.0 with both
  extensions: tools are read/bash/edit, `write` is "not found", sed -i
  and an inline node rewrite refused, `>/dev/null` allowed, diffs
  rendered, a miss shows the current lines. **Not yet verified live**:
  `just restart`, then a real GLM session.

**Done 2026-12-04 — one standard edit tool, enforced (needs `just restart`):**
User ask: agents must edit through one standard edit tool, never through sed —
bash edits don't show as edits in the app. Built, all in pi-serve so every
session gets them (chats, project chats, later sub-agents):

- `src/edit-tool.mjs` — extension overriding pi's `edit` with the standard
  surface (one file per call, exactly one of `edits` / `create` / `rewrite`;
  ops in order: `{oldText, newText?, all?}` replace/delete, `{text, line?}`
  insert-before-line/past-end-appends; whole-file `create`/`rewrite`), plus
  `write` re-registered `hidden` so edit is the only file tool a session sees.
  Old call shapes still parse (`prepareArguments` folds flat
  `oldText`/`newText`, stringified and single-object `edits`). Returns
  `details.diff` in pi's display format so the app renders diffs; per-path
  mutation queue serializes parallel edits (sub-agent safe).
- `src/edit-rules.mjs` — rule hooks: `beforeEdit` vetoes, `transform`
  rewrites final content. Built-ins: **anchored edits** (read-guard semantics
  machine-enforced in every session — signature = mtimeNs:size, tracked on
  reads and own edits, updated after `tool_execution_end`) and **protected
  files** (.env*, *.keystore, ~/.pi/agent/auth.json, .ssh/, *.pem). User
  rules: `.mjs` modules in `~/.pichat/edit-rules/`, loaded once at server
  start (main.mjs); a broken rule file is skipped with a log, not fatal.
- `src/edit-bash-guard.mjs` — refuses bash that would change file contents:
  `sed`/`perl`/`ruby -i`, `ed`/`ex`/interactive editors, `patch`, `git
apply`, `apply_patch` always; `>`/`>>`, `tee`, `dd of=`, `cp`/`mv` onto an
  existing file (stat against ctx.cwd), `truncate` — with a reason that
  teaches `edit`. Accepted gaps: `just` recipes, `curl -o`, `rm`, git state
  changes (the anchored-edits rule still forces a re-read afterwards).
  Quoted strings are stripped before classification; file-descriptor
  redirects (`2>`, `&>`, `>&`) are not content writes.
- Engine (`src/edit-ops.mjs`) is pure: op application + the app's display
  diff format (sign + padded number + text, ` ...` skip markers, context 4).
- AGENTS.md gained a "File edits" section stating the standard; specs:
  `test/edit-{ops,rules,bash-guard,tool}.test.mjs` (41, red → green). Rule
  fixtures moved to `fixtures/` (node --test runs every .mjs under `test/`,
  so a deliberately-broken fixture there fails the suite).
- **Verified**: `just check` end-to-end green (667 node specs, 63 JUnit,
  APK builds). **Not yet verified live**: needs `just restart` from a Termux
  shell, then a real session — confirm the edit override + hidden `write`
  take effect, a sed -i attempt is refused with the edit pointer, and the
  app shows "edited 1 file" with a diff for an edit-tool change.

**Done 2026-12-04 — a tap on a photo never moves it (needs the new APK):**
User report: a tap made the photo jerk and crop. Cause: the edge-to-edge window used the default
cutout mode, which allows the cutout only while the status bar covers it — hiding the bar pushed
the window down out of the cutout and the photo re-fit. Fix: `LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS`,
page insets from `getInsetsIgnoringVisibility` (hiding the bar re-lays out nothing), a side
cutout pads the root in landscape. Target (user's Claude-app screenshots, measured): between
chrome on/off only the buttons change, not one photo pixel. So `.bare` fades the head **and** the
`::after` top gradient/vignette; a spec forbids `.bare` touching photo/track/slide/backdrop.
**Verified on device 2026-12-04** ("fantastic").

**Done 2026-12-04 — one surface for the header and the chat box:**
The user picked `~/shared/renders/pichat-header-fade/round8/3-picked-flat-8-plus-shadow.png`
(the earlier pick vanished at low brightness: near-black steps get crushed when dim, so the
line got brighter and a shadow was added). It is a reusable surface; knobs in tokens.css:
`--surface-tint` (rgb channels, 8 8 9), `--surface-alpha` 98%, `--surface-line` #27272a,
`--surface-line-width` 1px, `--surface-shadow` 45%, `--surface-shadow-size` 20px. A component
tunes it by setting knobs on its own selector.

- `.surface` = any bounded box, any size or radius: tint fill, the line as its border, a
  `box-shadow` glow around — all follow the box as it grows (user: "whatever size the chat
  box is, the surface should still work").
- `.surface.bar` = a top bar: invisible at rest; while `.raised`, the line on its bottom edge
  (`::after`) and the shadow fading out below (`::before`). Needs a positioned host.
- Header = `app-header surface bar`, raised by `isScrolledUnder` — byte-identical to the
  render. Chat box = `composer-shell surface` (the rounded box itself; its own border and
  `--card` fill are gone; focus sets `--surface-line: var(--ring)`). There is no bottom bar.
  The chat box uses the defaults, untuned — **the user reviews it on device and tunes**.
- The `--surface` (#131316) token is gone. Also fixed today: a stale duplicate
  `--header-h: 3.25rem` in :root that shrank the header.

- **No bottom band** (user, with a device screenshot): in the chat the composer floats
  (`.chat > .composer` absolute, z-index 4) and the transcript runs on behind it to the
  screen edge; transcript padding-bottom is `calc(var(--composer-h, 0px) + var(--space-6))`,
  `--composer-h` set on `.chat` by a ResizeObserver on the composer (height varies without
  bound: typed lines, photos, morphs), which re-pins a pinned reader. Home keeps the composer
  in flow. The chat box is lighter than the page: `--surface-tint: 15 15 18` (the old
  `--card`) on `.composer-shell`, with `--surface-shadow: 0%` (its glow read as a thicker
  outline). **A surface's outline is constant for its whole life** (user rule): no state —
  focus, hover, raised — sets `--surface-line`; the old focus ring on the chat box is gone.
  Pinned by a spec that scans app.css. The chat under the floating composer dims toward the bottom
  edge: `.chat > .composer` gradient 0 → `--composer-dim` (50% black, tokens.css); the box
  sits `--space-2` above the inset. Pending on device: scroll + keyboard feel with the floating
  composer.

Renders of the built CSS: `round10-chatbox/`, `round11-floating-chatbox/`. Pinned in
shell.test.mjs.

**Done 2026-12-04 — the photo viewer closes and taps like a native one:**
Two fixes, both touch-first:

- **Dismiss jank**: a release closed the layer immediately, so the 200 ms fade cut the
  320 ms slide short, and the fading layers (`::before` backdrop, `::after` vignette,
  `.preview-head` chrome) had no transition — the backdrop snapped on every release. Now the
  fade layers ease (`transition: opacity var(--dur-enter)`), stay 1:1 with the finger while
  `.dragging` (transition: none), and the dismiss outcome paints the slide to the viewport
  bottom and only calls `closePhotoPreview` after 320 ms — the photo lands, then the layer
  fades. Pinned in test/shell.test.mjs (layers ease on release, none while dragging).
- **Tap hides the shade (user ask, Claude-style)**: a clean single tap toggles the viewer
  chrome + the Android status bar; a double tap still zooms (the toggle waits out the 300 ms
  double-tap window and a double cancels a pending toggle). `photogesture.up` now returns
  `tap: false | 'single' | 'double'` (specced); app.js flips `.preview.bare` (head fades to
  0, pinned by spec) and calls the new `window.PiChatShell.immersive(on)` —
  `ShellActivity` hides the status bar with `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE` (swipe
  from the top still reveals the shade; SDK < 30 no-ops). Every close path restores the
  bars (`leavePhoto` in the frame-batch callback). Pending on device: tap feel, bar
  hide/show, dismissal slide.

**Done 2026-12-04 — the finger wins over the stream (the scroll fight):**
While a reply streamed, every frame-batched render snapped the transcript to the bottom
whenever the reader sat within the 48px "near bottom" slack — scrolling up mid-stream yanked
the page back under the finger. Now `touchstart` on the transcript sets `holding`;
`touchend`/`touchcancel` release it only once scrolling has been quiet for 300 ms (a fling's
momentum must die first, or setting scrollTop kills it mid-flick); `keepPinned(m, pinned,
holding)` (pure, specced) leaves scrollTop alone while held, and both scroll sites (frame
render + ResizeObserver) pass it. Send and the jump-button glide still scroll —
user-initiated. Native touch scrolling untouched. Feel check pending on device.

**Done 2026-12-04 — the floating header (Next → 1, decided look built):**
CSS per round5/darker-85: `.app-header` is absolute over `#app` (z-index 5, below the sheets
at 10+), `height: var(--header-h)` with `--header-h: calc(4.5rem + var(--inset-top))` settled
once in tokens.css (inner box 48px; title 24px + subtitle 2px + 18.2px fits). While
`.scrolled` (scrollTop > 0 — the app.js toggle was already wired): the near-opaque darker
tint `color-mix(in srgb, color-mix(in srgb, var(--background) 85%, #000) 99.5%, transparent)`
plus the 1px `--surface` `::after` hairline; nothing at rest. Offset consumers: transcript
`padding-top: calc(var(--header-h) + var(--space-4))`; `.home` padding-top
`var(--header-h)`; a visible error banner gets `margin-top: var(--header-h)` and the panes
drop their header offset (`.banner:not(.hidden) ~ …`, pure CSS — errors surface on home too:
recents/delete/directory failures). Fixture `show()` now mirrors the scrolled toggle, so
chat fixtures prove the look: tint + hairline read in build/shots/chat-fixture.png; home
unchanged at rest. Pinned in test/shell.test.mjs (7 specs, whitespace-normalized so prettier
cannot break them). Pending on device: keyboard open/close over the absolute header, scroll
feel, banner placement.

**Done 2026-12-04 — mode awareness (Next → 4):** `src/chat-context.mjs`,
a pi extension pi-serve loads into every session (per-session
`DefaultResourceLoader` with `extensionFactories`, built for the chat's
folder). On `before_agent_start` it returns a framed `systemPrompt` (pi
applies it as `forceSystemPrompt`, verbatim):

- every chat: an `<environment>` block — PiChat on the user's Android
  phone, Termux, no root, `pkg`, never restart pi-serve, ~/shared/inbox +
  ~/shared/renders, phone-screen formatting, today's date + time zone;
- conversation (`~/conversations`): pi's "You are a coding assistant…"
  opening is swapped for "You're pi, chatting with the user in PiChat…",
  plus a `<mode>` asking for full effort — real multi-source research
  with citations, scripts when they help, depth matched to the ask, "not
  a codebase". The user explicitly does NOT want conversations treated as
  low-effort, and disliked "personal assistant" wording (no role label);
- project: pi's opening kept, `<mode>` = coding agent in ~/projects/x,
  follow AGENTS.md, verify.
  Blocks sit right after the opening; pi's own sections follow untouched.
  The date makes the prompt change once a day only (caching holds).
  Verified against the real SDK in temp folders (emitBeforeAgentStart read
  back both modes). Not yet seen in a live reply.

**Done 2026-12-04 — shots wait for the page; fonts actually served:**
`just shot` / `just visual` now capture the live app rendered (header,
greeting) instead of its bare skeleton, and fixtures render in Inter /
JetBrains Mono. The device gets the vendored fonts only after the next
`just restart` (needs the `.woff2` content type) — check on device.

**Done 2026-12-04 — scroll-to-bottom button:** a round outlined ↓ above
the composer, shown once the reader is more than 160 px above the newest
message (`showsJumpButton` in scroll.js). Tap glides to the bottom and
re-pins (scroll events during the 600 ms glide do not unpin). It lives in
the composer form, not the chat pane: the composer is appended into the
pane at render, so a pane-anchored button sat under it. Fixture: `jump`.
Not yet verified on device.

**Done 2026-12-04 — send while a reply runs (Next → 1):**

- A message sent mid-reply is queued with pi's `steer`: the agent reads
  it after the current step's tools finish, or right after its reply when
  no step is left. POST `/messages` answers 202 `{queued: true}` instead
  of 409.
- Wire: pi `queue_update` → `queue {messages}` (shown as dashed "Queued"
  bubbles under the live row); a picked-up message streams as
  `user_message` (pi's echo of the run's own prompt is swallowed — runs
  already synthesize it).
- Race: a run that settles while a message is being queued would never
  read it; `run.queue` then clears pi's queue and starts a fresh run with
  what was still waiting.
- Send button: Stop only while streaming with an empty composer; a draft
  turns it back into Send. Stop clears pi's queue first and hands the
  waiting texts back (`restored`), which return to the composer.
- Not yet verified on device.

**Done 2026-12-03 — tool images show in the chat (user ask):**

- Any image a tool hands back to the model (a `screenshot_app` capture,
  also `read` of an image file) now shows as a thumbnail under that
  reply's activity row, outside the collapsible steps; tap or long-press
  opens the photo preview over all of that row's images. Wire:
  `toolResult.images` / `tool_end.images` → `ToolBlock.images` →
  `segmentPhotos`. Fixture: `screenshot`.
- Transcript thumbnails are cached per image (`thumbnails` WeakMap in
  render.js), so a streaming reply does not re-decode screenshots every
  frame.
- The preview has a vignette: a top fade behind the counter and ✕ plus a
  soft radial darkening at the edges (kept light; a 0.5 one looked like a
  grey oval on bright photos). It fades out with swipe-down.

**Done 2026-12-03 — `screenshot_app`: pi sees the real app.**

- A pi tool registered by pi-serve (`src/screenshot-tool.mjs`), not a
  GLM feature: any model pi drives gets it, but pi-serve declares it only
  while the chat's model takes images (`visionTools` →
  `syncVisionTools` in the adapter, via pi's `setActiveToolsByName`, on
  open/create and after every model switch; verified against the real
  SDK: on for GLM-5.3-Flash, off for GLM-5.3).
- `screenshot_app {}` captures the app as it is on screen;
  `screenshot_app { fixture: "models" }` briefly covers the app with
  `tools/visual/models.html` in a full-screen iframe and captures that
  (the user sees a ~0.5 s flash). Fixture pages are served by pi-serve at
  `/tools/visual/*` with their imports at `/public/*`, so on the device
  they get the real vendored fonts (unlike Firefox shots).
- Path: tool → `src/captures.mjs` broker → SSE `capture {id, fixture}`
  on `/api/captures/stream` (the page holds it open only while visible;
  newest connection wins) → `public/capture.js` → `PiChatShell.capture(id)`
  → `PixelCopy` of the window → shell POSTs the PNG to
  `/api/captures/:id` itself (no base64 through JS) →
  `window.piChatCaptured(id)` takes a fixture down. Failures post
  `{error}`; no app open → instant error; 20 s timeout.
- A browser tab or the old APK answers with "cannot take screenshots …
  install the new APK" instead of hanging.
- Why not adb: Wireless debugging needs pairing, Wi-Fi and re-pairing
  after reboots. Why not an offscreen second WebView: Android may not
  draw a WebView that isn't on screen, and it could not be tested here.

**Done 2026-12-03 — photos and usage (user asks):**

- Sent photos sit above the text bubble, right-aligned, no bubble behind
  them; a photos-only message has no bubble.
- Photo preview: tap (or long-press) a sent photo, or tap a composer
  thumbnail → full-screen preview, ✕ in the app's outlined icon-button
  style, "2 / 3" counter, swipe between that message's photos, pinch to
  zoom (1–4×), double-tap zoom, pan while zoomed, swipe down or Back to
  close. Gestures are a pure state machine (`public/photogesture.js`,
  17 specs); state is `preview: { photos, index }`.
- Composer photo row now lines up with the textarea text (was 8 px in
  and 12 px low: its own padding stacked on the shell's).
- Usage ring is fetched whenever a chat attaches (it was fetched only
  when a reply settled, so opening a chat mid-reply showed it empty).
  Reopening the chat already open keeps its usage.

**Done 2026-12-02, later — effort control in the model sheet:**

- The model sheet gained an Effort row: chips for the current model's
  supported thinking levels (GLM 5.3/5.3-flash/5.3-highspeed/5.4 →
  Low / High / Max, straight from the models store's `thinkingLevelMap`;
  GLM-4.6V → the base set). Tap → `POST /api/sessions/:id/thinking` →
  pi's `setThinkingLevel` (clamps, persists per session in the
  transcript, so resume restores it — session-only, not global).
- Wire: snapshots carry `thinking`; pi's `thinking_level_changed`
  translates to a `thinking` SSE event, so every attached client and a
  reopen adopt the level. Server rejects levels the model does not
  support (400) and unknown sessions (404); mid-run changes are allowed
  (pi applies them to the next request, same as model switches).
- Only the open chat shows the row (home hides it — no session to
  change); single-level models hide it too. `ModelInfo` carries
  `thinkingLevels` everywhere (adapter `thinkingLevelsOf`, pure,
  mirrors pi-ai's support rule; pi does not re-export it).
- Specs: adapter levels/clamp/event, snapshot carries the level, the
  route's 200/400/404, UI state adoption (`chooseThinking`, snapshot,
  stream event); models fixture shows the row (screenshot read).

**Done 2026-12-02, late — the settle notification (M3 complete):**

- When a run settles and no SSE client is attached (the user left the
  app), pi-serve posts an Android notification through
  `termux-notification`: title "PiChat", content the chat's name
  ("Reply ready" when unnamed), slot id `pichat-reply` so repeat runs
  never stack. Fire-and-forget — a missing command or companion app is
  swallowed, never takes the server down. A watching client suppresses
  the notification for that settle only; the next detached settle
  notifies again.
- Wiring: `src/notify.mjs` (`notifyReply`) ← `main.mjs` (composition
  root) ← `createServer({ notify })` ← `createRun({ notify })`, which
  calls it in the `settled` branch of `record` when `clients.size === 0`,
  handing it `handle.name()` (null on lookup failure). Tests inject
  fakes, so `just check` never fires a real notification.
- Termux:API app was already installed; `termux-notification` smoke test
  exited 0 on device (user saw the notification).
- Specs: `test/notify.test.mjs` (real spawn against a PATH shim;
  argv contract; unnamed-chat wording; stays up when the command is
  missing) and three end-to-end specs in `test/runs.test.mjs`
  (notifies detached, null for unnamed, quiet-while-watching-then-
  notifies).

**Done 2026-12-02, evening — renamed pitalk → PiChat:**

- Every mention renamed (code, specs, docs, Java package `pichat`, bridge
  `window.PiChatShell` / `window.piChatBack`, env `PICHAT_EXA_API_KEY`,
  keystore alias `pichat` — same key, alias changed with
  `keytool -changealias`; pre-rename copy in `build/keystore.pitalk.bak`).
- **The APK is a new app**: application id `local.pichat`, label "PiChat".
  It installs beside the old `local.pitalk`, which the user uninstalls.
- Moved on-device: project `~/projects/pitalk` → `~/projects/pichat`
  (`~/projects/pitalk` is a symlink to it, because older chats recorded that
  cwd), data `~/.pitalk` → `~/.pichat` (workspaces entry rewritten),
  boot script `~/.termux/boot/start-pichat` (old one removed), `.bashrc`
  helper lines point at the new path. Server restarted from the new dir
  under the supervisor.
- **Sidebar brand = the Pi mark alone** (no name text, no wordmark). Two
  pixel "Pichat" wordmarks were tried and dropped the same evening: chat at
  x-height 5, then chat matching the i's x-height; the user then asked for
  the Pi logo only. Don't reintroduce a wordmark unless asked.
  Its left edge lines up with the "Recents" label and chat titles
  (`.drawer-brand` inline padding `--space-3`, same as the rows).
- **Drawer "Show more" pages instead of opening search** (user's ask):
  each tap lists 10 more chats (`showMoreRecents`; starts at 15); recents
  are fetched one page beyond what is shown (`recentsToLoad`, min 40 for
  the search sheet's list) so the button knows whether more exist. Search
  is only the search button now. Not click-tested on device: the phone has
  14 live chats (53 in trash), below the 15 that shows the button.
- **On GitHub**: `main` pushed to `github.com/dash-sarthak/PiChat` (private,
  by the user's choice; `gh` logged in as dash-sarthak, git uses its HTTPS
  credential helper). Push after each commit batch. Prep before the first push: README.md added; the fonts' OFL license texts are pinned
  in `tools/fetch-fonts.sh` and shipped beside them; visual fixtures use
  made-up chat titles, never the user's real ones (keep it that way).
- **Fixed: "Show more" pushed the drawer footer off-screen** (user report:
  sidebar "freezes", can't scroll, search/trash/New chat vanish).
  `.recents` was `flex: none`, so 25 rows overflowed the fixed drawer and
  nothing scrolled. Now the list and "Show more" share one scroller
  (`.drawer-scroll`: `flex: 0 1 auto; min-height: 0; overflow-y: auto`):
  "Show more" is the end of the list, reached by scrolling — the user
  rejected it sticky under the list. Fixtures: `drawer-expanded`,
  `drawer-expanded-end` (scrolled to the bottom synchronously; ff-shot
  captures at load, so timers never run).
- **Trash + restore** (user's ask): an archive-icon button (the trash icon felt "threatening") beside search in the
  drawer footer opens a "Trash" sheet listing deleted chats, most
  recently deleted first, aged by deletion time (the trashed file's
  ctime: `rename` sets it, no sidecar needed); tap a chat → Restore.
  Server: `GET /api/trash`, `POST /api/trash/:id/restore` (404 if not in
  the trash); port `listTrash()` reads the trash dir with pi's own
  `listAll(dir)`, `restore(id)` moves the file back into the dir pi uses
  for its cwd (`SessionManager.create(cwd).getSessionDir()` — creates the
  dir, writes no file), never overwriting. Delete prompts now say "moves
  to Trash". Verified live: 53 trashed chats listed; a throwaway copy
  restored into recents then deleted and removed again. No "delete
  forever" yet (not asked). Fixtures: `trash`, `trash-restore`,
  `trash-picking`. **Multi-select** like search: "Select" in a trashed
  chat's menu (tap or long-press) starts picking; taps toggle; the pick
  bar's Restore button restores all picked (no confirm — not destructive);
  Back stops picking before closing the sheet.
- Fixed `just restart` dying silently when no server was running
  (`ps | grep` exit 1 under `pipefail`). All `pgrep`/`pkill` patterns are
  now anchored (`^node src/main[.]mjs`, `^bash .*tools/pi-serve-daemon`) —
  the unanchored ones killed any shell whose command line mentioned them
  (it killed the agent's shell twice during the rename). Specs check every
  pattern against real launch lines and bystander shells.

**Done 2026-12-02, later (the "Next → 1" build; `just check` green):**

- **Select-text sheet renders markdown** (web-only; reaches the phone on
  app reopen). The sheet used to hold the raw markdown source, so a copy
  carried `**bold**`, pipe tables and fences. It now renders the message
  like the chat does (`markdownNodes` gained modes `full`/`basic`/
  `select`): inline styles, real tables, plain code listings, and links
  as styled but inert spans (a long-press always selects, never
  navigates). Verified with before/after fixture screenshots
  (`build/shots/select-{before,after}.png`); the select fixture now opens
  the markdown reply (segment 2). Whole-message copy-as-markdown is
  unchanged — that's the "I wanted markdown" path.
- **Links → Custom Tab** (`CustomTab.java`): external urls open as a
  Custom Tab over the app — `ACTION_VIEW` plus the protocol extras
  (`SESSION` Bundle carrying a null binder, `TOOLBAR_COLOR` = app
  background), no support library, verified against Chrome's low-level
  API doc. Browsers without Custom Tabs open the url normally. Specs pin
  the exact extra names.
- **M3 supervisor** (`tools/pi-serve-daemon`): keeps pi-serve running,
  15 s backoff, rotates `build/serve.log` past 10 MB, why-it-died lines
  in `build/daemon.log`. Health-probe first: a server it did not start
  (`just serve`) is left alone and taken over only when it dies.
  Behavioral specs run it against a fake `node` (restart on death,
  rotation, wait-while-healthy).
- **Boot + helpers**: `tools/start-pichat` installed to
  `~/.termux/boot/start-pichat` (no-op if supervisor or server alive,
  wake lock, daemon-log rotation, setsid/nohup detach); `pi-serve-start /
status / log / stop` helpers sourced from `~/.bashrc`; `just lifecycle`
  installs both idempotently (was run 2026-12-02).
- **`just restart` goes through the supervisor**: stops the supervisor
  first (so it cannot resurrect the server mid-restart), then starts it
  detached and waits for health. The supervisor is live as of 2026-12-02
  (waiting beside the running server; it takes over if that dies). The
  rule stands: never restart pi-serve from inside a hosted pi session.
- **Offline page wording**: says the supervisor restarts the server
  automatically and that `just restart` starts it right now.
- The new APK (21 KB) is copied to `~/shared/outbox/pichat.apk`; user
  installs by hand, then spot-checks (see Next → 1).

**Done 2026-12-02 (all confirmed or screenshot-checked):**

- Search sheet: long-press delete, multi-select (Select → check circles →
  trash → confirm), roomier rows; the long-pressed chat stays highlighted
  until its menu closes (drawer and search).
- Header: title + subtitle tightened into one block centred on the menu
  button (user: "looks great").
- Model chip on new chats: the server reports pi's default model
  (`GET /api/models/default`) and lists models before any session exists;
  a model picked on home is used when the first send creates the session.
  The choice is per chat — pi's settings default is never rewritten (the
  user was told; switch to "last pick becomes the default" if they ask).
- Compact composer restored (user: "looks so good"); the height never
  animates during a focus/keyboard change.
- Copy button under every finished reply (whole reply as markdown); thought
  blocks render basic markdown.

- **M0** done. Toolchain gates green end to end.
- **M1** done: pi-serve (HTTP + SSE + resumable runs) and the web UI work
  on-device, verified by specs, fixture screenshots, and live GLM round
  trips. The UI is a frontend for pi: it shows thinking, tool calls with
  output, text and errors in pi's order, live and on reopen alike.
- **M1.5** done (2026-12-01): `web_search` tool on every session (Z.ai
  search-prime → Exa fallback, no scraping), restart-proof server
  (session routes lazily re-open from disk), `just restart` recipe.
- **M2** done (2026-12-01): the shell APK (`local.pichat`, 17 KB) built
  by `just apk` (inside `just check`) installs on the phone and a pong
  round trip works **from the installed app** — the app sandbox reaches
  Termux's 127.0.0.1 listener, so PLAN §6's main risk is retired (no LAN
  bind needed). **M3** boot/supervisor done (2026-12-02);
  `termux-notification` on settle still open. **M4** (voice) not started.
- A background server is (usually) left running for the user. Restart it
  only with `just restart` — from a Termux shell, **never from a hosted
  pi session** (see Gotchas).

## What exists

### Server (`src/`, zero runtime deps, `.mjs`)

- `server.mjs` — HTTP glue. All routes JSON unless noted:
  - `GET /api/workspaces` → `{home, defaultPath, workspaces}` (default first)
  - `POST /api/workspaces {path}` → mkdir -p semantics, `~` expansion,
    idempotent 200/created 201, rejects relative + non-directory targets,
    persists to `~/.pichat/workspaces.json` (these are the picker's
    "Recent" directories)
  - `GET /api/dirs?path=` → `{path, dirs}` non-hidden subdirs (picker)
  - `GET /api/sessions?cwd=` / `POST /api/sessions {cwd, id?}` — opening
    an id that is already live **reuses** its handle (never two agents on
    one session file)
  - `GET /api/sessions/recent?limit=` → cross-workspace recents, newest first
  - `POST /api/sessions/:id/messages {text}` → **202**, starts a run and
    returns immediately; **409** while a run is in flight
  - `GET /api/sessions/:id/stream` → **SSE attach**: `snapshot
{running, messages}`, the buffered in-flight run, then live events,
    ending at `settled`. Idle sessions get snapshot + settled at once.
  - `GET /api/sessions/:id/messages` → wire transcript (used by tooling)
  - `POST /api/sessions/:id/abort`
  - `POST /api/sessions/titles[?all=1]` → backfill: names every unnamed
    (with `all=1`: every) chat and reports token `usage` (calls, input,
    output, total, cost); empty first messages are skipped for free. Run
    2026-12-01: 30 chats, 3,243 tokens. The old one-time text: names every unnamed
    chat (live ones via the handle, stored ones by appending a
    `session_info` entry to the file) → `{named, total}`; sequential, ~2 s
    per chat
  - `GET /api/sessions/search?q=&limit=` → fuzzy chat search (limit 30,
    max 100; 400 without `q`) via the port's `search`
  - `DELETE /api/sessions/:id` → moves the session's `.jsonl` into
    `~/.pichat/trash/` (port `trash`, never overwrites; pi has no delete
    API); **409** while a run is in flight; drops the live handle
  - static shell from `public/` (traversal-safe resolver `static-files.mjs`)
  - session routes lazily re-open an id not held in memory
    (`sessions.open`, race-guarded) so clients survive server restarts;
    ids the port cannot open still 404
- **Chat names** (`titles.mjs` + `runs.mjs`): a run that starts on an
  unnamed chat names it from its first user message in parallel with the
  reply — `suggestTitle` uses pi's own `ModelRegistry`
  (`ModelRuntime.create()`, request-time auth) on the first available
  "flash" model with `reasoning: 'off'` (~1.8 s; glm-5.3-highspeed is not
  in the user's plan), `cleanTitle` normalizes, the live handle
  `rename`s (`setSessionName`), and a `title` wire event reaches attached
  clients; snapshots carry `title`. Best-effort: no title = unnamed.
- `runs.mjs` — one live session + its in-flight run. Buffers every wire
  event until `settled` so late or reconnecting clients replay the run on
  top of the snapshot taken at run start; 15 s SSE heartbeat comments; a
  rejected prompt becomes `error` + `settled`.
- `pi-sessions.mjs` — the pi SDK **adapter (port pattern)**. SDK injected
  (resolved in `main.mjs` from the newest release dir). `wireMessage` prunes
  pi messages (user/assistant/toolResult; others dropped); `wireEvent` maps
  pi events to the wire protocol (`message_start`, `block_start/delta`,
  `message_end`, `tool_start/update/end`, `settled`).
- `session-index.mjs` — **chat search** (composed into the port in
  `main.mjs`; the pi adapter is `Omit<SessionsPort, 'search'>`). In-memory
  index over `<getAgentDir()>/sessions/*/*.jsonl`: each search lists dirs +
  stats files and re-reads only changed ones (pi's `listAll` is 100–150 ms,
  too slow per keystroke), forgets vanished ones; warmed at server start.
  Indexes title (latest `session_info` name, else first user message —
  same as recents) + user/assistant text only (210 KB of 15 MB on this
  device). All terms must match; title hits count double; ties → newest.
  Snippets only when the title does not cover every term. Measured:
  6–37 ms per HTTP search over 55 chats.
- `public/fuzzy.js` — shared by server ranking and UI highlighting: exact
  1, prefix .8, infix (≥3 letters) .55, typos (OSA, one pass with reused
  buffers: whole word, else typed prefix) — 1 edit from 4 letters, 2 from
  8; 3-letter terms allow only a neighbour swap (`wbe` → web).
- `web-search.mjs` + `search-config.mjs` — the `web_search` custom tool
  registered on every session (`createAgentSession({ customTools })`,
  wired in `main.mjs` with TypeBox imported from the pi release dir).
  Provider chain, first configured provider wins:
  **Z.ai search-prime** (reuses the pi credential in
  `~/.pi/agent/auth.json` — zero-config; must check the 200
  `success:false` envelope), then **Exa** (key in `~/.pichat/search.json`
  `"exaApiKey"` or `PICHAT_EXA_API_KEY`; free tier ≈ 1k requests/month).
  Whole-chain timeout, one Exa 429 retry, graceful `isError` results the
  model adapts to. Keyless scraping (DuckDuckGo HTML) was built, then
  removed: anti-bot 202s are non-deterministic. Config precedence:
  env > `search.json` > pi credential (zai only). Design notes:
  PLAN.md §4.1.
- `workspaces.mjs`, `releases.mjs`, `sse.mjs`, `main.mjs` — as before
  (127.0.0.1:7777, `~/conversations` scratch dir, log at
  `~/.pichat/pi-serve.log`; `just restart` stdout → `build/serve.log`).

### Web UI (`public/`, vanilla ES modules, no bundler)

- `conversation.js` — **the model** (pure, shared by stream and reload):
  `fromWire(messages)` folds pi messages into turns of ordered blocks
  (thinking / text / tool with status+output+duration), tool results fold
  into their call by id; `applyEvent` folds stream events (incl.
  `user_message`); `segments` lays turns out as user / text / error /
  activity rows (consecutive thinking+tool steps merge across pi's
  per-tool-round messages); `activityLabel` ("Ran 3 commands (1 failed),
  read 2 files"); `toolSummary` (`$ cmd`, `read path`).
- `state.js` — pure app state: turns, status, per-row expansion keys,
  drawer, composer directory (`cwd` picked before a session,
  `sessionCwd` once running), picker, `composerDirectory` chip rule,
  `headerText` (title + subtitle), `tildePath`. `applyWire` handles
  `snapshot` (replace turns, adopt running status) and `settled`.
- `render.js` — persistent skeleton, one composer element that moves
  between home and chat. Header: outlined round menu + title/subtitle +
  outlined round new-chat. Transcript from `segments`; activity rows expand
  to steps, steps expand to output. Code blocks Basecoat-style (language
  header + copy). Markdown via AST, never innerHTML.
- `app.js` — wiring. **Attach loop**: one AbortController-owned attachment
  per session; reconnects every 1 s while visible if the stream drops;
  reattaches on `visibilitychange`; opening a recent = attach. **Renders
  are frame-batched** (`frame.js`): state folds synchronously per stream
  event, the DOM rebuilds at most once per animation frame — a
  reconnect's whole-run replay collapses to one render instead of
  hundreds of full-transcript rebuilds (the return-from-background
  freeze).
- `highlight.js` — small lossless tokenizer (keywords, calls, strings,
  numbers, comments) for python/js/ts/shell/go/rust/c/java/json;
  GitHub-dark token colors in `tokens.css`.
- `markdown.js` (fences carry `lang`; GFM tables with per-column
  alignment, wrapped in a horizontal-scroll shell for narrow screens),
  `format.js` (`relativeTime`),
  `icons.js` (inline Lucide SVG constants), `scroll.js`, `greeting.js`,
  `sse-reader.js`, `api.js` (`sendPrompt` with optional base64 images,
  `fetchModels`, `setSessionModel`, `attachStream` → resolves true only
  when `settled` arrived).
- Composer features: up to four photo attachments (chips with remove,
  sent as `{data, mimeType}`), blocked client-side for text-only models
  (`photosBlocked`) and refused 422 server-side; the transcript renders
  photos Claude-style — a collage gallery (landscape photos take a full
  row, portraits pair at 50%, height capped at 16rem, `flex-shrink: 0`);
  pi's `[Image: original …]` coordinate note is model-facing and stripped
  in the fold (`dropImageNote`); model chip in the
  composer bar opens a bottom sheet (`state.modelSheet`) backed by
  `GET /api/models?provider=` and `POST /api/sessions/:id/model`; the
  session model arrives on every snapshot and is adopted by `applyWire`.
  **New chats show the chip too**: `GET /api/models/default` (port
  `defaultModel`, from pi's `SettingsManager` defaultProvider/defaultModel,
  resolved on the settings registry so it works before any session) →
  `setDefaultModel` on boot; home shows it, `backToHome` returns to it.
  Picking on home only sets `state.model`; the first send creates the
  session with `POST /api/sessions {cwd, model}` (`createSession`; an
  unknown model is ignored, the session keeps its default). The choice is
  per chat — pi's settings default is never rewritten. `listModels` also
  falls back to the settings registry before any session exists.
- **Reply copy** (2026-12-02): a copy button under every finished reply
  (`replyCopies` over `segments`: a reply = the rows between user
  messages; its text rows join with blank lines as markdown); hidden on the
  reply still streaming. Reuses the transcript's `[data-copy]` handler and
  the code-copy icon swap. **Thought blocks render basic markdown**
  (`markdownNodes(text, true)`: paragraphs, headings, lists, inline styles;
  code as a plain listing, tables as plain rows), muted, no longer italic.
- **Long-press menus** (`longpress.js`, pure controller, 450 ms / 10 px
  slop, injected timers): messages (`data-segment`) → Copy (pi's reply as
  markdown source) / Select text (a sheet with selectable text); drawer
  recents and search-sheet chats → Delete → confirm →
  `DELETE /api/sessions/:id` (`findChat` looks in recents, then search
  results; `forgetSession` drops it from both, search stays open). The
  pressed chat keeps its pressed background (`.held`, from `heldChat`)
  until the menu closes — the rebuild on open used to drop `:active`.
  **Multi-delete in search**: a search chat's menu also offers Select →
  pick mode (`search.picked`, null when off): rows grow a check circle,
  taps and long presses toggle (`togglePicked`, unpicking the last ends
  it), a bar under the field shows ×, "N selected" and a trash button →
  confirm (`contextMenu.kind === 'chats'`) → sequential DELETEs →
  `forgetSessions`; failures (e.g. a chat mid-run, 409) surface in the
  banner. Back ends picking before closing search; Enter does not open
  a chat while picking. The composer's
  **+** menu (Photo / Directory) uses the same action-sheet style (user's
  call: one popup style everywhere). Messages and
  recents are `user-select: none`; the click ending a long press is
  swallowed (`takeClick`), and every touch calls `down` so a swallowed
  click Chrome never delivered cannot eat the next tap. State:
  `contextMenu`, `selection`, `forgetSession`.
- **Back** (`dismissTop` via `window.piChatBack`): closes the topmost
  overlay (selection → context menu → model sheet → picker → + menu →
  drawer); the shell backgrounds the app only when nothing was open.
- **Motion**: tokens `--ease-enter/exit/standard`, `--dur-enter` 320 ms /
  `--dur-exit` 200 ms (mirrored as `ENTER_MS`/`EXIT_MS` in render.js).
  Overlays animate in when un-hidden and out via `setPresence` (`.closing`
  then `hidden`). Transcript rows enter via `motion.js`
  (`createEntrances`): the transcript is rebuilt every frame, so each
  keyed element resumes its entrance with a negative `animation-delay`;
  bursts of >2 new rows (history load, replay) settle silently.
  Expandable blocks (activity rows, thought/tool steps) open and close
  via `createDisclosures`: content sits in a `.disclosure` grid box whose
  `grid-template-rows` animates 0fr↔1fr (+ fade, chevron rotates); a
  just-closed key stays rendered as `closing` until its exit ends. Keys
  are scoped by session id. The `.disclosure` box carries its key's
  `data-toggle`, so **tapping expanded content collapses it** (innermost
  toggle wins: step body → that step; list padding → the whole row).
  Press feedback = scale on `:active`. `prefers-reduced-motion`
  disables all animation (and `setPresence` hides at once).
- **Chat names in the UI**: `state.sessionTitle` (from `title` events and
  snapshots) wins in the header and renames the recents entry. A landing
  animation (fade + rise + de-blur, 450 ms) plays when `titleLands` (pure,
  motion.js): same chat, real name, changed. Drawer titles use an
  entrances tracker keyed `id|title` with burst 1. The header has no
  new-chat button any more (drawer only, user's call).
- **Compact composer (restored 2026-12-02, after the keyboard fix)**: home
  and chat are flat under the header (card panes stay removed). The
  composer rests **compact** (one row: + · field · send) and **expands**
  (field over the + / model chip / send bar) while focused or holding a
  draft or photos (`composerMode`, pure). Switches morph **locally** (FLIP
  in `setComposerLayout`: +/field/send slide, the model chip fades in);
  the shell's height animates only when the change is not a focus change
  (`composerMorphsHeight`) — on focus/blur the keyboard is moving and the
  height switches at once, so one layout driver per frame still holds.
  The shell leaves the field focused when the keyboard's own hide button
  closes it; a page that grows by ≥120 px (`keyboardDismissed`) blurs the
  field so the composer can go compact. Pressing send keeps focus
  (pointerdown preventDefault). Headless Firefox never fires `focus`
  (window unfocused) — verify on device or dispatch the event.
- **Drawer**: 8 newest chats (`visibleRecents`), no ages, a muted "Show
  more" that opens the search sheet (which lists all recents when the
  query is empty); footer lifted (`--space-6` + inset).
- **Usage indicator**: header top-right ring (context-window %, red from
  90%) for the open chat; tap → usage sheet with the context ring and
  pi's per-chat numbers (`GET /api/sessions/:id/usage` → `usageOf`
  maps `getSessionStats()` + `getContextUsage()`): input/output/cache
  tokens, total, estimated cost (pi's catalog prices), messages
  (assistant = model turns, one per tool round), tool calls. Refreshed
  after every settled run and when the sheet opens. pi exposes no plan
  or quota usage.
- **Swipe down to dismiss** (`sheetdrag.js`, pure, specced): every
  sheet follows a downward drag (backdrop fades), dismisses past 30% of
  its height or on a flick (>0.5 px/ms), else springs back. A gesture
  becomes a drag only if it first moves clearly down; never when the
  content under the finger is scrolled down. Touch events (not pointer)
  so `preventDefault` can stop scrolling; non-passive listeners sit on
  the sheets only, never the document. Dismissal = `dismissTop`; the
  `.closing` animation continues from the drag offset. Every sheet panel
  has the grab handle. Verified in the real app with synthetic touches
  (Firefox `dom.w3c_touch_events.enabled`, load held open by a slow
  image so `--screenshot` waits).
- **Drag the drawer from anywhere** (`drawerdrag.js`, pure, specced):
  the drawer follows the finger open (drag right) and shut (drag left)
  from anywhere on the screen, never just an edge, so Android's edge
  back gesture keeps its edge. A touch picks its axis past 8 px: travel
  toward the other state that leads the vertical drift claims it, else
  it belongs to scrolling. Release settles by a flick (>0.4 px/ms over
  the last 100 ms, Android's drawer fling) or else past half the width;
  a finger that rests before lifting flicks nothing. Touch events with
  a non-passive document `touchmove` that `preventDefault`s only a
  claimed drag — the WebView then never takes it for a scroll. The
  first GLM cut used pointer events + `touch-action: pan-y` on the
  transcript: dead on device everywhere else (`pointercancel`), and its
  checks passed only because `dispatchEvent` skips the browser's
  gesture handling. While held, `.held` turns off the drawer's and
  scrim's animations; render drops it on close so the exit slides out
  from where the finger left it. Defers to overlays above the drawer
  (`overlayAboveDrawer`), the focused text field, and content scrolled
  sideways. Verified in the live app with WebDriver
  `input.performActions` touch pointers (trusted input): follow, settle,
  close, header and chat-box starts, slow spring-back, vertical starts,
  exit continuity. **Not yet felt on the device.**
- **Backdrops**: one delegated rule — a click on any `.sheet` backdrop
  runs `dismissTop` (same as Back), so every popup closes on an outside
  tap.
- **Search sheet**: drawer footer = round outlined search button (left) +
  New chat pill (right). The sheet (85dvh) has a focused input; empty
  query lists recents, else server results with `<mark>`-highlighted
  title/snippet (fuzzy.js ranges); titles at `--text-base`, snippets
  `--text-sm`, rows padded `--space-3` with a gap (user: was congested). No debounce: each keystroke aborts the
  previous request; `setSearchResults` drops answers to older queries and
  records `answered` so "No chats match" never flashes early. Enter opens
  the top hit; Back closes the sheet before the drawer.
- **Haptics** (`haptics.js`): `window.PiChatShell.haptic('press' |
'confirm')` from the APK (native `performHapticFeedback`, no permission),
  else `navigator.vibrate`. press = long press, confirm = send + delete.
- Fixture views `tools/visual/photos.html` (single photo + size-note
  stripping + three-photo collage + draft chips), `models.html` (model
  sheet), `message-menu.html`, `delete-confirm.html`, `select.html`, shot
  by `just visual`.
- `styles/tokens.css` + `styles/app.css` — zinc-dark tokens; app.css
  consumes tokens only.

### Shell APK (`java/`, `tools/build-apk.sh`)

- `java/src/pichat/ShellActivity.java` — glue only: WebView →
  `http://127.0.0.1:7777/`, file chooser (multi-select ClipData) for
  photo attachments, non-pi-serve links → `ACTION_VIEW`, Back asks
  `window.piChatBack()` and else `moveTaskToBack`, `window.PiChatShell`
  bridge (`haptic(kind)`, posted to the UI thread), main-frame load errors →
  `OfflinePage` (auto-retry every 2 s). Config changes don't recreate
  the WebView; `adjustResize` for the keyboard.
- Pure, JUnit-specced: `ShellPolicy` (`HOME`, `staysInShell`: http on
  127.0.0.1:7777 only, `pageHandledBack`), `OfflinePage` (html +
  background token), `Haptics` (kind → `HapticFeedbackConstants`).
- `java/AndroidManifest.xml` (minSdk 26, targetSdk 34, INTERNET only,
  `local.pichat`), `java/res/` (cleartext for 127.0.0.1 only, dark
  Material theme, adaptive icon = the pi mark (`LOGO_PATH`, 44 dp of the
  108 dp canvas, inside the circle safe zone; monochrome layer too)).
- `tools/build-apk.sh`: javac -Werror --release 17 → D8 (r8 9.5.34) →
  aapt2 → zipalign → apksigner (`.keystore`, gitignored, made on first
  build — **losing it forces an uninstall**) → verify. No R class: the
  shell builds its view in code. r8 + android.jar (from Google's
  `platform-34-ext7_r02.zip`) are sha256-pinned in
  `tools/fetch-java-tools.sh`.

### Tests (`test/*.test.mjs`, node:test + assert/strict)

303 node specs: conversation, runs (HTTP-level, controllable fake session),
state, highlight, format, markdown, server (incl. lazy re-open),
pi-sessions (custom-tool pass-through), workspaces, releases, scroll,
greeting, sse(-reader), static-files, shell, toolchain (incl. the
`restart` recipe's detachment/health-check pins), web-search (provider
chain, error contract), search-config, frame (render batching),
read-guard, motion (entrances + disclosures), longpress, haptics, fuzzy,
session-index, logo, the fetcher pins and
apk build order (toolchain). 12 JUnit: ShellPolicy, OfflinePage, Haptics,
smoke.

## Verification loops (use them)

- `just check` — fmt → tsc strict → node specs → JUnit. **Every change ends
  here green.**
- `just visual` — fixture screenshots (home/chat/drawer/picker/menu/
  photos/models/message-menu/delete-confirm/select + product page; the
  Firefox profile reports reduced motion, so shots never catch an
  animation midway — motion itself is verified on the phone) at 412×915 into `build/shots/`, then
  `tools/visual/ui-smoke.mjs`: a **real GLM round trip** (send → attach →
  settled) that also re-attaches and asserts the rebuilt conversation
  equals the streamed one. Fixtures share `tools/visual/fixture.js` (a wire
  transcript with thinking, failed + long tool output, table, code block).
- Screenshot review workflow: fire the shots, then READ each png.
- `screenshot_app` (when the APK is in front) is the ground truth for UI
  work: look at a device capture first; Firefox shots differ (engine,
  fonts). Measure pixels only when looking cannot settle a question —
  never write a PNG decoder before looking.
- After UI/server changes: `just restart` — stops the old server, starts
  detached with stdin from `/dev/null`, waits for the health endpoint,
  logs to `build/serve.log`. **Never kill or restart pi-serve from inside
  a hosted session**: agent tool calls run as children of the server, so
  a restart severs the conversation mid-run (that was the recurring
  "stuck" + `attach failed: 404`). Termux shell only; the rule also
  lives in AGENTS.md (Operational rules).

## Decisions made (don't relitigate without cause)

1. **No Instagram/reels support — DECLINED by the user, 2026-12-10.** The
   probe showed it workable (yt-dlp reads public reels without login;
   audio download + local Parakeet transcription took ~2 s for an
   18 s reel), but the user's reels are mostly **Hindi and Parakeet is
   English/European-only**, so transcription would be word-salad where
   it matters. YouTube-only is the scope; its caption tracks cover
   Hindi. If video transcription in Hindi ever matters, that is a
   Whisper-sized decision, not a Parakeet bolt-on.

- **Brand mark = the pi logo** the user supplied (white 4×4 pixel grid
  `###. / #.#. / ##.# / #..#`, transparent bg). Drawn as one even-odd
  path, `LOGO_PATH` in `public/icons.js`, shared by the web logo (home +
  drawer, `crispEdges`), the launcher icon and `public/icon.svg`
  (favicon on a dark tile); `test/logo.test.mjs` pins all three.

- Frontend for pi: the server passes pi's structure through (pruned); all
  folding lives in one pure client module. Stream and reload must agree.
- Runs are server-owned and resumable; clients attach/replay. Never derive
  "done" from a dropped connection.
- Port/adapter everywhere: fakes in specs, real SDK only in `main.mjs`.
- No directory UI in the drawer. Directory is chosen from the composer's
  **+** menu, only before a session starts; shown as a chip in the
  composer; the default `~/conversations` is never shown anywhere. Recents
  show title + age, `</>` mark on non-default-directory sessions. The drawer's
  New chat is an outlined pill at the bottom right (Claude-app placement,
  outlined like the header buttons — the user rejected a white fill; user's
  call).
- Claude-app-style transcript (activity summary rows), shadcn-style header,
  Basecoat-style code blocks. basecoat-ui-mcp not used (dependency policy).
- Photo collage is CSS-first: pi stores images as `{data, mimeType}` with
  no dimensions, so aspect-aware grouping must not depend on wire data —
  `photoView` learns landscape orientation at load and toggles a class;
  stream and reload agree because both load the same data URLs. pi
  auto-resizes images to provider limits server-side (Photon WASM), so no
  client-side downscaling.
- Own highlighter instead of Shiki (no build step, no deps).
- Zinc-dark hex/rgba tokens (older WebView). Vendored fonts pinned by sha256.
- Zero runtime deps; dev deps exactly 3. `node-pty` rejected; voice via
  whisper.cpp (M4).
- Web search = agentic search APIs only (Z.ai search-prime, Exa). No
  keyless scraping — a real index needs a keyed API. The Z.ai key reuses
  pi's credential, so search is zero-config on this device.
- Restart-proof server: session ids re-open from disk on demand; the UI
  reattaches and replays the persisted transcript after any restart.
  `just restart` is the only supported restart path.
- Voice engine (2026-12-10): streaming zipformer English int8 via
  sherpa-onnx v2.0.4 becomes the dictation engine — ~6× less CPU and
  ~5× less RAM than Parakeet q8 on this phone, English-only, all-caps
  no-punctuation output accepted until judged on device. Parakeet q4 is
  dead (slower than q8 here — tried in a previous session). Parakeet q8
  stays as the fallback engine; whisper.cpp is not dropped.
- Dictation pass rhythm (2026-12-10): a pass that overruns the 500 ms
  cadence rests as long as it ran (`nextPassDelayMs`) — decode duty is
  capped at ~50% so a fanless phone never pins its thermal wall through
  a dictation. Word-settle latency yields to thermals.

## Gotchas learned (these bit us)

- **Android renames process main threads**: `/proc/<pid>/comm` reads
  "MainThread" for pi-serve's node (and any child that renames) — a
  process filter on comm silently misses them. Enumerate by the first
  token of `/proc/<pid>/cmdline` instead (bit the 2026-12-10 monitor).

- **Thermals and cpu freqs are readable without root on this phone**:
  `/sys/class/thermal/thermal_zone*/{type,temp}` (hottest zones under
  load: `cpu-1-2-*`, the prime cluster) and
  `/sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq`. A 1 Hz sampler
  over these plus `/proc/<pid>/stat` utime+stime and `status` VmRSS
  attributes heat and CPU precisely (the 2026-12-10 dictation trace).

- **Found by the test bench on device (2026-12-04)** — the first bench run
  (`test_app` / `POST /api/bench`) caught three bugs no headless check had:
  (1) `--composer-h` stayed unset when the composer moved from home into a
  chat at the same size (a ResizeObserver only fires on a size change) →
  the reply's end sat under the chat box; now `fitComposerClearance()` also
  runs after every render. (2) Every render rebuilt the transcript, and
  rebuilt photos lay out at 0 height until decoded → the scroll clamped up
  ~200 px with nobody touching it; now render skips the rebuild when
  `sameTranscript` (state.js) says nothing in it changed, and a
  `rowsObserver` re-pins a following chat as rows grow after a build
  (photo decode + `.wide`, fonts, openings). (3) A render that replaces the
  element a touch began on sends the touch's later events only to that
  detached node, never the document → the drawer drag stuck ¼ open on the
  first swipe in chats with text; the drag's handlers now also sit on the
  touch's own target (`oncePerEvent` dedupes).

- **Up to four layout drivers fired per frame while the keyboard slid**
  (the composer/keyboard jank): Java root padding (WebView resize), a
  per-frame `evaluateJavascript` writing CSS vars (style recalc + second
  relayout), `fitViewport` reacting to every `visualViewport` resize event
  (which fire per frame when the WebView resizes), and the composer morph
  animating height. Follow by resize is fine — but exactly one driver per
  frame: the shell pads (bar-compensated) and stays silent; the page
  batches viewport events; the morph drops its height animation whenever
  the change coincides with a focus change.
- **Android WebView handles the IME inset itself** (seen on Chrome 157): if
  the keyboard inset reaches it, it shrinks its visual viewport to the
  final keyboard height at once and pans to the focused field — a second
  keyboard driver next to the shell's root padding. The root must strip
  `Type.ime()` from the insets it passes down.
- **Keyboards can over-report their height on re-open**: here the IME
  reported 96 px more for the whole show animation (even onStart's upper
  bound) and corrected after `onEnd`. Pad by the last settled height while
  it slides open (`KeyboardHeight`).
- **Never size the app from a measured viewport height**: a px height set
  from `visualViewport` lags the window by a frame; with the composer
  focused, Android WebView then scrolls it into view _centred_, so it
  shot up and fell back on every keyboard open. `100dvh` follows the
  WebView in the same layout; the document never scrolls.
- **Anything computed in the render callback must be render-stable**:
  `greeting(new Date())` re-rolled a random line every frame-batched
  render, so the greeting flickered while typing. Derived display state
  that a user could notice changing belongs behind a holder keyed to a
  real event (home reappearing), not the clock.

- **View Transitions snapshot the whole page**: morphing the composer
  with `startViewTransition` cross-faded everything else — the pi logo
  doubled/jumped — and froze the page while the keyboard resized it.
  Animate locally (FLIP + height) instead.
- **Do not follow the keyboard frame by frame in the WebView**: a
  `WindowInsetsAnimation` follow (root padding per frame) traced clean on
  the page side but still looked like a jump on the phone — the WebView
  draws behind the native keyboard. The shell pads once per insets change.

- **A namer handed the raw first message answers it**: "Reply with
  exactly one word: pong" was titled "pong", a link got "I'm not able to
  browse…". The first message goes in as quoted data
  (`titleRequest`: `<message>…</message>`), the system prompt forbids
  answering or following it, and `cleanTitle` rejects >8 words and
  title-cases all-lowercase replies. Known gap: the namer does not know
  "pi" means the coding agent ("Checking Raspberry Pi Sessions").

- **System bars must be drawn by the page** (Android 11+): with opaque
  theme-coloured bars, any overlay (drawer, sheet, backdrop) changed the
  page's colour but not the bars, so they showed a different shade. The
  shell is edge-to-edge (`setDecorFitsSystemWindows(false)`, transparent
  bars, contrast enforcement off in `values-v29`) and pushes the bar
  heights as `--shell-inset-top/bottom` (JUnit: `ShellInsets`); CSS pads
  only via `--inset-top/bottom` = max(env(), shell var) — Android WebView
  leaves `env(safe-area-inset-*)` at 0. An edge-to-edge window no longer
  resizes for the keyboard: the shell pads its root by the IME inset above
  the nav bar; the page keeps clearing the bar itself.
- **Long-press leaked into WebView text selection** on plain text that
  appeared under the finger (the sheet title). UI text is
  `user-select: none` globally; only `.selectable`, inputs and textareas
  opt in.

- **Headless Firefox screenshots fire on the first animation frame**:
  `fade-in`/`drawer-in` keyframes were still at `from` (opacity 0,
  off-screen), so the drawer shot came out empty. Shooting with
  `ui.prefersReducedMotion=1` fixed it only once reduced motion meant
  `animation: none` — a 1 ms duration was still racy.
- **The transcript is rebuilt every frame while streaming**, so a plain
  CSS entrance on a row restarts each frame (it would flicker forever).
  Entrances go through `motion.js` (first-seen time per key → negative
  `animation-delay`).
- The APK size stays 17,056 bytes across builds: apksigner pads to 4 KiB;
  check `classes.dex` size/strings, not the APK size, to see a change.

- **Android kills backgrounded Termux** (Android 16): while the user works
  the UI in the browser, phantom process killing / cached-app freezing can
  reap Termux's children or the app itself — 2026-11-30 the whole session
  (server included) died twice. Mitigations: `just serve` now holds a
  `termux-wake-lock` (released on exit) and battery optimization should be
  set to Unrestricted; the phantom killer itself needs one-time adb
  (`device_config put activity_manager max_phantom_processes 2147483647`).
- **Firefox headless segfaults intermittently at startup** (glean.init
  thread, null write ~2s in, fresh profiles only). Every shot now goes
  through `tools/visual/ff-shot.mjs`, which seeds a `user.js` disabling
  telemetry/Glean (`telemetry.fog.enable=false` et al) and cleans the
  profile up afterwards; verified by `test/toolchain.test.mjs`.

- **Restarting pi-serve from a hosted session kills the conversation**:
  agent tool calls run as children of the server process; the run dies
  ("No result provided") and the UI gets `attach failed: 404` until the
  lazy re-open fix (2026-12-01, in). `just restart` from Termux only.
- Agent edits go only through the standard `edit` tool (see AGENTS.md
  "File edits"). The old project-local `.pi/extensions/read-guard.js`
  is gone (2026-12-05): its read-first/staleness refusals were ~20 of
  70 logged edit failures, and it keyed reads by raw path, so a read of
  `src/x` did not count for an edit of `/abs/.../src/x`.
- Z.ai APIs can answer HTTP 200 with `{"success": false, "msg": …}` —
  check the envelope, not just the status.
- Backgrounding a long-lived process without detaching stdin (`nohup … &`
  keeps stdin) hangs the calling shell/harness; `just restart` uses
  `< /dev/null` + `disown`.
- DuckDuckGo HTML answers anti-bot 202 challenges nondeterministically
  (UA/method dependent) — keyless scraping is not a reliability story.
- **Mobile browsers drop long-lived streams** (app switch, screen off). A
  reply that took 3+ minutes vanished because the old client treated a
  dropped stream as "settled" and reloaded an incomplete transcript. Fixed
  by resumable runs + attach loop.
- **Return-from-background froze the UI**: reattach replays the whole run,
  and `apply` rebuilt the entire transcript per event (markdown, capture,
  photo re-decode, forced reflow) — hundreds of synchronous rebuilds on
  the main thread. Fixed by frame batching; per-event folding stays
  synchronous, only the render is deferred.
- pi stores one turn as several messages (thinking+toolCalls → toolResults
  → thinking+text). Filtering on "has text" loses thinking and tools.
- Stale state lies two ways: long-running server keeps old endpoints;
  headless Firefox caches modules (`--profile "$(mktemp -d)"`).
- `pkill -f` matches your own shell if the pattern is in the command line —
  anchor every pattern with `^` to the real launch line.
- Prettier reflows files; re-read before anchored edits.
- node:test runs `describe` bodies after module top-level code.
- `direction: rtl` for left-ellipsis mangles paths (`projects/x/~`).
- Firefox ignores `::-webkit-scrollbar`; scrollbar styling can't be
  verified in `just visual` shots.
- pi-serve never served `.woff2` until 2026-12-04 (missing from the
  static content-type table), so the device ran on system fonts while
  notes claimed the vendored ones. Font URLs in tokens.css are relative
  to the stylesheet so fixture pages under `/public/` get them too
  (pinned by test/shell.test.mjs).
- `ff-shot` drives headless Firefox over WebDriver BiDi (Node's built-in
  WebSocket, `--remote-debugging-port 0`) and shoots once the page
  settles (`settled`: network quiet 400 ms, fonts loaded, no finite
  animation; 10 s cap). The old `--screenshot` flag fired at load and
  caught the live app before its first fetch rendered. Use a tab from
  `browsingContext.create`: the startup tab is privileged and refuses
  `setViewport`; `--window-size` is ignored in this mode.
- Never hand-copy base64 into fixtures — generate it; the photos fixture
  uses solid 256×512 / 512×256 PNGs built with node zlib + a hand-rolled
  CRC32 (one-off `node -e`, no committed tool). Small images render at
  natural size and hide the CSS caps — fixture photos must exceed them.
- Flex children shrink: gallery photos distorted aspect until
  `flex-shrink: 0`; look at screenshots closely (and on the device),
  and measure only what looking can't settle.
- pi SDK facts (v1.7.0): content block arrays; `thinking` blocks carry
  `.thinking`; toolCall blocks `{id, name, arguments}`; toolResult
  `{toolCallId, content, isError, durationMs}`; assistant `stopReason`
  `aborted|error` + `errorMessage`; events `message_update` with
  `assistantMessageEvent.{type, contentIndex, delta}`,
  `tool_execution_{start,update,end}` (`partialResult`, `result.content`),
  `agent_settled`; sessions expose `model`, `setModel(model)`,
  `modelRuntime`; model objects carry `{provider, id, name, input,
type: 'chat'}`; prompt accepts `(text, { images })`;
  `createAgentSession({ customTools: [ToolDefinition] })` registers tools
  (ToolDefinition needs a TypeBox `parameters` schema — import `typebox`
  from the release dir; the SDK entry does not re-export it); results are
  `{content, details, isError?}`.

## Environment facts

- Termux, aarch64; node 24 LTS; OpenJDK 21; firefox (headless shots need
  absolute output paths); `~/shared/inbox` is the user's screenshot dropbox,
  `~/shared/outbox` for files from us. The user tests in a Chromium-based
  phone browser.
- pi 1.7.0, GLM via zai-coding-cn — live prompts cost real tokens; smoke
  prompt stays "Reply with exactly one word: pong".

## Next (in rough order)

**Order set by the user, 2026-12-14** (overrides the numbering below):

1. **Security holes 2–4, now** (2026-12-13 snapshot). Decided:
   - Hole 2 — the shell bridge answers only the main frame: a per-load
     capability the main frame alone receives; artifact frames get nothing.
   - Holes 3 + 4 — a **vault**: transcripts, uploaded files, the GLM API
     key and the server key encrypted at rest; the vault key lives in the
     app (Android Keystore, another UID) and is handed to pi-serve after
     every start over the pinned + paired link, kept only in memory.
     pi-serve marks itself **non-dumpable** (`prctl(PR_SET_DUMPABLE, 0)`
     via a ~20-line C addon built with Termux clang; verified on this
     phone: other same-user processes then cannot read its
     `/proc/<pid>/{mem,environ,maps}` and do not even see the pid).
     No Landlock here (`landlock_create_ruleset` → ENOSYS), no root, no
     proot — the agent's bash cannot be fenced off, so encryption +
     non-dumpable is the boundary.
   - **Unlock = fingerprint prompt** in the app after each pi-serve
     start (user's pick). An unexpected prompt is the tell that something
     restarted pi-serve.
   - **tools-token removed** (user's pick): dev tools run only against
     throwaway servers with fixture data; live shots come from the phone.
   - Residual, not closable without root (told the user): code that
     rewrites pi-serve itself, or kills and impersonates it.
2. **Memory** (item 3 below) — after security.
3. **Documents** (passage picker, `file` tool, tables) — later.
4. **Dropped**: prompt pieces (1b, user: not required); voice (8 and the
   low-heat model hunt — user: dictation is fixed, committed d5db8ee).

5. **watch_video goes live — VERIFIED 2026-12-10** (b17d515 + restart): a
   real chat call on `cvhddK3tWNY` through the user's VPN returned full
   metadata, the en track, 41 stamped paragraphs, kept under
   `~/.pichat/videos/`. Without the VPN the same video is blocked by a
   government removal order — both paths answered with the same
   readable reason, so the error path is verified too (environment
   fact: video availability follows the phone's exit country). Not yet
   exercised: range paging (needs a transcript over one message),
   chapters (this video has none), the "Watching a video…" label (user
   to eyeball). Then the open user question: build `youtube_search`
   into `youtube.mjs` (needs a Data API v3 key from the user,
   `YOUTUBE_API_KEY`)? See the 2026-12-10 later snapshot.
6. **Header + photo viewer — BUILT 2026-12-04** (see Done). Device checks: header keyboard
   open/close, scroll feel, error banner placement; photo dismiss slide + tap-chrome feel.
   Optional / blocked: model sheet could show
   provider grouping once more than one provider exists; collapse
   animations (rows snap shut) — polish, not asked for.
   1b. **DROPPED 2026-12-14 (user: not required).** **Prompt pieces: a mechanism, not new wording** (user, 2026-12-04).
   The user does not want a big gap between conversation and project
   behaviour, but explicitly wants NO prompt-text changes for now — only
   the mechanism. Split the framing in `src/chat-context.mjs` into named
   pieces: shared ones (e.g. identity/personality, environment) and
   per-mode ones (conversation, project). Each mode declares which
   shared pieces it includes, so both can draw on the same description
   of pi without being forced to. Start with today's text, unchanged,
   just relocated (output must stay byte-identical — pin that in specs).
   Prefer plain text files the user can edit, read once at server start
   (AGENTS.md "settle once"). What goes in the pieces, and whether a
   shared personality piece is used at all, is the user's later call —
   do not draft one.
7. **Memory — conversations only** (`~/conversations` cwd; never projects).
   Agreed design (2026-12-04), not built:
   - Core facts, Claude Code style: one file per fact + `MEMORY.md` index
     in `~/.pichat/memory/`, small (~1–2K tokens), kept stable in the
     system prompt so provider caching holds; a `memory` tool writes;
     Memory sheet to view/delete. Stale facts demote to recall.
     DECIDED: the model saves on its own; each save shows an undoable
     "Saved to memory" row in the transcript.
   - Recall, Claude app style: hybrid search over every conversation-chat
     message — SQLite FTS5 via built-in `node:sqlite` (BM25; verified
     working on Node 24) + meaning search with **EmbeddingGemma-300M** run
     by Termux `llama-cpp` (user installed it 2026-12-04; load on demand,
     unload when idle). 1-bit vectors (48 B, Hamming scan) → rescore top
     ~100 at int8; merge with RRF. Time-tiered segments (recent, then one
     per year), searched newest first with early stop. No HNSW at this
     scale.
   - Token plan: retrieve **before** the turn, locally, and attach only
     above a confidence threshold (no extra model round trip; 0 tokens on
     most turns); attach best sentences only (~100–250 tokens), in the
     user turn, never the system prompt. Terse `recall` tool for explicit
     asks. Rejected: MiniCPM / Gemma 4 / hosted "System 1" models.
8. **Incognito — conversations only** (DECIDED 2026-12-04: build it,
   limitations accepted). Pseudonymous,
   not anonymous: in-memory pi session (`SessionManager.inMemory`), temp
   jail cwd + extension blocking file/bash access outside it, no context
   files/memory/title call, local identifier→placeholder redaction on
   outgoing text and tool args, EXIF strip. Web search + tools stay on.
   Can't hide: the API key ties chats to the account (provider is
   `zai-coding-cn` → `open.bigmodel.cn`, mainland platform, terms unread);
   IP needs a VPN. Docker/VM rejected (no root, too heavy).
9. **Mode awareness** — DONE 2026-12-04 (see Done).
10. **Photos + documents** (DECIDED 2026-12-05, replaces the 2026-12-04
    "any file" sketch; goals: private, extremely fast, token-cheap).
    Scope is photos and documents only — no video/audio/other files.
    - **Why not "model pulls detail via tools"**: every tool call is a
      whole turn that re-sends the context (~109k tokens measured), so a
      PDF question cost ~3 turns. Instead pick what to send **locally,
      before the turn**: small file (under ~4k tokens of text) → sent
      whole; large → the best passages for the question (SQLite FTS5 via
      `node:sqlite`, the engine memory recall will reuse) with page
      numbers; weak match → outline + summary line and the `file` tool
      (search, page/sheet range, page image) as the fallback only.
    - **+ menu = Photo + Document.** Document opens the picker with all
      files shown (Android tags .md/.py/.json as octet-stream, so a MIME
      filter hides wanted files); the client sniffs the first bytes and
      refuses unsupported kinds on the chip before uploading. Kinds:
      **text** (valid UTF-8, no NUL — txt, md, json, code…), **table**
      (xlsx via a small zip reader on `node:zlib`; csv/tsv — header
      repeated in every row chunk), **PDF** (poppler). Not now: .xls,
      .docx (cheap later — same zip reader), anything else.
    - **Documents ≤ 20 MB, ≤ 4 per message.** Bigger → refused with "put
      it in shared/inbox and tell me its name"; adapters work on any path,
      so inbox files get the same handling. Uploads stream (no base64, no
      buffering, progress) into `~/.pichat/files/<sha256>/`, private,
      deduped, derived artifacts beside the file; processing starts the
      moment the upload ends (while the user types). The message carries
      one summary line (`[Document: x.pdf · PDF · 14 pages · 2.3 MB]`);
      the transcript renders it as a file card.
    - **Photos — step 1 BUILT 2026-12-05** (`public/photo-size.js`,
      `public/photo-shrink.js`): longest edge **1568 px**, JPEG 0.9 on
      white, high-quality smoothing, metadata dropped by the re-encode;
      ≤ 10 per message (state + server share `MAX_PHOTOS`; the old four had
      no recorded reason). pi's own resize (max 2000, q80) leaves these
      untouched. Measured with synthetic images (scripts in
      `~/tmp/photo-size/`): a 1081×2401 screenshot (14 refs + amounts +
      9px footer) and a 3000×4000 simulated document photo (26 SKUs +
      amounts + 7.5px fine print). Image tokens / what was read:

      | longest edge | screenshot        | document photo        |
      | ------------ | ----------------- | --------------------- |
      | original     | 3356 / all        | 7933 / all (41 s)     |
      | 2048         | 2444 / all        | 4072 / all            |
      | **1568**     | **1458 / all**    | **2354 / all**        |
      | 1280         | 968 / 13–14 of 14 | 1612 / 24–26, no fine |
      | 1024         | 631 / 11 of 14    | 1038 / 14 of 26       |

      1568 was perfect on 3 runs over GLM-5.3-Flash and GLM-5.4; tokens ≈
      pixels / 784 (28 px patches). Quality 0.8 + bilinear at 1568 misread
      a 7 as Z, hence 0.9 + smoothing.

    - **Photos feel instant (user, 2026-12-05)**: a picked photo shows at
      once from its object URL as a processing chip (dimmed + spinning
      ring, `state.photoJobs`), and one module worker
      (`public/photo-worker.js`, OffscreenCanvas) shrinks photos one at a
      time in pick order (~170 ms per 12 MP photo in headless Firefox);
      the page shrinks them itself if the worker cannot start. Sending
      while photos process or documents upload shows a ring on the send
      button and sends the moment the work ends (`waitForWork`). Ten
      chips wrap to two rows (a sideways row would fight the drawer drag).
    - **Documents — step 2 BUILT 2026-12-05**: + → Document (any file
      shown; checked on the phone from its first 8 KB, refusals in the
      banner), XHR upload with progress to `PUT /api/files`
      (`src/files.mjs`), up to 4 per message as `{id, name}`. Cards:
      built as look **A** (tile with extension, name, size; approved from the round-2 renders 2026-12-05: "Looks great"); in
      the composer the × sits inside the card (the corner badge collided
      with wide cards) and a 2px bar shows progress. The composer row is
      rebuilt only when its items change; progress updates in place.
      Fixture: `tools/visual/documents.html` (`?waiting` for the send
      ring). **Device check pending** (needs `just restart`): pick
      photos (instant chips), send while processing, attach + send a
      text file, cancel an upload, a refused PDF.
    - **Installs: app features only** (DECIDED by the user 2026-12-05,
      replaces "anything else when the user asked in that chat"): PiChat
      installs ONLY the packages its own features use
      (`SCRIPTED_PACKAGES` in `public/installs.js`; today just poppler),
      after the user taps Install. Nothing else, ever — every other
      install, upgrade or removal the user runs in Termux themselves; GLM
      only gives them the command. A new feature that needs a package
      adds it to `SCRIPTED_PACKAGES`. System prompt wording ("Install
      packages with `pkg`") left alone; the guard covers it.
    - **Order**: 1 photo standard size (DONE) → 2 document upload + text
      adapter (DONE, device-checked by the user 2026-12-05) → **3 in
      progress**: installs (BUILT, 8427b60) → PDF reading (BUILT, b236cd9)
      → passage picker → `file` tool → 4 table adapter.
    - **PDF reading — BUILT 2026-12-05** (`src/pdf.mjs`, `src/files.mjs`
      `prepare`/`pdfBlock`): upload → `files.prepare` runs `pdftotext
-layout` at once (memoised per sha; a missing poppler is retried next
      time) → `<sha>/.pages.txt` with `--- page N of M ---` lines. Block:
      ≤ `INLINE_TEXT_CHARS` → pages inline; longer → `pages`/`text` attrs
      - note to read/rg the text file; scanned (no page ≥ 16 visible
        chars) → pdftoppm note; poppler missing → install-tool note.
      - **First real run 2026-12-05** (user installed poppler through the
        card, then sent a 10-page dossier): install 4 turns / 12.4k input
        (2 wasted on GLM checking before + verifying after); PDF over the
        old 16k limit → 3 `read` calls, 4 turns, 26k input, $0.004;
        summary accurate (spot-checked). Fixes (decided same day, aaca131):
        PDFs inline up to `INLINE_PDF_CHARS` 45k (~10k tokens — whole is
        never worse when a summary reads it all; only narrow questions on
        big PDFs lose, which is the picker's job); long-PDF note says the
        text was extracted fine; install tool says no checking before or
        verifying after, and Installed says attached PDFs now work (GLM had
        said "drop PDFs in shared/inbox"); tapping an Install card lists
        every package (renders round2). Real store run: dossier inline
        (76 ms), 101-page manual long path (225 ms), 469 MB repertory
        refused (> 20 MB).
      - **Passage picker — BUILT 2026-12-05** (`src/passages.mjs`,
        bb9fc0a): PDFs over 45k chars are cut into ≤ 800-char passages and
        indexed at upload in `<sha>/.passages.sqlite` (FTS5, porter
        unicode61). `blockFor(file, question)` gets what the user typed;
        passages must hold ≥ half the question's words and ≥ best − 1 (all
        of a 1–2 word question); stop/meta words ("summarise", "manual",
        "pdf"…) dropped; best first up to `PICKED_CHARS` 12k (~3k tokens),
        page order. No match → opening pages (contents). Note names the
        pages and points at `.pages.txt` for more. Manual check (101 pages):
        index 0.25 s, picks 2–7 ms; off-topic → contents; "polar analysis" →
        5 pages / 1.2k tokens. Known gap: only the first message's question
        picks; follow-ups rely on GLM reading/rg-ing `.pages.txt`. Open
        question for the user: is the `file` tool still needed (rg + read
        cover search and page ranges; pdftoppm note covers page images)?
    - **Installs — BUILT 2026-12-05** (`src/installs.mjs`,
      `public/installs.js`): `install` tool (flat `packages`; anything off the list refused before apt runs):
      `apt-get update` → `apt-get -s install` → card waits for the tap
      (10 min, Stop = no) → `apt-get install -y`. Refused before asking
      when the dry run upgrades/removes anything. Install guard: pkg/apt/
      dpkg installs → "use install"; upgrades, removals, pip, `npm -g` →
      refused, give the user the command. Tap: `POST /api/installs/<call
id>`. The card's state is read from the tool output's first line
      (`INSTALL_HEADLINES`, shared). Real apt run checked (declined; ~3.4 s
      to the card). Look **A approved 2026-12-05** ("A looks good"; renders in `~/shared/renders/pichat-install/round1/`). Not live until `just restart`.
    - **Step 3 starting points**: PDFs are already recognised
      (`%PDF-`) and refused by `READY` in `public/documents.js` —
      add 'pdf' there once the adapter exists. `src/files.mjs`
      `blockFor` is where a kind's adapter decides what the model gets
      (today: text whole up to `INLINE_TEXT_CHARS`, else details + path).
      Derived artifacts (extracted text, FTS index) go beside the file in
      its `<sha256>/` folder, started right after upload (see
      instant-feel rule: work begins on pick, while the user types).
      poppler is not installed; the Install card (scripted list, user's
      tap, dry run refuses if it would upgrade installed packages) and the
      bash guard for install commands are part of this step. Later: "save big file to shared" from the app.
      5b. **Photo analyzer** (user, 2026-12-05, later, separate project):
      extremely fast, token-cheap photo analysis that copes with
      low-quality photos; builds on the step-1 standard size.
11. **Code-quality pass** (user, 2026-12-04, later): the app is in
    production and the user feels the code has grown bloated — review
    `public/` for size and clarity without new features.
12. **M4 — voice — DONE** (user, 2026-12-14: dictation is fixed; d5db8ee).

13. **User's queue, decided 2026-12-04** (after the drawer drag landed):
    - **a. BUILT 2026-12-04, awaiting first device run** (needs the new APK +
      `just restart`). `test_app` pi tool and `POST /api/bench` (loopback;
      body `{page, steps}`, answers `{log, sheet: base64 png | null}`):
      `curl -s 127.0.0.1:7777/api/bench -d '{"page":"app","steps":[...]}'`.
      Steps: `{touch: [[x,y,ms]...], film?}` / `{wait}` / `{frame}` /
      `{run: "<async fn body>"}` (public/bench.js). Flow: broker sends
      `bench` on the app's capture stream → capture.js lays the test
      screen (iframe: `/?bench` = real app with api.js read-only via
      `enterBench`, or a fixture) → runBench plays it: Java
      `PiChatShell.touch` = MotionEvent (TOOL_TYPE_FINGER, touchscreen)
      into the WebView, `frame` = PixelCopy kept as a 270 px cell (≤48),
      scripts via the iframe's own `Function` → page posts its log to
      `/api/bench/<id>/log` → `benchDone` → Java draws the contact sheet
      (Bench/BenchSheet, specced) and posts `/api/bench/<id>/frames` →
      `piChatBenchDone` removes the screen. The bench app skips captures
      and immersive. Decided design below.
    - **a (design). In-app agent testing (no Firefox)** — a pi tool alongside
      `screenshot_app` that drives the REAL WebView: Java injects
      MotionEvents into its own WebView (Chrome's real touch path —
      scroll claims, touch-action, pointercancel; no adb needed), runs a
      script in the page and returns JSON, and records (PixelCopy frames
      at ~10–20 fps + a JS timeline of events/scroll/state). Runs on a
      separate **test screen** that pops over the app with a fixture or a
      copy of a chat, then closes — never the user's live screen (user's
      pick). Cannot reach Android system gestures (edge back).
    - **b. Text selection = thumb trackpad** (user's pick over tap-tap and
      native+magnifier): long-press picks the word under the finger; a
      bottom strip slides the active end word by word with a haptic tick
      per word; start/end swap; chips word/sentence/paragraph/all; tap a
      word to jump the active end; Copy. Text never under the thumb.
    - **c. Java extras**: share into PiChat (text/links/screenshots → new
      chat), share out (reply, code block, photo via the share sheet), and
      "handling updates" (user's words — read as in-app APK self-update
      instead of installing from `~/shared/outbox` by hand; confirm
      before building).

14. **Tapping a reply notification opens that chat** (user, 2026-12-05;
    todo, not started — user said not now). Today pi-serve posts it
    through `termux-notification` (src/notify.mjs) with no tap action, so
    a tap opens nothing. Decided direction: the APK owns notifications.
    pi-serve sends an explicit `am broadcast` to an exported receiver in
    `local.pichat`, carrying the chat's id, cwd and name (checked:
    Termux's `am broadcast` works on this phone);
    it posts a per-chat notification whose PendingIntent opens
    ShellActivity (singleTask → onNewIntent) and the web UI opens that
    chat (`openSession(cwd, id)` + `resumeSession`); opening the chat
    cancels its notification. Needs POST_NOTIFICATIONS (targetSdk 34,
    runtime ask), a channel, keep the quiet-while-watching rule. Rejected:
    `termux-notification --action "am start …"` — Android blocks
    background activity starts from Termux here (termux-open never raised
    the installer) unless Termux gets "display over other apps". Caveats:
    a force-stopped app gets no broadcasts until opened once; OnePlus may
    need PiChat exempted from battery optimisation. Proof is on device.

15. **Filed 2026-12-07 (user: not priority, agent picks when)**:

- **Sent photos missing from the transcript.** A user message sent
  with photos shows only its text bubble; the gallery above it never
  renders, though pi receives the images fine. Reproduced on device
  with the `photos` fixture: "layout check" should show TALL above
  it, nothing shows. Composer chips and activity-row galleries are
  fine — only user-message galleries in the transcript. Check
  `galleryOf(segment.images)` in `segmentView`, the `.message.user
 .photo-gallery` CSS, and whether a recent change (data-segment on
  activity rows? freeze?) is involved — fixture pins it either way.
  - **Long-press feel differs between blocks** (user, 2026-12-07;
    parked, not reproducible after): in one reply, the text block above
    a "Ran 1 command" activity row felt smooth to press-hold-drag, the
    block below jerky. Measured on device: no reveal-scroll jump on
    pick start (scrollTop steady), strip/composer heights equal; one
    52 ms longtask seen during the below-drag once. Also seen once: a
    drag targeted at 50%,50% of a narrow user-bubble row armed but
    never started a pick (press point landed on the row, off the
    bubble's text — `startPickAt` found no word and the arm silently
    died). Revisit with a reproducible case; check paintTextPick's
    per-move `buildTextMap` cost over the whole transcript.
- **DeepSeek-style structured thinking** (screenshot in chat): DONE as
  the visual restructure (2026-12-07, snapshot above) — the steps card
  is gone, a timeline rail groups the compacted steps, thought text
  expands bare on the chat surface, tool output keeps its card. Not
  done: DeepSeek's readable bullet summaries in place of raw thought
  text (needs a summarizer; not asked).
- **RikkaHub-smooth streaming** — pacing buffer + keyed row reuse BUILT
  (2026-12-07, see the snapshot above; the stale live row the reuse
  introduced is fixed the same day). Their "Thought for 2.1 seconds"
  elapsed-time label on finished thinking landed the same evening
  (snapshot above).

**Model notes (asked 2026-12-02)**: GLM-5.3-Flash (default; 1M context,
131K output, images, low/high/max thinking) beats GLM-4.6V (Dec 2025 vision
specialist, 128K context) for normal use; 4.6V only as a fallback for
dense screenshots/OCR. Flash is reported wordy/slow on hard tasks; GLM-5.3
is the faster, terser option there.

- Drawer swipe was rejected by the user (2026-12-04, edge-swipe form: it
  fights Android's navigation gestures) and revived the same day in the
  from-anywhere form — the drawer drags open and shut from anywhere, so
  no edge is claimed.
- Skip-listed by agreement: "start the server" from the app via Termux
  `RUN_COMMAND` — the supervisor + offline page make it unnecessary unless
  the user asks again (it would need `allow-external-apps = true`, currently
  explicitly `false`).

## Definition of done (binding)

Spec red → minimal green → `just check` end-to-end green. UI changes also
get `just visual` screenshots **read**, not assumed.
