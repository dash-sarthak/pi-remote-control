import { editDiff } from './conversation.js'
import { FLICK_SPEED, FLICK_WINDOW_MS, SLOP } from './drawerdrag.js'

/**
 * The pages of a chat, Windows Phone pivots named under its headline: the
 * conversation, what it shared, what pi made, and what it cost. Pure.
 *
 * @typedef {'chat' | 'media' | 'artifacts' | 'usage'} Pivot
 * @typedef {'next' | 'back'} PivotWay
 * @typedef {{
 *   path: string, edits: number, added: number, removed: number,
 *   diffs: import('./conversation.js').DiffLine[][],
 * }} Artifact a file pi wrote or edited in the chat; `diffs` holds each
 *   edit's diff lines, oldest first, for the edits that carry one
 */

/** @type {readonly Pivot[]} */
export const PIVOTS = ['chat', 'media', 'artifacts', 'usage']

/** The strip's resting gap when the names need no spreading; --space-6 in px. */
export const PIVOT_BASE_GAP = 24

/**
 * The gap between pivot names so the four names span the row exactly, edge
 * to edge, and no fifth name peeks in at rest: the row's width less the
 * names, shared by the three gaps. Never below PIVOT_BASE_GAP — a row too
 * narrow for the names keeps the base gap and clips at its edge as before.
 *
 * @param {number} rowWidth the row's content width in px
 * @param {number[]} nameWidths the four names' widths in px
 * @returns {number} the gap in px
 */
export const pivotGap = (rowWidth, nameWidths) => {
  const names = nameWidths.reduce((total, width) => total + width, 0)
  return Math.max(PIVOT_BASE_GAP, (rowWidth - names) / (nameWidths.length - 1))
}

/**
 * @param {Pivot} pivot
 * @param {PivotWay} way
 * @returns {Pivot | null} the neighbouring pivot that way, null past either end
 */
export const pivotAfter = (pivot, way) =>
  PIVOTS[PIVOTS.indexOf(pivot) + (way === 'next' ? 1 : -1)] ?? null

/**
 * How many names the pivot row slides to bring `to` to its left edge. The
 * row is a carousel that starts at the current pivot and wraps round, so a
 * turn forward (a tap, or a swipe to the next page) slides it left to the
 * name's place after the current one; a turn back slides it right.
 *
 * @param {Pivot} from
 * @param {Pivot} to
 * @param {PivotWay} way
 * @returns {number} names to slide, negative for back
 */
export const headerSteps = (from, to, way) => {
  const distance = (PIVOTS.indexOf(to) - PIVOTS.indexOf(from) + PIVOTS.length) % PIVOTS.length
  if (way === 'next' || distance === 0) return distance
  return distance - PIVOTS.length
}

/**
 * Which ways a sideways swipe may turn the page from a pivot. On the first
 * pivot the rightward swipe belongs to the drawer, which sits to its left.
 *
 * @param {Pivot} pivot
 * @returns {{ back: boolean, next: boolean }}
 */
export const swipeWays = (pivot) => ({
  back: pivotAfter(pivot, 'back') !== null,
  next: pivotAfter(pivot, 'next') !== null,
})

/**
 * Every photo and document the chat holds, newest first: photos sent with
 * messages and images tools handed back, and sent documents.
 *
 * @param {import('./conversation.js').Turn[]} turns
 * @returns {{ photos: import('./conversation.js').WireImage[], documents: import('./documents.js').DocumentCard[] }}
 */
export const chatMedia = (turns) => {
  const photos = turns.flatMap((turn) =>
    turn.role === 'user'
      ? (turn.images ?? [])
      : turn.blocks.flatMap((block) => (block.type === 'tool' ? (block.images ?? []) : [])),
  )
  const documents = turns.flatMap((turn) => (turn.role === 'user' ? (turn.documents ?? []) : []))
  return { photos: photos.reverse(), documents: documents.reverse() }
}

/**
 * The files pi wrote or edited, one entry per path, most recently touched
 * first. Only finished edits count; failed ones changed nothing.
 *
 * @param {import('./conversation.js').Turn[]} turns
 * @returns {Artifact[]}
 */
