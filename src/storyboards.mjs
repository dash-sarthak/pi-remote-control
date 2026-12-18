/**
 * YouTube's storyboards: the sheets of thumbnails the player shows under
 * its scrubber, uniform in time and shot-blind, but had for three small
 * image requests with no video download. The player answer carries one
 * spec line; this reads the levels out of it and tells where every tile
 * of a sheet sits, in time and in the grid, so the tiles can be stamped
 * with their time before the model sees them.
 *
 * @typedef {{
 *   level: number, width: number, height: number, frameCount: number,
 *   columns: number, rows: number, intervalMs: number, sheets: string[],
 * }} Storyboard one level of a video's storyboard, finest last
 * @typedef {{ index: number, tMs: number, col: number, row: number }} Tile
 */

import { clock } from './captions.mjs'

/** A stamp sits this far inside its tile's corner. */
const STAMP_INSET = 4

/**
 * The levels of a video's storyboard, in YouTube's order: `spec` is
 * `url|level|…`, a level `width#height#count#columns#rows#interval#name#sigh`,
 * its sheet addresses made from the url by `$L` (the level), `$N` (the
 * sheet name) and `$M` (the sheet number). Frames are spaced evenly over
 * the video's length; a level whose nominal interval is zero, or a video
 * of unknown length, falls back to the nominal one. A malformed level, or
 * a video without storyboards, gives an empty list.
 *
 * @param {string | undefined} spec the player answer's storyboard spec
 * @param {number | null} durationSeconds the video's length
 * @returns {Storyboard[]}
 */
export const storyboardsOf = (spec, durationSeconds) => {
  if (spec === undefined || spec === '') return []
  const [base, ...levels] = spec.split('|')
  if (base === undefined || !base.startsWith('https://')) return []
  const total = durationMs(durationSeconds)
  /** @type {Storyboard[]} */
  const read = []
  levels.forEach((text, level) => {
    const parts = text.split('#')
    if (parts.length !== 8) return
    const [width, height, frameCount, columns, rows, nominal] = parts.map(Number)
    const name = parts[6] ?? ''
    const sigh = parts[7] ?? ''
    if (![width, height, frameCount, columns, rows].every((n) => n !== undefined && n > 0)) {
      return
    }
    const url = `${base.replace('$L', String(level)).replace('$N', name)}&sigh=${sigh}`
    const perSheet = /** @type {number} */ (columns) * /** @type {number} */ (rows)
    const sheetCount = Math.ceil(/** @type {number} */ (frameCount) / perSheet)
    read.push({
      level,
      width: /** @type {number} */ (width),
      height: /** @type {number} */ (height),
      frameCount: /** @type {number} */ (frameCount),
      columns: /** @type {number} */ (columns),
      rows: /** @type {number} */ (rows),
      intervalMs:
        total > 0
          ? Math.round(total / /** @type {number} */ (frameCount))
          : /** @type {number} */ (nominal),
      sheets:
        name.includes('$M') && sheetCount > 1
          ? Array.from({ length: sheetCount }, (_, sheet) => url.replace('$M', String(sheet)))
          : [url.replace('$M', '0')],
    })
  })
  return read
}

/**
 * @param {number | null} durationSeconds
 * @returns {number} milliseconds, 0 when unknown
 */
const durationMs = (durationSeconds) =>
  durationSeconds === null || !Number.isFinite(durationSeconds) ? 0 : durationSeconds * 1000

/**
 * The tiles of one sheet of a level, row-major, each with the moment it
 * shows; a sheet past the last frame, or of nothing, has none.
 *
 * @param {Storyboard | undefined} level
 * @param {number} sheet
 * @returns {Tile[]}
 */
export const tilesOf = (level, sheet) => {
  if (level === undefined || sheet < 0 || sheet >= level.sheets.length) return []
  const perSheet = level.columns * level.rows
  /** @type {Tile[]} */
  const tiles = []
  for (let inside = 0; inside < perSheet; inside += 1) {
    const index = sheet * perSheet + inside
    if (index >= level.frameCount) break
    tiles.push({
      index,
      tMs: index * level.intervalMs,
      col: inside % level.columns,
      row: Math.floor(inside / level.columns),
    })
  }
  return tiles
}

/**
 * The sheets of a level whose tiles fall inside a stretch of the video.
 *
 * @param {Storyboard | undefined} level
 * @param {number} fromMs
 * @param {number} toMs
 * @returns {number[]} sheet numbers, in order
 */
export const covering = (level, fromMs, toMs) => {
  if (level === undefined || toMs <= fromMs) return []
  /** @type {number[]} */
  const shown = []
  for (let sheet = 0; sheet < level.sheets.length; sheet += 1) {
    if (tilesOf(level, sheet).some((tile) => tile.tMs >= fromMs && tile.tMs < toMs))
      shown.push(sheet)
  }
  return shown
}

/**
 * Where to stamp each tile of a sheet with its time: the tile's top-left
 * corner, a little way in.
 *
 * @param {Storyboard | undefined} level
 * @param {number} sheet
 * @returns {Array<{ x: number, y: number, text: string }>}
 */
export const labelsOf = (level, sheet) => {
  if (level === undefined) return []
  return tilesOf(level, sheet).map((tile) => ({
    x: tile.col * level.width + STAMP_INSET,
    y: tile.row * level.height + STAMP_INSET,
    text: clock(tile.tMs),
  }))
}
