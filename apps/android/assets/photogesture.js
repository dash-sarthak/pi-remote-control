/** Pixels a finger may wander before a touch counts as a drag. */
const SLOP = 8

/** Share of the viewport's width a swipe must pass to page. */
const PAGE_FRACTION = 0.2

/** Share of the viewport's height a downward drag must pass to close. */
const DISMISS_FRACTION = 1 / 6

/** Speed, in px/ms, at which releasing pages however short the swipe. */
const PAGE_SPEED = 0.4

/** Downward speed, in px/ms, at which releasing closes however short the drag. */
const DISMISS_SPEED = 0.5

/** How far a swipe moves the photo past the first or the last of a set, per px of finger. */
const EDGE_RESISTANCE = 1 / 3

/** A release older than this, in ms, after the last move carries no speed. */
const STILL_MS = 100

const MAX_SCALE = 4

const DOUBLE_TAP_SCALE = 2.5

/** Longest gap, in ms, between one tap's release and the next tap. */
const DOUBLE_TAP_MS = 300

/** Farthest apart, in px, two taps of a double tap may land. */
const DOUBLE_TAP_SLOP = 40

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ width: number, height: number }} Size
 * @typedef {{ scale: number, x: number, y: number, dragX: number, dragY: number }} Frame
 *   the shown photo's zoom and pan (px from centered) plus the set's sideways
 *   swipe offset and the preview's downward close offset
 * @typedef {'none' | 'next' | 'previous' | 'dismiss'} Outcome
 */

/**
 * The size a photo takes when fitted whole inside the viewport.
 *
 * @param {Size} viewport
 * @param {Size} natural
 * @returns {Size}
 */
const fitted = (viewport, natural) => {
  const ratio = Math.min(viewport.width / natural.width, viewport.height / natural.height)
  return { width: natural.width * ratio, height: natural.height * ratio }
}

/**
 * @param {number} value
 * @param {number} limit
 */
const clampTo = (value, limit) => Math.min(Math.max(value, -limit), limit) + 0