export const chatArtifacts = (turns) => {
  /** @type {Map<string, Artifact>} */
  const byPath = new Map()
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue
    for (const block of turn.blocks) {
      if (block.type !== 'tool' || (block.name !== 'edit' && block.name !== 'write')) continue
      if (block.status !== 'done' || typeof block.args.path !== 'string') continue
      const path = block.args.path
      const known = byPath.get(path) ?? { path, edits: 0, added: 0, removed: 0, diffs: [] }
      const change = block.diff === undefined ? null : editDiff(block.diff)
      byPath.delete(path)
      byPath.set(path, {
        path,
        edits: known.edits + 1,
        added: known.added + (change?.added ?? 0),
        removed: known.removed + (change?.removed ?? 0),
        diffs: change === null ? known.diffs : [...known.diffs, change.lines],
      })
    }
  }
  return [...byPath.values()].reverse()
}

/**
 * The pivot swipe as a small state machine; the caller feeds it touch
 * positions and a clock and slides the pages. A touch claims the swipe
 * once it passes the slop sideways more than it drifts, in a way the pivot
 * may go; anything else is left to scrolling for the rest of the touch.
 * While claimed it follows the finger, held at the start for a way the
 * pivot does not go. Releasing turns the page the way a quick flick was
 * going, or else by whether it travelled past half the width.
 *
 * @returns {{
 *   begin(x: number, y: number, t: number, ways: { back: boolean, next: boolean } | null): void,
 *   move(x: number, y: number, t: number): number | null,
 *   end(width: number, t?: number): PivotWay | 'none',
 * }} `begin` takes the ways the pivot may go, or null when the touch may
 *   not swipe; `move` returns the pages' offset in px (negative toward
 *   next) once the touch is claimed, else null
 */
export const createPivotDrag = () => {
  /** @type {{ x: number, y: number, ways: { back: boolean, next: boolean } } | null} */
  let start = null
  let claimed = false
  /** @type {{ x: number, t: number }[]} */
  let recent = []
  const reset = () => {
    start = null
    claimed = false
    recent = []
  }
  /** @param {number} dx */
  const allowed = (dx) => {
    if (start === null) return 0
    if (dx < 0) return start.ways.next ? dx : 0
    return start.ways.back ? dx : 0
  }
  return {
    begin(x, y, t, ways) {
      reset()
      if (ways !== null) start = { x, y, ways }
      recent = [{ x, t }]
    },
    move(x, y, t) {
      if (start === null) return null
      const dx = x - start.x
      if (!claimed) {
        const drift = Math.abs(y - start.y)
        if (Math.abs(dx) <= SLOP && drift <= SLOP) return null
        if (Math.abs(dx) <= drift || allowed(dx) === 0) {
          start = null
          return null
        }
        claimed = true
      }
      recent = [...recent.filter((point) => point.t >= t - FLICK_WINDOW_MS), { x, t }]
      return allowed(dx)
    },
    end(width, t = recent[recent.length - 1]?.t ?? 0) {
      const last = recent[recent.length - 1]
      const from = start
      const wasClaimed = claimed
      const inWindow = recent.filter((point) => point.t >= t - FLICK_WINDOW_MS)
      reset()
      if (from === null || !wasClaimed || last === undefined) return 'none'
      const first = inWindow[0]
      const tail = inWindow[inWindow.length - 1]
      const velocity =
        first === undefined || tail === undefined || tail.t === first.t
          ? 0
          : (tail.x - first.x) / (tail.t - first.t)
      const dx = last.x - from.x
      if (
        (velocity < -FLICK_SPEED || (dx < -width / 2 && velocity <= FLICK_SPEED)) &&
        from.ways.next
      )
        return 'next'
      if (
        (velocity > FLICK_SPEED || (dx > width / 2 && velocity >= -FLICK_SPEED)) &&
        from.ways.back
      )
        return 'back'
      return 'none'
    },
  }
}
