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
 * @returns {number} the bottom-most scrollTop when pinned, otherwise the
 *   reader's current scrollTop unchanged.
 */
export const keepPinned = (m, pinned) =>
  pinned ? Math.max(0, m.scrollHeight - m.clientHeight) : m.scrollTop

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
