/**
 * Inline stroke icons (Lucide geometry, ISC license). Markup is constant
 * and trusted; nothing user-supplied reaches it.
 */
const paths = {
  menu: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrowUp: '<path d="m5 12 7-7 7 7M12 19V5"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/>',
  pencil: '<path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L7 18.8l-4 1 1-4Z"/>',
  wrench:
    '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4Z"/>',
  thought:
    '<path d="M12 3a6 6 0 0 0-3.5 10.9V16a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.1A6 6 0 0 0 12 3Z"/><path d="M10 20h4"/>',
  folder:
    '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  circleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  up: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
  textSelect:
    '<path d="M5 3a2 2 0 0 0-2 2M19 3a2 2 0 0 1 2 2M21 19a2 2 0 0 1-2 2M5 21a2 2 0 0 1-2-2M9 3h1M9 21h1M14 3h1M14 21h1M3 9v1M21 9v1M3 14v1M21 14v1"/><path d="M7 8h10M7 12h10M7 16h6"/>',
  trash:
    '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>',
}

/**
 * The pi mark: a 4×4 pixel grid in one path, drawn with the even-odd rule
 * so the hole in the P stays open. Shared with the launcher icon
 * (java/res/drawable/ic_launcher_foreground.xml) and public/icon.svg.
 */
export const LOGO_PATH = 'M0 0h3v2H2v1H1v1H0zM1 1v1h1V1zM3 2h1v2H3z'

/**
 * @param {readonly string[]} rows pixel grid, `#` filled and anything else empty
 * @returns {string} one path drawing each horizontal run of filled cells as a
 *   unit-high rectangle; runs never overlap, so the default fill rule applies
 */
export const pixelPath = (rows) =>
  rows
    .flatMap((row, y) =>
      [...row.matchAll(/#+/g)].map(
        (run) => `M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`,
      ),
    )
    .join('')

/**
 * The PiChat wordmark on an 8-row grid: the pi mark at double scale, then
 * "chat" in single-size pixels: its x-height matches the i, h rises to the
 * top of the P, t a little lower.
 */
export const WORDMARK = Object.freeze([
  '######........#..........',
  '######........#..........',
  '##..##........#........#.',
  '##..##........#........#.',
  '####..##..###.###.##..###',
  '####..##..#...#.#...#..#.',
  '##....##..#...#.#.#.#..#.',
  '##....##..###.#.#..##..##',
])

export const WORDMARK_PATH = pixelPath(WORDMARK)

/** @typedef {keyof typeof paths} IconName */

/**
 * @param {IconName} name
 * @returns {HTMLElement} a span wrapping the 24×24 stroke icon
 */
export const icon = (name) => {
  const span = document.createElement('span')
  span.className = 'icon'
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`
  return span
}
