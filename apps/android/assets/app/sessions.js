/**
 * @template {{ modified: number }} T
 * @typedef {{ label: string, sessions: T[] }} SessionGroup
 */

const DAY_MS = 86_400_000;

/**
 * The sessions page's list: chats grouped by the local day they were last
 * used — Today, Yesterday, Previous 7 days, Older — in that order, keeping
 * each chat's place within its group; groups with no chats are left out.
 *
 * @template {{ modified: number }} T
 * @param {T[]} sessions newest first
 * @param {number} now epoch ms
 * @returns {SessionGroup<T>[]}
 */
export const sessionGroups = (sessions, now) => {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  /** @type {Array<[string, number]>} label and the earliest time it holds */
  const bounds = [
    ['Today', midnight],
    ['Yesterday', midnight - DAY_MS],
    ['Previous 7 days', midnight - 7 * DAY_MS],
    ['Older', -Infinity],
  ];
  return bounds
    .map(([label, from], i) => {
      const until = i === 0 ? Infinity : (bounds[i - 1]?.[1] ?? Infinity);
      return {
        label,
        sessions: sessions.filter((s) => s.modified >= from && s.modified < until),
      };
    })
    .filter((group) => group.sessions.length > 0);
};
