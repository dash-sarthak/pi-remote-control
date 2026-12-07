/**
 * The test bench: an agent's scripted run of the real app (or a UI
 * fixture) on the phone. Real touches go in through the shell, frames come
 * back from it, and scripts run in the page. This module is the pure part:
 * what a plan may hold and how its steps play out over time.
 *
 * @typedef {[number, number, number]} TouchPoint x and y in css px, then ms since the previous point
 * @typedef {string | { surface: string, at?: [number, number], label?: string }
 *   | { segment: number, at?: [number, number] }} BenchTarget
 *   a gesture's landing place: a named surface ('composer'), a point inside one
 *   (`at` as ratios of its size), a labelled control inside one, or a transcript row
 * @typedef {{ tap: BenchTarget, film?: boolean }
 *   | { hold: BenchTarget, ms?: number, film?: boolean }
 *   | { drag: { on: BenchTarget, dx: number, dy: number, ms?: number, holdMs?: number }, film?: boolean }
 *   | { swipe: { on: BenchTarget, dir: 'up' | 'down' | 'left' | 'right' }, film?: boolean }} BenchGesture
 * @typedef {{ act: { chat: string } | { home: true } | { drawer: 'open' | 'closed' } }} BenchAct
 *   setup done through the page, not through touches: open a chat by id or
 *   title, go home, set the drawer
 * @typedef {{ touch: TouchPoint[], film?: boolean }
 *   | { wait: number }
 *   | { frame: string }
 *   | { run: string }
 *   | BenchGesture
 *   | BenchAct} BenchStep
 *   `run` is the body of an async function, run in the page; what it returns is logged
 * @typedef {{ id: string, page: string, steps: BenchStep[] }} BenchRequest
 *   `page` is `app` (the real app, read-only) or a fixture's name
 * @typedef {{ kind: 'down' | 'move' | 'up', x: number, y: number, at: number }} TouchEvent
 * @typedef {{ step: number, did: string, value?: unknown, error?: string }} BenchLogEntry
 * @typedef {{
 *   touch(kind: 'down' | 'move' | 'up', x: number, y: number): void,
 *   frame(label: string): void,
 *   sleep(ms: number): Promise<void>,
 *   evaluate(source: string): Promise<unknown>,
 *   locate?(target: BenchTarget): Promise<{ x: number, y: number, w: number, h: number } | null>,
 *   viewport?(): { w: number, h: number },
 *   act?(what: BenchAct['act']): Promise<unknown>,
 * }} BenchHands
 */

/** A bench id as pi-serve mints them (a UUID). */
const ID = /^[0-9a-f-]{8,64}$/

/** `app`, or a fixture named by its file in tools/visual, without `.html`. */
const PAGE = /^[a-z0-9-]+$/

const MAX_STEPS = 60
const MAX_POINTS = 200
const MAX_DELAY_MS = 10_000
const MAX_COORDINATE = 10_000
const MAX_SOURCE = 4000
const MAX_LABEL = 60

/** How often a filmed touch takes a frame, and for how long after it lifts. */
const FILM_EVERY_MS = 100
const FILM_AFTER_MS = 400

/** A tap's press length. */
const TAP_MS = 50
/** A hold's default press length. */
const HOLD_MS = 500
/** A drag's default travel time, and how many moves it takes. */
const DRAG_MS = 300
const DRAG_STEPS = 8
/** A swipe's travel: this much of the viewport, in this long, in this many moves. */
const SWIPE_PART = 0.35
const SWIPE_MS = 200
const SWIPE_STEPS = 5
/** How close to the screen's edge a gesture may go. */
const SCREEN_EDGE = 10

/**
 * @param {unknown} value
 * @param {number} max
 * @returns {value is number}
 */
const inRange = (value, max) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max

/** A surface name safe for a selector. */
const NAME = /^[a-z0-9-]+$/

/**
 * @param {unknown} value
 * @returns {value is [number, number]}
 */
const isRatio = (value) =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((each) => typeof each === 'number' && each >= 0 && each <= 1)

/**
 * @param {unknown} value
 * @returns {value is BenchTarget}
 */
const isTarget = (value) => {
  if (typeof value === 'string') return NAME.test(value)
  if (value === null || typeof value !== 'object') return false
  const fields = /** @type {Record<string, unknown>} */ (value)
  if ('segment' in fields) {
    return (
      Number.isInteger(fields.segment) &&
      /** @type {number} */ (fields.segment) >= 0 &&
      (fields.at === undefined || isRatio(fields.at))
    )
  }
  return (
    typeof fields.surface === 'string' &&
    NAME.test(fields.surface) &&
    (fields.at === undefined || isRatio(fields.at)) &&
    (fields.label === undefined ||
      (typeof fields.label === 'string' && fields.label.length <= MAX_LABEL))
  )
}

