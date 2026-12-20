# retina.md — how PiChat agents watch video

Status 2026-12-15, evening: **all seven build-order steps built and
committed** (shell fix, storyboard sheets + SponsorBlock in `watch_video`,
the video index, `video_frame`, the pre-turn pick, context eviction, local
uploads). Measurements and open items: [STATE.md](STATE.md), top snapshot.
Reopens the 2026-12-05 scope decision ("photos + documents only, no
video"). Binding standards: [AGENTS.md](AGENTS.md) (BDD first, `just
check`, zero runtime deps).

Provenance tags: **[C]** Claude (Claude Code session), **[G]** GLM-5.3-Flash
(PiChat chat `~/.pi/agent/sessions/--data-data-com.termux-files-home-conversations--/2026-12-15T02-11-54-774Z_*.jsonl`),
**[M]** measured on this phone 2026-12-15, **[R]** outside research,
**[U]** unverified / to measure. Test bed: Fireship `kQf7sUyjQ_o` (5:40,
24 fps, 61 hard cuts), files in `~/conversations/video-demo/`.

## 1. Principle

- **Knowledge locality** [C, G agreed]. The phone holds the index
  (transcript, shot list, chapters, segments), so the phone picks
  **when**. Only the model has eyes, so the model picks **where** (crops),
  **which referent** (four different horses in the test video), and
  anything its own curiosity wants.
- Both mechanisms run on **every user message**: a pre-turn pick, plus the
  `video_frame` zoom tool, always declared while the model takes images.
  A follow-up ("now the hocks") is a new message, so it is pre-picked too.
- **Context size is a knob, not a mode**: it sets how generous the pre-pick
  is. Small chat: send little, let the model zoom. Large chat: send more of
  the matched window, so it rarely needs a round trip.
- Never send raw frames. Compress on the phone first (retina before cortex) [C, G].

## 2. Cost model

- Image tokens ≈ pixels / 784 (28 px patches; measured 2026-12-05, STATE.md
  item 10). Token cost follows pixels, not image count: a mosaic saves nothing.
- Credits (STATE.md): per 10k tokens, input / cached / output = 5.3-Flash
  1.15 / 0.28 / 4 (promo until 12-24, then ×2), GLM-5.4 4.6 / 1.1 / 16. Pro
  plan 12,000 credits per 5 h, 60,000 per week. Off-peak is half price.
- A zoom turn re-reads the whole context at the **cached** rate
  ([M]: GLM chat turns sent ~0.9k fresh vs ~28k cached). 30k context: ~1
  credit on Flash, ~4 on 5.4. 109k context: ~3–4 on Flash, ~12–14 on 5.4.
  That is ≤0.1% of a 5 h window. **The real cost of a zoom is latency (a
  full round trip) [U: unmeasured], plus aggregate weekly cap.**
- Images in history are re-read every turn at the cached rate (1.5k-token
  image ≈ 0.04 credits per turn on Flash). That matters for the context
  window more than for credits. See §8.

| artifact (test video)                                         | px       | ≈ tokens                                 |
| ------------------------------------------------------------- | -------- | ---------------------------------------- |
| captions transcript (11 KB)                                   | —        | ~2.8k                                    |
| Parakeet / Whisper transcript (~6.4 KB)                       | —        | ~1.6k                                    |
| GLM uniform sheet, 1/20 s, 4×5 × 320×180 (17 tiles)           | 1280×900 | ~1.5k                                    |
| per-shot sheet, 4×4 × 320×180, timestamped (§4.3)             | 1280×720 | ~1.2k each, 4 sheets ≈ 4.7k for 61 shots |
| YouTube storyboard sb0: 3×3 × 320×180, every 4.86 s, 8 sheets | 960×540  | ~660 each, ≈ 5.3k                        |
| YouTube storyboard sb1: 5×5 × 160×90, 3 sheets                | 800×450  | ~460 each, ≈ 1.4k                        |
| one frame at 480p                                             | 854×480  | ~520                                     |
| one frame at 1568-edge (1080p source)                         | 1568×882 | ~1.76k                                   |
| a 400×300 full-res crop                                       | —        | ~150                                     |
| naive 1 fps × 340 s at 480p                                   | —        | ~180k (at 1568-edge ≈ 600k)              |

Reference rates [R, from memory, approximate]: Gemini samples video at 1 fps,
~258 tokens per frame (66 at low media resolution). GLM-4.6V takes video
natively (timestamp tokens, dynamic fps) [R], but pi lists
`zai-coding-cn/glm-4.6v` as text + image only [R]. Do not depend on native
video; the provider samples uniformly and opaquely anyway.

## 3. Sources

- **YouTube**: `youtube.mjs` (innertube player API) already gets captions,
  metadata and description chapters. It does **not** parse storyboards
  yet. The player response carries `storyboards.playerStoryboardSpecRenderer.spec`
  [U: confirm the visionOS/iOS/Android clients return it; yt-dlp got it].
  Sheet URLs look like
  `i.ytimg.com/sb/<id>/storyboard3_L<n>/M<k>.jpg?sqp=…` (signed). The sb
  levels are uniform in time, not shot-aware.
- **YouTube video bytes** (for local shots / fovea): DASH formats are
  **video-only** [M]. Frames need no audio. 360p avc1 `134` (6.8 MB),
  480p `135` (12 MB), 1080p `137`. Audio: `-f 140` (m4a) worked;
  `ba[ext=m4a]/ba` hit HTTP 403 on first try [M]. For a sharp 1080p frame
  without a full download: `yt-dlp -f 137 --download-sections "*m:ss-m:ss"`
  [U: latency]. 480p is the ceiling for anything decoded from the 12 MB copy.
- **SponsorBlock** [M, verified live, no key]: `GET
https://sponsor.ajay.app/api/skipSegments?videoID=<id>&categories=[...]`
  returned sponsor 277.6–335.2 s (17% of the video) and intro 62.2–65.8 s.
  Use it to down-weight or skip spans in pre-pick and sheets; label them.
- **Heatmap ("most replayed")**: yt-dlp's info JSON has the `heatmap` key,
  but it was `null` for this video [M]. Treat as an optional signal of what
  is interesting.
- **Other sites**: via `yt-dlp.mjs`. **Local uploads**: new upload path,
  same as documents (stream to `~/.pichat/files/<sha256>/`, async worker,
  loading ring; see memory "instant feel, async work").

## 4. Ingest (async worker, once per video, cached under `~/.pichat/videos/<key>/`)

Proposed layout: `meta.json`, `cues.json` (captions), `asr.json` (Parakeet
words + timings), `shots.json`, `sheets/NN.jpg`, `prosody.json`,
`segments.json` (SponsorBlock/chapters), `frames/` (fovea cache). Encrypted
at rest once the vault lands (STATE.md vault plan already lists videos).

### 4.1 Ears

- Captions first (≈1 s, already built). Parakeet when there are none, and
  when accuracy matters (auto-captions).
- [M] On 340 s of audio: **Parakeet TDT 0.6b v3 q8 = 99 s (RTF 0.29)**;
  Whisper small.en = 193 s (RTF 0.57). Use Parakeet (house ASR, already
  wired: `whisper.mjs` `transcribeCommand`, `-ps` word timings on stderr).
- [M] Errors on the names in the test video:

  | phrase       | captions    | Whisper small.en | Parakeet         |
  | ------------ | ----------- | ---------------- | ---------------- |
  | Dario        | Daario ✗    | ✓                | ✓                |
  | Sam Altman   | Sam Alman ✗ | ✓                | ✓                |
  | 1/11th       | 111th ✗     | ✓                | "one eleventh" ✓ |
  | Code Report  | ✓           | Coke ✗           | ✓                |
  | Horse Tinder | ✓           | Tender ✗         | ✓                |

- **Voting** [G]: where captions and ASR disagree, flag the word (or keep
  both). Cost: an audio download plus ~0.3× real time of CPU. Only worth it
  when there are no manual captions, or on request.
- Captions carry free signal: `[music]`, `[laughter]` tags, and `>>`
  speaker-change markers (present at 4:31 in the test video). Keep them in
  cues; do not strip.

### 4.2 Tone (prosody map) [G]

- `ffmpeg -af silencedetect` (pauses), `ebur128` (momentary loudness),
  optionally `astats`. Output: a ~100-token line of beats such as
  "loud 0:53–1:02, pause 2:58 (1.4 s)". This is a proxy for tone, not
  hearing. Native audio models are the real fix (out of scope).

### 4.3 Eyes: shots and sheets

- [M] On 480p h264 (340 s): full decode alone is 1.9 s.
  `-skip_frame nokey` alone is the same. **Scene scoring dominates**:
  `scale=160,scdet` takes 9.6 s on a full decode and 2.5 s on keyframes only.
  The video has 94 keyframes (mean gap 3.6 s, max 9.2 s).
  `h264_mediacodec` was **slower** (24 s, copy-back). Do not use hwaccel.
- Cut detection: `select='gt(scene,0.35)'` found 60 cuts (61 shots) [M,G].
  For long videos, a two-pass approach: keyframe-only scdet first, then a
  dense decode only around candidate cuts [C, U].
- Per-shot sheet, one ffmpeg pass, **6.1 s** for the whole video [M]:
  ```
  ffmpeg -i v.mp4 -vf "select='eq(n\,0)+gt(scene\,0.35)',scale=320:-2,
    drawtext=fontfile=$PREFIX/share/fonts/TTF/DejaVuSans-Bold.ttf:text='%{pts\:hms}':
    x=4:y=4:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6,tile=4x4"
    -fps_mode vfr -q:v 4 sheets/%02d.jpg
  ```
  (`%{pts:mmss}` is not a valid format; `hms` is.)
- Seen on the result [M], fixes needed:
  - **Flash cuts duplicate tiles** (1:22.582 and 1:22.666). Enforce a
    minimum shot length (~0.5 s) and perceptual-hash dedupe (dHash from a
    9×8 grey thumbnail; or `mpdecimate`).
  - **Long uncut spans leave gaps** (1:22 → 1:52 had no tile). Add a filler
    tile every ≤10 s inside long shots.
  - `00:00:43.001` wastes tile space: render `m:ss`. Do it with
    per-tile text from our own shot list rather than `drawtext pts`.
  - The first frame after a cut can be a transition or blurred. Pick the
    shot's sharpest frame (`blurdetect`) or most representative
    (`thumbnail` filter) [R: both filters present in Termux ffmpeg].
- **Tiles must carry timestamps** [C]. GLM's untimestamped sheet led it to
  cite a "benchmark table at 4:10" (the transcript puts it at ~2:23), and
  its first reply's labels were ~10 s off.
- Sample frames **per shot, not on a timer** [C]. A 1/20 s timer hits ~17
  of 61 shots.
- YouTube: storyboards give a coarse view with no video download (sb0
  ≈ 5.3k tokens, uniform every 4.86 s). Per-shot local sheets give better
  coverage for similar tokens but need the 6.8–12 MB download. Default:
  storyboards first (instant), with local per-shot sheets built in the
  background [C, U: compare reading accuracy].
- Tile size is part of the budget knob: 320×180 (~73 tokens each) vs
  240×135 [U: GLM accuracy at each].
- `siti` (spatial info) can flag text- or detail-heavy shots (slides,
  code, tables) to upgrade them to the frame tier automatically [C, U].

### 4.4 Optional: make the visual track searchable [C, R, U]

- Visual-only questions ("what colour was the car?") match nothing in the
  transcript. Local text per shot fixes that, and gives text-only models
  (GLM-5.3) some sight:
  - OCR: `tesseract` is not installed (the user would need to install it
    via pkg; PiChat may not install it).
  - Captioner: `llama-mtmd-cli` / `llama-server` are installed, but there is
    no VLM model on the phone (e.g. SmolVLM / Moondream GGUF). Unmeasured
    heat and time; 61 shots × captioner.
  - Not CLIP over all ~8,000 frames [G's idea, rejected]: heat. Scene
    detection already finds the significant moments.
- Index shot text in the same FTS5 table as cues.

## 5. Pre-turn pick (per message)

- Runs server-side before the turn, on every user message that refers to a
  watched video in this chat (last video, or a link, prewarmed like
  `WARM_LINKS`).
- **Search**: SQLite FTS5 (`node:sqlite`, the engine shared with documents
  and memory) over cues, ASR words, chapter titles and shot text, with a
  stemming tokenizer. [G]'s spike used substring matching and missed
  `horse's` until it stripped possessives.
- **Window** = matched cues clustered (gap ≤ ~90 s). Window end = the
  **next cue's start**, not the last matching cue's start ([G]'s spike
  returned 2:59–4:31 and cut the 4:31–5:03 block).
- **Never drop minority referents** [C]. [G]'s spike threw away 0:26
  (Dario's real horse Calypso) and 0:53 (the "Horse Tinder" promo: an
  animated horse rigged "to 28 bones" with IK keeping "the hooves
  planted"; arguably the best footage for "hocks"). Send the densest
  window at frame tier, and other clusters as labelled tiles.
- **Conversation state** [C]: keep the last window sent, and parse `[m:ss]`
  stamps out of the model's last reply. A deictic follow-up with no
  matchable noun ("zoom there", "the other one") resolves against them.
- **Provenance on every pick** [G, trimmed by C], ~10–30 tokens:
  ```
  [retina] "now zoom on the horse's hocks" → terms: horse · sent 2:59–5:03 (shots 31–44, frame tier)
  · also mentioned: 0:26, 0:53 (tiles) · skipped: sponsor 4:37–5:35 · no crop: region needs your eyes
  ```
  No `confidence` field: a hit-count threshold is fake precision.
- **Delivery**: attach the images to the user message server-side (the
  same path photos use, `prompt(text, { images })`, ≤ `MAX_PHOTOS`), plus
  the provenance text. Text-only model → provenance and transcript lines
  only, and `video_frame` is not declared (`syncVisionTools` pattern from
  `screenshot-tool.mjs`).
- **Budget** = f(context size, model): e.g. ≤30k → ≤2 frames + 1 sheet;
  ≥100k → up to `MAX_PHOTOS` frames from the window [U: tune].
- First turn on a new video: metadata, transcript (inline ≤160K chars, as
  now), all sheets, prosody line, segments. The pre-pick is empty unless
  the message asks about something.

## 6. Zoom tool: `video_frame`

```
video_frame({
  video: string,                       // key or URL of a watched video
  looks: [{                            // list: several looks in one call
    t: string | number,                // "3:12.5" or seconds
    crop?: { x, y, w, h },             // 0–1, relative to the frame
    size?: 'tile' | 'frame' | 'full',  // ~73 / ~520 / ~1.76k tokens uncropped
    span?: { seconds: number, frames: number }  // burst strip for motion
  }]
})
```

- Returns **separate images**, each with its real timestamp and source
  resolution in a text line. A mosaic would shrink crops and save no tokens [C].
- A list argument is cheap, but parallel tool calls already make one round
  trip (GLM read 6 frames in one turn [M]). It helps by letting one ffmpeg
  pass serve nearby times.
- `full` needs a 1080p source (YouTube: section download). Never upscale
  the 480p copy. Crops apply to the best available source.
- `span` exists because motion questions (gait, hocks in an animation,
  hand technique) need 4–6 frames over a second or two, not one still [C].
- Seek: `ffmpeg -ss <t> -i v.mp4 -frames:v 1` (input seek; fast) [U: latency].
- Cache extracted frames in `frames/` keyed by (t, crop, size).

## 7. Live video (later)

- Change-driven sampling: a cheap on-phone frame diff; send a frame only
  when the diff crosses a threshold (retina transient cells) [C]. Same
  pre-pick and zoom contract on a rolling index.

## 8. Context hygiene

- pi's `context` extension event (`docs/extensions.md`, pi 1.8.0) can
  rewrite messages before each LLM call. Use it to replace old video images
  with a stub such as `[frame 3:12 shown earlier — video_frame to see
again]`.
- Changing earlier messages costs one cache miss on the prefix. Evict in
  batches (at a context threshold or at compaction), not every turn.
- Do not evict for credits (cached images are nearly free). Evict for
  window headroom.

## 9. Harness bugs found on the way

- **The provider's safety filter kills a chat (GLM code 1301) [M, 2026-12-15
  evening].** The design session itself died at 21:39 IST: GLM-5.4 read
  `shots/sheet_01.jpg` (the opening segment's contact sheet — Altman, Amodei,
  a Nasdaq bell crowd, a "Person of the Year" page) and the next request
  answered `400 {"code":"1301","contentFilter":[{"level":2,"role":"user"}]}`
  — input-side, zero tokens out. The picture was already in the saved
  history, so every later turn re-sent it and died identically (3×).
  Bisected with isolated requests from a conversation chat: only the exact
  original sheet blocks (5/5, on GLM-5.4 **and** 5.3-Flash; re-encoded q92/q70
  and downscaled 960×540 block too); each of its 16 tiles passes, every
  half and quarter passes, the same tiles recombined into a 4×4 grid pass
  3/3, sheets 02–04 pass, the older whole-video sheet passes. A razor-edge
  false positive on one dense collage, not a wall against video.
  **Built**: the guard (`src/eviction.mjs`) — when the last assistant turn
  died of 1301, the next request goes out without the pictures that turn
  added, with a `[pi-serve] … removed` note on the user message; if it dies
  again, without every video picture; again, without any picture; the
  ladder resets once a turn succeeds. **Built**: `src/session-repair-cli.mjs`
  replaces every picture in a dead session file with a note (backup in
  `~/.pichat/trash/`), after which `just restart` brings the chat back.
  Still worth doing: send each shot sheet as two 4×2 halves (measured clean
  on the exact content; same tokens).
- **PiChat's bash tool ran `sh` = dash** (`$PREFIX/bin/sh → dash`) [C, M].
  Root cause [M, 2026-12-15]: pi finds bash with `which bash`, and this
  Termux has no `which`, so pi fell back to `sh`. `command -v a b c`
  reported only the first name, so GLM concluded ffmpeg was missing;
  `time` did not exist. **Fixed** (`src/shell-tool.mjs`): pi-serve resolves
  bash from PATH once at start (the `shellPath` setting wins when set),
  registers pi's own `bash` tool definition bound to it in place of the
  built-in, and runs the user's `!` commands on the same shell. Live after
  `just restart`.
- GLM slips: invented `yt-dlp --write-thumbnails` (real flags:
  `--write-thumbnail`, `--write-all-thumbnails`) and blamed an "old" yt-dlp
  (2026.10.26). It overstated frame cost vs captions (said 20–30×; actual
  ~2× at 640×360). It drifted into Chinese for one line.
- `src/watch-tool.mjs:487` currently tells the model to use yt-dlp +
  ffmpeg + `read` by hand for visuals. Replace that with the sheets
  and `video_frame` once built.

## 10. Prior art [R]

- VideoAgent (Stanford 2024, arXiv 2403.10517): LLM-as-agent, uniform
  glance then iterative frame search with self-evaluation. Our zoom loop.
- VideoTree (arXiv 2405.19209): query-adaptive hierarchical keyframes,
  captioned; fewer LLM calls than VideoAgent.
- AKeyS (arXiv 2503.16032): agentic keyframe search, ~¼ the frames of
  VideoTree at equal accuracy.
- VideoDeepResearch (arXiv 2506.10821): tool-using agent that loads only
  relevant segments.
- LongVU: query-relevance scoring per frame, less compression on key
  frames. Token-compression survey: arXiv 2507.20198
  (github cokeshao/Awesome-Multimodal-Token-Compression).
- Takeaway: query-adaptive selection beats uniform sampling at equal
  frames. Our split (phone = text-index temporal grounding, model =
  spatial and referent) is the cheap on-device version of this.

## 11. Open questions / measure next

1. Zoom round-trip latency on the phone (the real cost of a zoom). —
   Half measured [M]: ffmpeg's share is a seek ≈ 220 ms from the 480p
   copy (300 ms for a 4-frame strip, 13 ms from the frame cache); a
   `full` look costs an 11 s yt-dlp section download once, then 13 ms.
   The model round trip itself is still unmeasured.
2. GLM-5.3-Flash / 5.4 reading accuracy: storyboard sb0 vs per-shot sheets
   vs tile 240 vs 320. Ground truth: on-screen facts in the test video
   (Terminal Bench 67.3% @ $4.40 vs Fable 5.2 65.9% @ $48.58; persistent
   mode `{"deadline": "24h"}` code; GPT-6.2 potato; Grok horse). — Still
   open; both sheet kinds and `video_frame` now exist to run it.
3. Do PiChat's innertube clients return storyboard specs? — **Yes [M,
   2026-12-15]**: visionOS, iOS, Android and ANDROID_VR all carry
   `storyboards.playerStoryboardSpecRenderer.spec`; WEB/MWEB answer
   UNPLAYABLE. The levels are 48×27 (10×10), 80×45 (10×10) and 160×90
   (5×5) — there is no 320×180 level without the web client, so the
   keyless storyboard is a coarse view that reads big titles only.
4. Heat and time of the full ingest on a 30–60 min video. — 5:40 takes
   24 s [M] (download 6.8 s, scene detection 10 s, extraction 5 s); the
   decode passes scale with length, so a 60 min video is ~5–8 min of
   full-rate decode. Not yet measured; the two-pass (keyframes first)
   idea in §4.3 is the lever.
5. Whether a local VLM captioner is worth its heat (§4.4).
6. Tune budget-knob thresholds.

## 12. Build order

1. ~~Fix the dash shell tool (§9).~~ Done 2026-12-15.
2. ~~`youtube.mjs`: parse storyboard spec → `watch_video` returns sheets
   (vision models only) + SponsorBlock segments.~~ Done 2026-12-15
   (`src/storyboards.mjs`, `src/ffmpeg.mjs`, `src/sponsorblock.mjs`).
3. `video-index.mjs`: download (360p video-only + `140` audio), per-shot
   sheets with the §4.3 fixes, prosody, Parakeet when there are no
   captions. Async worker, cached, progress label. — **Built 2026-12-15**
   except Parakeet-without-captions and the UI progress label; the copy is
   480p h264+audio, not 360p + a separate `140`.
4. ~~`frame-tool.mjs`: `video_frame` with looks/crop/size/span,
   vision-gated.~~ Done 2026-12-15.
5. ~~Pre-turn pick: FTS5 index, clustering with minority tiles,
   conversation state, provenance line, image attachment, budget knob.~~
   Done 2026-12-15 (`src/retina.mjs`; the conversation state is the window
   sent last plus the `[m:ss]` times parsed from the model's reply, per
   session in memory).
6. ~~Context eviction via pi `context` event.~~ Done 2026-12-15
   (`src/eviction.mjs`: at half the window, all but the two most recent
   video tool results lose their pictures, once, for good).
7. ~~Local uploads (upload path, same index).~~ Done 2026-12-15: a video
   picked with + → Document rides the document path; `src/local-video.mjs`
   indexes it in place and `src/asr.mjs` hears it with Parakeet. Still
   open from §4.1: hearing a _linked_ video that has no captions. Then
   optional OCR/captioner, then live.

Every step: BDD spec first, fixtures that honor platform contracts (the
undici `Illegal invocation` lesson in STATE.md), `just check` green, judged
on the user's real videos, not synthetic ones (memory: judge on user material).
