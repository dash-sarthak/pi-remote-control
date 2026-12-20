/**
 * The long-press gesture as a small state machine: a press fires after
 * `delay` ms unless the pointer lifts or travels beyond `slop` px first.
 * The click that ends a fired press must not act, so callers ask
 * `takeClick()` before handling a click. Every touch should call `down`,
 * with a null target when it lands outside any long-press target, so a
 * swallowed click that never arrived cannot eat the next tap. Timers are
 * injected; `delayOf` gives a target its own hold, else `delay`.
 *
 * @template T
 * @param {{
 *   slop: number,
 *   delay?: number,
 *   delayOf?: (target: T) => number,
 *   schedule: (task: () => void, ms: number) => number,
 *   cancel: (id: number) => void,
 *   onPress: (target: T) => void,
 * }} options
 * @returns {{
 *   down(target: T | null, x: number, y: number): void,
 *   move(x: number, y: number): void,
 *   up(): void,
 *   takeClick(): boolean,
 * }}
 */
export const createLongPress = ({ slop, delay = 450, delayOf, schedule, cancel, onPress }) => {
  /** @type {number | null} */
  let timer = null
  let origin = { x: 0, y: 0 }
  let swallowClick = false
  const stop = () => {
    if (timer !== null) cancel(timer)
    timer = null
  }
  return {
    down(target, x, y) {
      stop()
      swallowClick = false
      origin = { x, y }
      if (target === null) return
      timer = schedule(
        () => {
          timer = null
          swallowClick = true
          onPress(target)
        },
        delayOf?.(target) ?? delay,
      )
    },
    move(x, y) {
      if (Math.hypot(x - origin.x, y - origin.y) > slop) stop()
    },
    up: stop,
    takeClick() {
      const acts = !swallowClick
      swallowClick = false
      return acts
    },
  }
}
