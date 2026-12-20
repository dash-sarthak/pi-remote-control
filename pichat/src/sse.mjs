/**
 * Frame one server-sent event with its JSON payload.
 *
 * @param {string} event SSE event name the client listens for
 * @param {Record<string, unknown>} data JSON-serializable payload
 * @returns {string} a complete frame, terminated by a blank line
 */
export const sseFrame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
