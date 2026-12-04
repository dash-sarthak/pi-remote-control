/**
 * The test bench: an agent's scripted run of the real app (or a UI
 * fixture) on the phone. Real touches go in through the shell, frames come
 * back from it, and scripts run in the page. This module is the pure part:
 * what a plan may hold and how its steps play out over time.
 *
 * @typedef {[number, number, number]} TouchPoint x and y in css px, then ms since the previous point
 * @typedef {{ touch: TouchPoint[], film?: boolean }
 *   | { wait: number }
 *   | { frame: string }
 *   | { run: string }} BenchStep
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

/**
 * @param {unknown} value
 * @param {number} max
 * @returns {value is number}
 */
const inRange = (value, max) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max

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
  const events = touchEvents(step.touch)
  const lifted = events.at(-1)?.at ?? 0
  /** @type {Array<{ at: number, act: () => void }>} */
  const timeline = events.map((event) => ({
    at: event.at,
    act: () => hands.touch(event.kind, event.x, event.y),
  }))
  if (step.film === true) {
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
  const frames =
    step.film === true
      ? `, filmed ${Math.floor((lifted + FILM_AFTER_MS) / FILM_EVERY_MS) + 1} frames`
      : ''
  return { step: number, did: `touch ${step.touch.length} points over ${lifted}ms${frames}` }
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
