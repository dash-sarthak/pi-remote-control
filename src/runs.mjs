import { sseFrame } from './sse.mjs'

/**
 * @typedef {import('./server.mjs').SessionHandle} SessionHandle
 * @typedef {import('../public/conversation.js').WireEvent} WireEvent
 * @typedef {import('../public/conversation.js').WireMessage} WireMessage
 * @typedef {import('node:http').ServerResponse} ServerResponse
 */

const HEARTBEAT_MS = 15_000

/**
 * One live session and its in-flight run. The run outlives any client
 * connection: every event is buffered until the run settles, so a client
 * that attaches late, or reconnects after a drop, replays the whole run
 * on top of the transcript snapshot taken when it started.
 *
 * @param {SessionHandle} handle
 */
export const createRun = (handle) => {
  let running = false
  /** @type {WireMessage[]} */
  let base = []
  /** @type {WireEvent[]} */
  let events = []
  /** @type {Set<ServerResponse>} */
  const clients = new Set()

  /** @param {WireEvent} event */
  const record = (event) => {
    if (!running) return
    events.push(event)
    const { type, ...data } = event
    for (const client of clients) client.write(sseFrame(type, data))
    if (type !== 'settled') return
    running = false
    events = []
    for (const client of clients) client.end()
    clients.clear()
  }
  handle.subscribe(record)

  return {
    handle,
    /** @returns {boolean} */
    isRunning: () => running,

    /**
     * Start a prompt without waiting for it. A rejected prompt is
     * recorded as an error frame and settles the run.
     *
     * @param {string} text
     * @param {Array<{ data: string, mimeType: string }>} [images]
     * @returns {Promise<boolean>} false when a run is already in flight
     */
    async start(text, images) {
      const snapshot = await handle.transcript()
      if (running) return false
      running = true
      base = snapshot
      /** @type {import('../public/conversation.js').WireEvent} */
      const userMessage =
        images !== undefined && images.length > 0
          ? { type: 'user_message', text, images }
          : { type: 'user_message', text }
      events = [userMessage]
      handle.prompt(text, images).catch((/** @type {unknown} */ error) => {
        record({ type: 'error', message: String(error) })
        record({ type: 'settled' })
      })
      return true
    },

    /**
     * Stream the session to a client: a snapshot, the buffered run, then
     * live events until settled. An idle session gets its transcript and
     * an immediate settled.
     *
     * @param {ServerResponse} res
     * @returns {Promise<void>}
     */
    async attach(res) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      if (!running) {
        res.write(
          sseFrame('snapshot', {
            running: false,
            messages: await handle.transcript(),
            model: await handle.model(),
          }),
        )
        res.end(sseFrame('settled', {}))
        return
      }
      res.write(
        sseFrame('snapshot', { running: true, messages: base, model: await handle.model() }),
      )
      for (const { type, ...data } of events) res.write(sseFrame(type, data))
      clients.add(res)
      const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS)
      res.on('close', () => {
        clearInterval(heartbeat)
        clients.delete(res)
      })
    },
  }
}
