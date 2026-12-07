/**
 * Compact age of a timestamp: now, 5m, 3h, 2d, 2w.
 *
 * @param {number} then epoch milliseconds
 * @param {number} now epoch milliseconds
 * @returns {string}
 */
export const relativeTime = (then, now) => {
  const minutes = Math.floor((now - then) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return `${Math.floor(days / 7)}w`
}
