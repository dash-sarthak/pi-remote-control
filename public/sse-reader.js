/**
 * Parse server-sent events out of a stream of chunks, as required for
 * POST endpoints where the browser's EventSource (GET-only) cannot go.
 * Accepts any async iterable of strings or byte arrays; yields
 * `{ event, data }` frames with data JSON-parsed when possible.
 *
 * @param {AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>} chunks
 * @returns {AsyncGenerator<{ event: string, data: any }, void, unknown>}
 */
export async function* readSse(chunks) {
  let buffer = ''
  for await (const chunk of chunks) {
    buffer += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    const { frames, rest } = splitFrames(buffer)
    for (const frame of frames) yield frame
    buffer = rest
  }
  for (const frame of splitFrames(buffer + '\n').frames) yield frame
}

/**
 * Extract every complete frame from the buffer.
 *
 * @param {string} buffer
 * @returns {{ frames: Array<{ event: string, data: any }>, rest: string }}
 */
const splitFrames = (buffer) => {
  const frames = []
  let start = 0
  while (true) {
    const end = buffer.indexOf('\n\n', start)
    if (end === -1) break
    const frame = parseFrame(buffer.slice(start, end))
    if (frame !== null) frames.push(frame)
    start = end + 2
  }
  return { frames, rest: buffer.slice(start) }
}

/**
 * @param {string} block
 * @returns {{ event: string, data: any } | null} null when the block has no
 *   data lines, which per the SSE spec aborts dispatch.
 */
const parseFrame = (block) => {
  let event = 'message'
  const dataLines = []
  for (const line of block.split('\n')) {
    if (line.startsWith(':') || line === '') continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') event = value
    if (field === 'data') dataLines.push(value)
  }
  if (dataLines.length === 0) return null
  const raw = dataLines.join('\n')
  let data = /** @type {any} */ (raw)
  try {
    data = JSON.parse(raw)
  } catch {
    // keep raw text
  }
  return { event, data }
}
