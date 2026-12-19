/**
 * Compact age of a timestamp: now, 5m, 3h, 2d, 2w.
 *
 * @param {number} then epoch milliseconds
 * @param {number} now epoch milliseconds
 * @returns {string}
 */
export const relativeTime = (then, now) => {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
};

/**
 * A count in a few characters: exact below a thousand, then 1.2k, 34k, 1.3M.
 *
 * @param {number} count
 * @returns {string}
 */
export const compactNumber = (count) => {
  if (count < 1000) return String(count);
  if (count < 10_000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
};

/**
 * A dollar amount: two decimals from a dollar up, two significant digits
 * below, and a floor for amounts too small to show.
 *
 * @param {number} dollars
 * @returns {string}
 */
export const formatCost = (dollars) => {
  if (dollars === 0) return '$0';
  if (dollars < 0.0001) return '<$0.0001';
  if (dollars < 1) return `$${dollars.toPrecision(2)}`;
  return `$${dollars.toFixed(2)}`;
};