/**
 * @param {unknown} value
 * @returns {value is BenchAct['act']}
 */
const isAct = (value) => {
  if (value === null || typeof value !== 'object') return false
  const fields = /** @type {Record<string, unknown>} */ (value)
  if ('chat' in fields) return typeof fields.chat === 'string' && fields.chat.length <= MAX_LABEL
  if ('home' in fields) return fields.home === true
  if ('drawer' in fields) return fields.drawer === 'open' || fields.drawer === 'closed'
  return false
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
const inReach = (value) =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE

/**
 * @param {unknown} step
 * @returns {step is BenchStep}
 */
const isStep = (step) => {
  if (step === null || typeof step !== 'object') return false
  const fields = /** @type {Record<string, unknown>} */ (step)
  if ('touch' in fields) {
    const points = fields.touch
    return (
      Array.isArray(points) &&
      points.length >= 2 &&
      points.length <= MAX_POINTS &&
      points.every(
        (point) =>
          Array.isArray(point) &&
          point.length === 3 &&
          inRange(point[0], MAX_COORDINATE) &&
          inRange(point[1], MAX_COORDINATE) &&
          inRange(point[2], MAX_DELAY_MS),
      ) &&
      (fields.film === undefined || typeof fields.film === 'boolean')
    )
  }
  if ('wait' in fields) return inRange(fields.wait, MAX_DELAY_MS)
  if ('frame' in fields) return typeof fields.frame === 'string' && fields.frame.length <= MAX_LABEL
  if ('run' in fields) return typeof fields.run === 'string' && fields.run.length <= MAX_SOURCE
  const filmOk = fields.film === undefined || typeof fields.film === 'boolean'
  if ('tap' in fields) return isTarget(fields.tap) && filmOk
  if ('hold' in fields) {
    return (
      isTarget(fields.hold) &&
      (fields.ms === undefined || inRange(fields.ms, MAX_DELAY_MS)) &&
      filmOk
    )
  }
  if ('drag' in fields) {
    const drag = fields.drag
    if (drag === null || typeof drag !== 'object') return false
    const d = /** @type {Record<string, unknown>} */ (drag)
    return (
      isTarget(d.on) &&
      inReach(d.dx) &&
      inReach(d.dy) &&
      (d.ms === undefined || (inRange(d.ms, MAX_DELAY_MS) && d.ms > 0)) &&
      (d.holdMs === undefined || inRange(d.holdMs, MAX_DELAY_MS)) &&
      filmOk
    )
  }
  if ('swipe' in fields) {
    const swipe = fields.swipe
    if (swipe === null || typeof swipe !== 'object') return false
    const s = /** @type {Record<string, unknown>} */ (swipe)
    return isTarget(s.on) && ['up', 'down', 'left', 'right'].includes(String(s.dir)) && filmOk
  }
  if ('act' in fields) return isAct(fields.act)
  return false
}

/**
 * A bench request from pi-serve, or null when anything in it could reach
 * past its place in a url or a script, or is a step the bench cannot play.
 *
 * @param {unknown} data
 * @returns {BenchRequest | null}
 */
export const benchRequestOf = (data) => {
  if (data === null || typeof data !== 'object') return null
  const { id, page, steps } = /** @type {Record<string, unknown>} */ (data)
  if (typeof id !== 'string' || !ID.test(id)) return null
  if (typeof page !== 'string' || !PAGE.test(page)) return null
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) return null
  if (!steps.every(isStep)) return null
  return { id, page, steps }
}

/**
 * A touch's path as the events a finger makes: down at the first point,
 * a move to each later point after its delay, up where the last move ends.
 *
 * @param {TouchPoint[]} points
 * @returns {TouchEvent[]}
 */
export const touchEvents = (points) => {
  /** @type {TouchEvent[]} */
  const events = []
  let at = 0
  points.forEach(([x, y, delay], i) => {
    at += i === 0 ? 0 : delay
    events.push({ kind: i === 0 ? 'down' : 'move', x, y, at })
  })
  const last = events.at(-1)
  if (last !== undefined) events.push({ ...last, kind: 'up' })
  return events
}

