import { withoutDocumentContent } from '../public/documents.js'
import { sseFrame } from './sse.mjs'

/**
 * @typedef {import('./server.mjs').SessionHandle} SessionHandle
 * @typedef {import('../public/conversation.js').WireEvent} WireEvent
 * @typedef {import('../public/conversation.js').WireMessage} WireMessage
 * @typedef {import('node:http').ServerResponse} ServerResponse
 */

const HEARTBEAT_MS = 15_000

/**
 * The reply finished while nobody was listening: hand the chat's name to
 * the notifier, best-effort — a failed name lookup still notifies, with
 * no name.
 *
 * @param {SessionHandle} handle
 * @param {(name: string | null) => void} notify
 */
const notifyAbsentClient = (handle, notify) => {
  handle
    .name()
    .then(notify)
    .catch(() => notify(null))
}

/**
 * One live session and its in-flight run. The run outlives any client
 * connection: every event is buffered until the run settles, so a client
 * that attaches late, or reconnects after a drop, replays the whole run
 * on top of the transcript snapshot taken when it started.
 *
 * A run that starts on an unnamed chat also names it — from its first user
 * message, in parallel with the reply — and streams a `title` event to
 * attached clients; snapshots carry the chat's name. Naming is best-effort:
 * no title leaves the chat unnamed.
 *
 * @param {SessionHandle} handle
 * @param {{
 *   suggestTitle?: (firstMessage: string) => Promise<string | null>,
 *   notify?: (name: string | null) => void,
 * }} [options]
 */
export const createRun = (handle, { suggestTitle = async () => null, notify = () => {} } = {}) => {
  let running = false
  /** whether the run in flight is only commands of yours, which settle it themselves */
  let bashOnly = false
  let commandsRunning = 0
  let commandsRun = 0
  let naming = false
  let echoPending = false
  /** @type {WireMessage[]} */
  let base = []
  /** @type {WireEvent[]} */
  let events = []
  /** @type {Set<ServerResponse>} */
  const clients = new Set()

  /** @param {WireEvent} event */
  const record = (event) => {
    if (!running) return
    if (event.type === 'user_message' && echoPending) {
      echoPending = false
      return
    }
    events.push(event)
    const { type, ...data } = event
    for (const client of clients) client.write(sseFrame(type, data))
    if (type !== 'settled') return
    running = false
    bashOnly = false
    events = []
    const listening = clients.size > 0
    for (const client of clients) client.end()
    clients.clear()
    if (!listening) notifyAbsentClient(handle, notify)
  }
  handle.subscribe(record)

  /**
   * @param {WireMessage[]} snapshot the transcript before this run
   * @param {string} text this run's prompt, which names a brand-new chat
   */
  const nameIfUntitled = async (snapshot, text) => {
    if (naming || (await handle.name()) !== null) return
    naming = true
    try {
      const first = snapshot.find(
        (message) => message.role === 'user' && message.text.trim() !== '',
      )
      const title = await suggestTitle(
        withoutDocumentContent(first?.role === 'user' ? first.text : text),
      )
      if (title === null || (await handle.name()) !== null) return
      await handle.rename(title)
      record({ type: 'title', title })
    } finally {
      naming = false
    }
  }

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
      if (running && !bashOnly) return false
      /** @type {import('../public/conversation.js').WireEvent} */
      const userMessage =
        images !== undefined && images.length > 0
          ? { type: 'user_message', text, images }
          : { type: 'user_message', text }
      if (running) {
        bashOnly = false
        record(userMessage)
      } else {
        running = true
        base = snapshot
        events = [userMessage]
      }
      echoPending = true
      handle.prompt(text, images).catch((/** @type {unknown} */ error) => {
        record({ type: 'error', message: String(error) })
        record({ type: 'settled' })
      })
      nameIfUntitled(snapshot, text).catch(() => {})
      return true
    },

    /**
     * Run a command of yours without waiting for it, streaming
     * `bash_start`, its output and `bash_end`. On an idle session the
     * command is a run of its own that settles when its last command ends;
     * during a reply it joins that reply's run, which settles as usual. A
     * prompt sent while only commands run takes the run over.
     *
     * @param {string} command
     * @param {boolean} excluded kept from the model (`!!`)
     * @returns {Promise<void>} once the command has started
     */
    async bash(command, excluded) {
      if (!running) {
        const snapshot = await handle.transcript()
        if (!running) {
          running = true
          bashOnly = true
          base = snapshot
          events = []
        }
      }
      commandsRun += 1
      commandsRunning += 1
      const id = `bash-${commandsRun}`
      record({ type: 'bash_start', id, command, excluded })
      handle
        .bash(command, id, excluded)
        .catch((/** @type {unknown} */ error) => ({
          output: String(error),
          exitCode: null,
          cancelled: false,
        }))
        .then((result) => {
          commandsRunning -= 1
          record({ type: 'bash_end', id, ...result })
          if (bashOnly && commandsRunning === 0) record({ type: 'settled' })
        })
    },

    /**
     * Hand a prompt sent mid-run to the agent, which reads it at its next
     * step, or after its reply when no step is left. A run that settles
     * while the message is being queued would never read it, so a message
     * still waiting then starts a fresh run instead. An idle session just
     * starts the prompt.
     *
     * @param {string} text
     * @param {Array<{ data: string, mimeType: string }>} [images]
     * @returns {Promise<void>}
     */
    async queue(text, images) {
      if (!running) {
        await this.start(text, images)
        return
      }
      await handle.steer(text, images)
      if (running) return
      const waiting = await handle.clearQueue()
      if (waiting.length > 0) await this.start(waiting.join('\n\n'), images)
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
            title: await handle.name(),
            thinking: await handle.thinkingLevel(),
          }),
        )
        res.end(sseFrame('settled', {}))
        return
      }
      res.write(
        sseFrame('snapshot', {
          running: true,
          messages: base,
          model: await handle.model(),
          title: await handle.name(),
          thinking: await handle.thinkingLevel(),
        }),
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
