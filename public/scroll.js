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