/**
 * Where a gesture lands inside its target's rect: the named point, or the centre.
 *
 * @param {BenchTarget} target
 * @param {{ x: number, y: number, w: number, h: number }} rect
 * @returns {[number, number]}
 */
const pointIn = (target, rect) => {
  const at = typeof target === 'object' && target.at !== undefined ? target.at : [0.5, 0.5]
  return [Math.round(rect.x + rect.w * Number(at[0])), Math.round(rect.y + rect.h * Number(at[1]))]
}

/**
 * @param {number} value
 * @param {number} low
 * @param {number} high
 * @returns {number}
 */
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

/**
 * A gesture as a touch's path: taps and holds stay put, a drag holds then
 * moves in even steps, a swipe flings a fixed share of the screen in its
 * direction, stopping short of the edge.
 *
 * @param {BenchGesture} step
 * @param {{ x: number, y: number, w: number, h: number }} rect the target's place on screen
 * @param {{ w: number, h: number }} viewport
 * @returns {TouchPoint[]}
 */
export const gesturePoints = (step, rect, viewport) => {
  if ('tap' in step) {
    const [x, y] = pointIn(step.tap, rect)
    return [
      [x, y, 0],
      [x, y, TAP_MS],
    ]
  }
  if ('hold' in step) {
    const [x, y] = pointIn(step.hold, rect)
    return [
      [x, y, 0],
      [x, y, step.ms ?? HOLD_MS],
    ]
  }
  if ('drag' in step) {
    const { on, dx, dy, ms = DRAG_MS, holdMs = 0 } = step.drag
    const [x, y] = pointIn(on, rect)
    /** @type {TouchPoint[]} */
    const points = [[x, y, 0]]
    if (holdMs > 0) points.push([x, y, holdMs])
    for (let i = 1; i <= DRAG_STEPS; i++) {
      points.push([
        Math.round(x + (dx * i) / DRAG_STEPS),
        Math.round(y + (dy * i) / DRAG_STEPS),
        Math.round(ms / DRAG_STEPS),
      ])
    }
    return points
  }
  const { on, dir } = step.swipe
  const [x, y] = pointIn(on, rect)
  const dx =
    dir === 'left' ? -viewport.w * SWIPE_PART : dir === 'right' ? viewport.w * SWIPE_PART : 0
  const dy = dir === 'up' ? -viewport.h * SWIPE_PART : dir === 'down' ? viewport.h * SWIPE_PART : 0
  const endX = clamp(x + dx, SCREEN_EDGE, viewport.w - SCREEN_EDGE)
  const endY = clamp(y + dy, SCREEN_EDGE, viewport.h - SCREEN_EDGE)
  /** @type {TouchPoint[]} */
  const points = [[x, y, 0]]
  for (let i = 1; i <= SWIPE_STEPS; i++) {
    points.push([
      Math.round(x + ((endX - x) * i) / SWIPE_STEPS),
      Math.round(y + ((endY - y) * i) / SWIPE_STEPS),
      SWIPE_MS / SWIPE_STEPS,
    ])
  }
  return points
}

/**
 * @param {unknown} value
 * @returns {unknown} the value as JSON carries it, or a description when it cannot
 */
const jsonSafe = (value) => {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}

/**
 * Play a touch path, and when filmed, a frame every `FILM_EVERY_MS` from
 * its start until `FILM_AFTER_MS` after it lifts; at a shared moment the
 * touch goes first, so the frame shows what it did.
 *
 * @param {TouchPoint[]} points
 * @param {boolean} film
 * @param {number} number the step's 1-based place in the plan
 * @param {BenchHands} hands
 * @returns {Promise<string>} what the play did, for the log
 */
const playPoints = async (points, film, number, hands) => {
  const events = touchEvents(points)
  const lifted = events.at(-1)?.at ?? 0
  /** @type {Array<{ at: number, act: () => void }>} */
  const timeline = events.map((event) => ({
    at: event.at,
    act: () => hands.touch(event.kind, event.x, event.y),
  }))
  if (film) {
    for (let at = 0; at <= lifted + FILM_AFTER_MS; at += FILM_EVERY_MS) {
      timeline.push({ at, act: () => hands.frame(`${number} +${at}ms`) })
    }
  }
  const ordered = timeline
    .map((entry, order) => ({ ...entry, order }))
    .sort((a, b) => a.at - b.at || a.order - b.order)
  let elapsed = 0
  for (const { at, act } of ordered) {
    if (at > elapsed) await hands.sleep(at - elapsed)
    elapsed = Math.max(elapsed, at)
    act()
  }
  const frames = film
    ? `, filmed ${Math.floor((lifted + FILM_AFTER_MS) / FILM_EVERY_MS) + 1} frames`
    : ''
  return `${points.length} points over ${lifted}ms${frames}`
}