/** @param {Point[]} points */
const midpoint = (points) => {
  const [a, b] = /** @type {[Point, Point]} */ (points)
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** @param {Point[]} points */
const spread = (points) => {
  const [a, b] = /** @type {[Point, Point]} */ (points)
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/**
 * The full-screen photo preview's touch gestures as a small state machine;
 * the caller feeds it the current touches and a clock and applies the
 * frames. Unzoomed, one finger either swipes sideways between the set's
 * photos or drags down to close; the first clear move decides which, and an
 * upward start does nothing. Two fingers zoom (1× to 4×) around their
 * midpoint; zoomed, one finger pans the photo up to its edges and never
 * pages. A double tap zooms in at the tap, or back out.
 *
 * @returns {{
 *   layout(viewport: Size, natural: Size, index: number, count: number): void,
 *   down(points: Point[], t: number): void,
 *   move(points: Point[], t: number): Frame,
 *   up(points: Point[], t: number): { frame: Frame, outcome: Outcome, tap: false | 'single' | 'double' },
 *   frame(): Frame,
 * }} `layout` shows a photo of the set unzoomed; `down` and `up` take every
 *   finger still touching after the change; `up` settles the drag offsets
 *   back to 0, names what the release did, and names a clean tap (a double
 *   tap reports once, as 'double', when it zooms)
 */
export const createPhotoGesture = () => {
  let viewport = { width: 1, height: 1 }
  let photo = { width: 1, height: 1 }
  let index = 0
  let count = 1
  let scale = 1
  let pan = { x: 0, y: 0 }
  let drag = { x: 0, y: 0 }
  /** @type {'idle' | 'undecided' | 'swipe' | 'dismiss' | 'ignored' | 'pan' | 'pinch'} */
  let mode = 'idle'
  let start = { x: 0, y: 0, t: 0 }
  let base = { scale: 1, x: 0, y: 0, spread: 1, u: 0, v: 0 }
  let last = { x: 0, y: 0, t: 0 }
  let velocity = { x: 0, y: 0 }
  let moved = false
  /** @type {{ x: number, y: number, t: number } | null} */
  let lastTap = null

  /** @returns {Frame} */
  const frame = () => ({ scale, x: pan.x, y: pan.y, dragX: drag.x, dragY: drag.y })

  /** @param {number} next */
  const clampPan = (next) => {
    const size = fitted(viewport, photo)
    return {
      x: clampTo(pan.x, Math.max(0, (size.width * next - viewport.width) / 2)),
      y: clampTo(pan.y, Math.max(0, (size.height * next - viewport.height) / 2)),
    }
  }

  /** @param {Point[]} points */
  const beginPinch = (points) => {
    const mid = midpoint(points)
    mode = 'pinch'
    base = {
      scale,
      x: pan.x,
      y: pan.y,
      spread: Math.max(1, spread(points)),
      u: (mid.x - viewport.width / 2 - pan.x) / scale,
      v: (mid.y - viewport.height / 2 - pan.y) / scale,
    }
    moved = true
  }

  /**
   * @param {Point} point
   * @param {number} t
   */
  const beginOne = (point, t) => {
    mode = scale > 1 ? 'pan' : 'undecided'
    start = { x: point.x, y: point.y, t }
    base = { ...base, x: pan.x, y: pan.y }
    last = { x: point.x, y: point.y, t }
    velocity = { x: 0, y: 0 }
  }

  /**
   * Zoom to a scale with the photo point under `at` staying under it.
   *
   * @param {Point} at
   * @param {number} next
   */
  const zoomAt = (at, next) => {
    const cx = at.x - viewport.width / 2
    const cy = at.y - viewport.height / 2
    pan = { x: cx - ((cx - pan.x) * next) / scale, y: cy - ((cy - pan.y) * next) / scale }
    scale = next
    pan = clampPan(scale)
  }

  /**
   * A clean tap on the photo: single toggles the viewer's chrome, double
   * zooms at the tap.
   *
   * @param {Point} point
   * @param {number} t
   * @returns {'single' | 'double'}
   */
  const tapped = (point, t) => {
    const double =
      lastTap !== null &&
      start.t - lastTap.t <= DOUBLE_TAP_MS &&
      Math.hypot(point.x - lastTap.x, point.y - lastTap.y) <= DOUBLE_TAP_SLOP
    if (!double) {
      lastTap = { x: point.x, y: point.y, t }
      return 'single'
    }
    lastTap = null
    if (scale > 1) {
      scale = 1
      pan = { x: 0, y: 0 }
    } else {
      zoomAt(point, DOUBLE_TAP_SCALE)
    }
    return 'double'
  }

  /** @returns {Outcome} */
  const release = () => {
    if (mode === 'swipe') {
      const far = Math.abs(drag.x) > viewport.width * PAGE_FRACTION
      const quick = Math.abs(velocity.x) > PAGE_SPEED
      const leftward = (far ? drag.x : velocity.x) < 0
      if ((far || quick) && leftward && index < count - 1) return 'next'
      if ((far || quick) && !leftward && index > 0) return 'previous'
      return 'none'
    }
    if (mode === 'dismiss') {
      const far = drag.y > viewport.height * DISMISS_FRACTION
      return far || velocity.y > DISMISS_SPEED ? 'dismiss' : 'none'
    }
    return 'none'
  }

  return {
    layout(nextViewport, natural, nextIndex, nextCount) {
      viewport = nextViewport
      photo = natural
      index = nextIndex
      count = nextCount
      scale = 1
      pan = { x: 0, y: 0 }
      drag = { x: 0, y: 0 }
      mode = 'idle'
      lastTap = null
    },
    down(points, t) {
      if (points.length >= 2) return beginPinch(points)
      const [point] = points
      if (point === undefined) return
      moved = false
      beginOne(point, t)
    },
    move(points, t) {
      if (mode === 'pinch' && points.length >= 2) {
        const mid = midpoint(points)
        scale = Math.min(MAX_SCALE, Math.max(1, (base.scale * spread(points)) / base.spread))
        pan = {
          x: mid.x - viewport.width / 2 - scale * base.u,
          y: mid.y - viewport.height / 2 - scale * base.v,
        }
        pan = clampPan(scale)
        return frame()
      }
      const [point] = points
      if (point === undefined || mode === 'idle' || mode === 'pinch') return frame()
      const dt = Math.max(1, t - last.t)
      velocity = { x: (point.x - last.x) / dt, y: (point.y - last.y) / dt }
      last = { x: point.x, y: point.y, t }
      const dx = point.x - start.x
      const dy = point.y - start.y
      if (!moved && Math.hypot(dx, dy) <= SLOP) return frame()
      moved = true
      if (mode === 'undecided') {
        mode = Math.abs(dx) > Math.abs(dy) ? 'swipe' : dy > 0 ? 'dismiss' : 'ignored'
      }
      if (mode === 'pan') {
        pan = { x: base.x + dx, y: base.y + dy }
        pan = clampPan(scale)
      } else if (mode === 'swipe') {
        const pastEdge = (dx > 0 && index === 0) || (dx < 0 && index === count - 1)
        drag = { x: pastEdge ? dx * EDGE_RESISTANCE : dx, y: 0 }
      } else if (mode === 'dismiss') {
        drag = { x: 0, y: Math.max(0, dy) }
      }
      return frame()
    },
    up(points, t) {
      if (mode === 'pinch' && points.length === 1) {
        beginOne(/** @type {Point} */ (points[0]), t)
        return { frame: frame(), outcome: 'none', tap: false }
      }
      if (points.length > 0) return { frame: frame(), outcome: 'none', tap: false }
      if (t - last.t > STILL_MS) velocity = { x: 0, y: 0 }
      const tap = !moved && mode !== 'idle' ? tapped(start, t) : false
      const outcome = release()
      drag = { x: 0, y: 0 }
      mode = 'idle'
      return { frame: frame(), outcome, tap }
    },
    frame,
  }
}
