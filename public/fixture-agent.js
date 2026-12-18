/**
 * The test runner's hands inside a sealed fixture page. pi-serve serves
 * fixtures with an opaque origin (FIXTURE_CSP in src/server.mjs), so the
 * app hosting the frame cannot reach into it; it posts calls instead, and
 * this answers them: wait for the page to settle, take the shell's insets,
 * locate a gesture's target, run a test script. Scripts run here, where
 * there is no app state, no storage and no network to reach.
 *
 * @typedef {{ id: number, op: 'ready' }
 *   | { id: number, op: 'insets', top: string, bottom: string }
 *   | { id: number, op: 'locate', target: import('./bench.js').BenchTarget }
 *   | { id: number, op: 'evaluate', source: string }} FixtureCall
 * @typedef {{ pichatFixtureReply: number, value?: unknown, error?: string }} FixtureReply
 */

/** The longest test script the runner sends; matches bench.js's limit. */
const MAX_SOURCE = 4000

/**
 * A call from the host, or null when the message is anything else.
 *
 * @param {unknown} data
 * @returns {FixtureCall | null}
 */
export const fixtureCallOf = (data) => {
  if (data === null || typeof data !== 'object') return null
  const fields = /** @type {Record<string, unknown>} */ (data)
  const id = fields.pichatFixture
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) return null
  if (fields.op === 'ready') return { id, op: 'ready' }
  if (fields.op === 'insets') {
    const { top, bottom } = fields
    return typeof top === 'string' && typeof bottom === 'string'
      ? { id, op: 'insets', top, bottom }
      : null
  }
  if (fields.op === 'locate') {
    const target = /** @type {import('./bench.js').BenchTarget} */ (fields.target)
    return typeof target === 'string' || (target !== null && typeof target === 'object')
      ? { id, op: 'locate', target }
      : null
  }
  if (fields.op === 'evaluate') {
    const { source } = fields
    return typeof source === 'string' && source.length <= MAX_SOURCE
      ? { id, op: 'evaluate', source }
      : null
  }
  return null
}

/**
 * @param {unknown} value
 * @returns {unknown} the value as JSON carries it, or a description when it cannot
 */
const jsonSafe = (value) => {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? undefined : JSON.parse(text)
  } catch {
    return String(value)
  }
}

/**
 * Where a gesture's target sits in the page: a named surface, a labelled
 * control inside one, or a transcript row. Null when it is not on screen
 * (absent, or hidden at zero size).
 *
 * @param {Document} doc
 * @param {import('./bench.js').BenchTarget} target
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
export const locateIn = (doc, target) => {
  /** @type {Element | null} */
  let node = null
  if (typeof target === 'string') {
    node = doc.querySelector(`[data-component="${target}"]`)
  } else if ('segment' in target) {
    node = doc.querySelector(`.transcript [data-segment="${target.segment}"]`)
  } else {
    const surface = doc.querySelector(`[data-component="${target.surface}"]`)
    node =
      target.label !== undefined && surface !== null
        ? surface.querySelector(`[aria-label="${CSS.escape(target.label)}"]`)
        : surface
  }
  if (node === null) return null
  const rect = node.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
}

/**
 * Answer one call in this page.
 *
 * @param {Window} page
 * @param {FixtureCall} call
 * @returns {Promise<unknown>}
 */
const perform = async (page, call) => {
  const doc = page.document
  switch (call.op) {
    case 'ready':
      await doc.fonts.ready
      return true
    case 'insets':
      doc.documentElement.style.setProperty('--shell-inset-top', call.top)
      doc.documentElement.style.setProperty('--shell-inset-bottom', call.bottom)
      return true
    case 'locate':
      return locateIn(doc, call.target)
    case 'evaluate':
      return new Function(`return (async () => {\n${call.source}\n})()`)()
  }
}

/**
 * Answer the hosting frame's calls, and only its.
 *
 * @param {Window} page this fixture's window
 */
export const startFixtureAgent = (page) => {
  page.addEventListener('message', async (event) => {
    if (event.source !== page.parent) return
    const call = fixtureCallOf(event.data)
    if (call === null) return
    /** @type {FixtureReply} */
    let reply
    try {
      reply = { pichatFixtureReply: call.id, value: jsonSafe(await perform(page, call)) }
    } catch (error) {
      reply = { pichatFixtureReply: call.id, error: String(error) }
    }
    page.parent.postMessage(reply, '*')
  })
}

if (typeof window !== 'undefined' && window.parent !== window) startFixtureAgent(window)
