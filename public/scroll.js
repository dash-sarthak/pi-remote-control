/**
 * Transcript scroll pinning: a chat sticks to the newest message unless
 * the reader deliberately scrolled up. Pure so the policy is testable;
 * the DOM layer supplies metrics and applies the results.
 *
 * @typedef {{ scrollTop: number, scrollHeight: number, clientHeight: number }} ScrollMetrics
 */

/** Slack (px) below which "near the bottom" still counts as pinned. */
const SLACK = 48

/**
 * @param {ScrollMetrics} m
 * @returns {boolean} true when the transcript is at (or effectively at)
 *   the bottom, or too short to scroll.
 */
export const isPinnedToBottom = (m) => m.scrollHeight - m.clientHeight - m.scrollTop <= SLACK

/**
 * The scrollTop to apply after a re-render or viewport resize.
 *
 * @param {ScrollMetrics} m
 * @param {boolean} pinned whether the transcript should stay glued to the bottom
 * @param {boolean} holding whether the reader's finger is on the transcript
 *   (a drag or a fling still settling) — their hand owns the scroll until
 *   it is off and the momentum has died
 * @returns {number} the bottom-most scrollTop when pinned, otherwise the
 *   reader's current scrollTop unchanged.
 */
export const keepPinned = (m, pinned, holding = false) =>
  holding || !pinned ? m.scrollTop : Math.max(0, m.scrollHeight - m.clientHeight)

/**
 * Whether the transcript follows the newest message after a re-render.
 * While the reader holds it, renders do not scroll it, so new text growing
 * past the bottom says nothing about where they want to be: only their own
 * scrolling unpins it then, and the follow resumes once the hand is off.
 *
 * @param {ScrollMetrics} m
 * @param {boolean} pinned whether the transcript followed before the render
 * @param {boolean} holding whether the reader's finger is on the transcript
 * @returns {boolean}
 */
export const pinnedAfterRender = (m, pinned, holding) => (holding ? pinned : isPinnedToBottom(m))

/**
 * Whether a reader who has stopped scrolling sees the reply still
 * streaming in, so the chat should carry them down with it: its growing
 * block (the paragraph, list or code being written, or the open thought)
 * shows in the band between the header and the chat box.
 *
 * @param {{ top: number, bottom: number }} streaming the growing block's box
 * @param {{ top: number, bottom: number }} view the band of the chat left visible
 * @returns {boolean}
 */
export const seesStreaming = (streaming, view) =>
  streaming.bottom > view.top && streaming.top < view.bottom

/** Distance (px) above the bottom past which the scroll-to-bottom button shows. */
const JUMP_DISTANCE = 160

/**
 * @param {ScrollMetrics} m
 * @returns {boolean} true when the reader is far enough above the newest
 *   message that a scroll-to-bottom button helps.
 */
export const showsJumpButton = (m) => m.scrollHeight - m.clientHeight - m.scrollTop > JUMP_DISTANCE

/**
 * @param {ScrollMetrics} m
 * @returns {boolean} true once transcript content has scrolled up under
 *   the header, which then gets a quiet edge to separate the two.
 */
export const isScrolledUnder = (m) => m.scrollTop > 0

/**
 * @typedef {{ size: 'large' | 'compact', run: number }} HeaderSize the
 *   header's size, and how far the reader has scrolled one way (down
 *   positive) since they last turned
 */

/** How far (px) the reader scrolls one way before the header changes size. */
const HEADER_TURN = 24

/**
 * The header's size after the reader scrolls: compact once they head down
 * toward newer messages, large once they head up toward older ones, and
 * large at the very top. A short way, or a jitter back, changes nothing.
 *
 * @param {HeaderSize} header
 * @param {number} by how far this scroll moved, down positive
 * @param {number} top the scrollTop after it
 * @returns {HeaderSize}
 */
export const headerAfterScroll = (header, by, top) => {
  if (top <= 0) return { size: 'large', run: 0 }
  const run = Math.sign(by) === Math.sign(header.run) ? header.run + by : by
  if (run <= -HEADER_TURN) return { size: 'large', run }
  if (run >= HEADER_TURN) return { size: 'compact', run }
  return { size: header.size, run }
}

/**
 * @typedef {{ shown: 'large' | 'compact', target: 'large' | 'compact', since: number }} HeaderShown
 *   the size on screen, the size the scrolling asks for, and since when (ms) it has asked
 */

/** How long (ms) the reader must keep asking for a size before the header changes mid-scroll. */
export const HEADER_HOLD_MS = 1000

/**
 * The size the header shows: the scrolling's size only once it has held
 * for `HEADER_HOLD_MS` or the scroll has come to rest, so fast scrolling
 * back and forth never sets the header moving.
 *
 * @param {HeaderShown} header
 * @param {'large' | 'compact'} target the size the scrolling asks for now
 * @param {number} now ms
 * @param {boolean} settled whether the scroll has come to rest
 * @returns {HeaderShown}
 */
export const headerShown = (header, target, now, settled) => {
  const since = target === header.target ? header.since : now
  const shown = settled || now - since >= HEADER_HOLD_MS ? target : header.shown
  return { shown, target, since }
}
