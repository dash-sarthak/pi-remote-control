/**
 * Time-of-day greeting for the home screen: short, names the part of
 * the day, never the same line twice in a row.
 *
 * @param {Date} now
 * @returns {string}
 */
export const greeting = (now) => {
  const hour = now.getHours()
  let bucket
  if (hour >= 23 || hour < 5) bucket = 'night'
  else if (hour < 12) bucket = 'morning'
  else if (hour < 17) bucket = 'afternoon'
  else bucket = 'evening'
  const lines = linesFor(bucket)
  const index = Math.floor(Math.random() * lines.length)
  const line = lines[index] ?? ''
  const distinct =
    line === lastByBucket.get(bucket) ? (lines[(index + 1) % lines.length] ?? '') : line
  lastByBucket.set(bucket, distinct)
  return distinct
}

/** @type {Map<string, string>} */
const lastByBucket = new Map()

/**
 * A greeting that holds its line while the home screen stays up, so renders
 * that merely reflect typing do not re-roll it. The line re-rolls when the
 * home screen (re)appears, not per render.
 *
 * @returns {(home: boolean, now: Date) => string} pass whether the home
 *   screen is shown; the held line comes back (empty while it is hidden)
 */
export const greetingHolder = () => {
  let line = ''
  let shown = false
  return (home, now) => {
    if (home && !shown) line = greeting(now)
    shown = home
    return line
  }
}

/**
 * @param {string} bucket
 * @returns {string[]}
 */
const linesFor = (bucket) => {
  switch (bucket) {
    case 'night':
      return ['Late night', 'Up late tonight', 'Another sleepless night', 'The night shift']
    case 'morning':
      return ['Good morning', 'Fresh morning', 'Early morning thoughts']
    case 'afternoon':
      return ['Good afternoon', 'Slow afternoon', 'Afternoon']
    default:
      return ['Good evening', 'Quiet evening', 'Evening']
  }
}
