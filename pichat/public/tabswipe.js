/**
 * @typedef {'chat' | 'sessions' | 'trash'} Tab
 * @typedef {'next' | 'prev'} SwipeDirection
 */

/** The tab bar's order, left to right. */
const ORDER = /** @type {const} */ (['chat', 'sessions', 'trash'])

/** Sideways travel, in px, a stroke needs to count as a swipe. */
const MIN_TRAVEL = 64

/** How much its sideways travel must exceed its vertical drift. */
const AXIS_RATIO = 2

/** The longest a stroke may take, in ms, to count as a swipe. */
const MAX_MS = 600

/**
 * Read a finished stroke as a tab swipe: quick, far enough sideways and
 * clearly more sideways than vertical. Leftward means the next tab, as
 * the page slides away to the left.
 *
 * @param {number} dx end x minus start x, in css px
 * @param {number} dy end y minus start y
 * @param {number} ms how long the stroke took
 * @returns {SwipeDirection | null}
 */
export const swipeDirection = (dx, dy, ms) => {
  if (ms > MAX_MS || Math.abs(dx) < MIN_TRAVEL) return null
  if (Math.abs(dx) < AXIS_RATIO * Math.abs(dy)) return null
  return dx < 0 ? 'next' : 'prev'
}

/**
 * Which way a change of tab moves along the bar, whatever asked for it (a
 * tab button, a swipe, Back): the page animates that way.
 *
 * @param {Tab} from
 * @param {Tab} to
 * @returns {SwipeDirection | null} null when the tab stays
 */
export const tabDirection = (from, to) => {
  const step = ORDER.indexOf(to) - ORDER.indexOf(from)
  if (step === 0) return null
  return step > 0 ? 'next' : 'prev'
}

/**
 * The tab a swipe lands on, or null past either end. Swiping back from
 * Chat is the drawer's gesture, so it finds no tab.
 *
 * @param {Tab} tab
 * @param {SwipeDirection} direction
 * @returns {Tab | null}
 */
export const tabAfter = (tab, direction) =>
  ORDER[ORDER.indexOf(tab) + (direction === 'next' ? 1 : -1)] ?? null
