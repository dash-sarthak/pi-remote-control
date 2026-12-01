import { stat } from 'node:fs/promises'

/**
 * File-state guard: agents must anchor edits on a file's current state,
 * not on memory. Successful reads/writes/edits record the file's mtime as
 * known-good; an edit is blocked unless the mtime still matches. Anything
 * that rewrites the file outside the agent's own successful calls (a
 * format pass, a git checkout) changes the signature and the next edit
 * is sent back to re-read. One stat() per call — nothing else.
 * Known limit: a same-byte-length rewrite within the filesystem's
 * timestamp granularity (~1 ms on this kernel) is not detected; across
 * tool-call boundaries this cannot happen in practice.
 *
 * @typedef {{ toolName: string, toolCallId: string, input?: { path?: unknown } }} ToolCallEvent
 * @typedef {{ toolCallId: string, toolName?: string, isError?: boolean }} ToolEndEvent
 */

const TRACKED_TOOLS = new Set(['read', 'write', 'edit'])

/**
 * @param {ToolCallEvent} event
 * @returns {string | null}
 */
const pathOf = (event) => {
  const path = event.input?.path
  return typeof path === 'string' && path !== '' ? path : null
}

/**
 * @param {string} path
 * @returns {Promise<string>} mtime + size signature of the file
 */
const signatureOf = async (path) => {
  const s = await stat(path, { bigint: true })
  return `${s.mtimeNs}:${s.size}`
}

/**
 * @param {{ on(name: string, handler: (event: any) => Promise<unknown>): () => void }} pi
 */
export default function (pi) {
  /** @type {Map<string, string>} */
  const tracked = new Map()
  /** @type {Map<string, string>} */
  const fresh = new Map()

  pi.on('tool_call', async (/** @type {ToolCallEvent} */ event) => {
    if (!TRACKED_TOOLS.has(event.toolName)) return undefined
    const path = pathOf(event)
    if (path === null) return undefined
    tracked.set(event.toolCallId, path)
    if (event.toolName !== 'edit') return undefined
    let signature
    try {
      signature = await signatureOf(path)
    } catch {
      return {
        block: true,
        reason: `read-guard: edit blocked — ${path} does not exist. Read what is there or create the file, then edit.`,
      }
    }
    const known = fresh.get(path)
    if (known === undefined) {
      return {
        block: true,
        reason: `read-guard: edit blocked — ${path} has not been read in this session. Read it first, then edit.`,
      }
    }
    if (signature !== known) {
      return {
        block: true,
        reason: `read-guard: edit blocked — ${path} changed since you last read it (a format or tool pass rewrote it). Re-read it, then edit.`,
      }
    }
    return undefined
  })

  pi.on('tool_execution_end', async (/** @type {ToolEndEvent} */ event) => {
    const path = tracked.get(event.toolCallId)
    tracked.delete(event.toolCallId)
    if (path === undefined || event.isError === true) return
    try {
      fresh.set(path, await signatureOf(path))
    } catch {
      fresh.delete(path)
    }
  })
}