/**
 * Play a touch, and when filmed, a frame every `FILM_EVERY_MS` from its
 * start until `FILM_AFTER_MS` after it lifts; at a shared moment the
 * touch goes first, so the frame shows what it did.
 *
 * @param {Extract<BenchStep, { touch: TouchPoint[] }>} step
 * @param {number} number the step's 1-based place in the plan
 * @param {BenchHands} hands
 * @returns {Promise<BenchLogEntry>}
 */
const playTouch = async (step, number, hands) => {
  const played = await playPoints(step.touch, step.film === true, number, hands)
  return { step: number, did: `touch ${played}` }
}

/**
 * A gesture step's target, as the log names it.
 *
 * @param {BenchTarget} target
 * @returns {string}
 */
const targetName = (target) =>
  typeof target === 'string'
    ? target
    : 'segment' in target
      ? `segment ${target.segment}`
      : target.label !== undefined
        ? `${target.surface} "${target.label}"`
        : target.surface

/**
 * @param {BenchGesture} step
 * @returns {string}
 */
const gestureDid = (step) => {
  if ('tap' in step) return `tap ${targetName(step.tap)}`
  if ('hold' in step) return `hold ${targetName(step.hold)} ${step.ms ?? HOLD_MS}ms`
  if ('drag' in step) return `drag ${targetName(step.drag.on)} by ${step.drag.dx},${step.drag.dy}`
  return `swipe ${targetName(step.swipe.on)} ${step.swipe.dir}`
}

/**
 * @param {BenchGesture} step
 * @returns {BenchTarget}
 */
const gestureTarget = (step) => {
  if ('tap' in step) return step.tap
  if ('hold' in step) return step.hold
  if ('drag' in step) return step.drag.on
  return step.swipe.on
}

/**
 * Play a gesture: locate its target on screen, compile its path, play it.
 *
 * @param {BenchGesture} step
 * @param {number} number
 * @param {BenchHands} hands
 * @returns {Promise<BenchLogEntry>}
 */
const playGesture = async (step, number, hands) => {
  const did = gestureDid(step)
  if (hands.locate === undefined || hands.viewport === undefined) {
    return { step: number, did, error: 'this bench cannot play gestures' }
  }
  const rect = await hands.locate(gestureTarget(step))
  if (rect === null) return { step: number, did, error: 'no such surface on screen' }
  const points = gesturePoints(step, rect, hands.viewport())
  const played = await playPoints(points, 'film' in step && step.film === true, number, hands)
  return { step: number, did: `${did} (${played})` }
}

/**
 * Play a bench plan's steps in order and log what each did. A script that
 * throws is logged and the plan plays on.
 *
 * @param {BenchStep[]} steps
 * @param {BenchHands} hands
 * @returns {Promise<BenchLogEntry[]>}
 */
export const runBench = async (steps, hands) => {
  /** @type {BenchLogEntry[]} */
  const log = []
  for (const [i, step] of steps.entries()) {
    const number = i + 1
    if ('touch' in step) {
      log.push(await playTouch(step, number, hands))
    } else if ('tap' in step || 'hold' in step || 'drag' in step || 'swipe' in step) {
      log.push(await playGesture(step, number, hands))
    } else if ('act' in step) {
      const did = `act ${JSON.stringify(step.act)}`
      if (hands.act === undefined) {
        log.push({ step: number, did, error: 'this bench cannot take actions' })
        continue
      }
      try {
        const value = jsonSafe(await hands.act(step.act))
        log.push(value === undefined ? { step: number, did } : { step: number, did, value })
      } catch (error) {
        log.push({ step: number, did, error: String(error) })
      }
    } else if ('wait' in step) {
      await hands.sleep(step.wait)
      log.push({ step: number, did: `wait ${step.wait}ms` })
    } else if ('frame' in step) {
      hands.frame(step.frame)
      log.push({ step: number, did: `frame "${step.frame}"` })
    } else {
      try {
        const value = jsonSafe(await hands.evaluate(step.run))
        log.push(
          value === undefined ? { step: number, did: 'run' } : { step: number, did: 'run', value },
        )
      } catch (error) {
        log.push({ step: number, did: 'run', error: String(error) })
      }
    }
  }
  return log
}
