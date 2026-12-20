/**
 * Unbricking a session file the provider's safety filter killed: every
 * picture in its history replaced, line for line, with a note saying why.
 * The filter (GLM's code 1301) refuses the request that carries a picture
 * it dislikes, and a chat's whole history rides every request — so one
 * such picture in a saved chat makes every later turn die the same death,
 * and the agent cannot even explain it. With the pictures gone from the
 * file, the chat lives again once the server reloads it. Run by
 * `src/session-repair-cli.mjs`, which backs the file up first; the live
 * guard that keeps a chat from getting there is `src/eviction.mjs`.
 */

/** What stands in for a removed picture. */
export const NOTE =
  '[picture removed 2026-12-15: the provider’s safety filter refused the request that carried it, code 1301; it would have refused every later turn]'

/**
 * The lines of a session file with every picture replaced by the note.
 * A line that is not JSON, or not a message, is passed through as it is;
 * so is a message without pictures.
 *
 * @param {string[]} lines one JSON document each, as pi writes them
 * @returns {{ lines: string[], replaced: number }}
 */
export const unbrickingLines = (lines) => {
  let replaced = 0
  const out = lines.map((line) => {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      return line
    }
    const content = entry?.message?.content
    if (entry?.type !== 'message' || !Array.isArray(content)) return line
    if (!content.some((/** @type {{ type?: unknown }} */ part) => part?.type === 'image'))
      return line
    let here = 0
    entry.message.content = content.map((/** @type {{ type?: unknown }} */ part) => {
      if (part?.type !== 'image') return part
      here += 1
      return { type: 'text', text: NOTE }
    })
    replaced += here
    return JSON.stringify(entry)
  })
  return { lines: out, replaced }
}
