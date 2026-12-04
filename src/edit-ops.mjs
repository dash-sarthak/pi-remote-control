/**
 * The standard edit tool's pure engine: op application and pi's display
 * diff format (sign, padded line number, text; ` ...` marks elided
 * unchanged lines — the app parses this, see public/conversation.js).
 *
 * @typedef {(
 *   | { kind: 'replace', oldText: string, newText?: string, all?: boolean }
 *   | { kind: 'insert', text: string, line?: number }
 * )} EditOp
 */

/**
 * Apply ops in order, each against the state the previous op left.
 *
 * @param {string} content the file content the ops apply to
 * @param {EditOp[]} ops
 * @returns {string} the new content
 * @throws {Error} naming the 1-based op when an op is malformed, its
 *   oldText is not found or is ambiguous, or the ops change nothing
 */
export const applyOps = (content, ops) => {
  let current = content
  for (const [index, op] of ops.entries()) {
    current = applyOp(current, op, index + 1)
  }
  if (current === content) {
    throw new Error('edit: no changes — the ops produced identical content.')
  }
  return current
}

/**
 * Turn a model-facing op into an engine op: `{ oldText, newText?, all? }`
 * replaces (newText omitted = delete), `{ text, line? }` inserts.
 *
 * @param {unknown} entry
 * @param {number} n the op's 1-based position, for error messages
 * @returns {EditOp}
 */
export const toOp = (entry, n) => {
  if (entry === null || typeof entry !== 'object') {
    throw new Error(`edit: op ${n} is not an object.`)
  }
  const op =
    /** @type {{ oldText?: unknown, newText?: unknown, all?: unknown, text?: unknown, line?: unknown }} */ (
      entry
    )
  if (op.oldText !== undefined) {
    if (op.text !== undefined || op.line !== undefined) {
      throw new Error(`edit: op ${n} mixes oldText with text/line — one kind per op.`)
    }
    if (typeof op.oldText !== 'string' || op.oldText === '') {
      throw new Error(`edit: op ${n} has an empty oldText.`)
    }
    if (op.newText !== undefined && typeof op.newText !== 'string') {
      throw new Error(`edit: op ${n} has a non-string newText.`)
    }
    if (op.all !== undefined && typeof op.all !== 'boolean') {
      throw new Error(`edit: op ${n} has a non-boolean all.`)
    }
    return {
      kind: 'replace',
      oldText: op.oldText,
      ...(op.newText !== undefined ? { newText: op.newText } : {}),
      ...(op.all !== undefined ? { all: op.all } : {}),
    }
  }
  if (op.newText !== undefined || op.all !== undefined) {
    throw new Error(`edit: op ${n} has newText/all without oldText — give text to insert.`)
  }
  if (typeof op.text !== 'string' || op.text === '') {
    throw new Error(`edit: op ${n} needs oldText (to replace) or text (to insert).`)
  }
  if (
    op.line !== undefined &&
    (!Number.isInteger(op.line) || /** @type {number} */ (op.line) < 1)
  ) {
    throw new Error(`edit: op ${n} has a line that is not an integer ≥ 1.`)
  }
  return {
    kind: 'insert',
    text: op.text,
    ...(op.line !== undefined ? { line: /** @type {number} */ (op.line) } : {}),
  }
}

/**
 * @param {string} content
 * @param {EditOp} op
 * @param {number} n the op's 1-based position, for error messages
 * @returns {string}
 */
const applyOp = (content, op, n) => {
  if (op.kind === 'replace') {
    const extra = /** @type {{ text?: unknown, line?: unknown }} */ (op)
    if (extra.text !== undefined || extra.line !== undefined) {
      throw new Error(`edit: op ${n} mixes oldText/newText with text/line — one kind per op.`)
    }
    if (typeof op.oldText !== 'string' || op.oldText === '') {
      throw new Error(`edit: op ${n} has an empty oldText.`)
    }
    if (op.newText !== undefined && typeof op.newText !== 'string') {
      throw new Error(`edit: op ${n} has a non-string newText.`)
    }
    const occurrences = content.split(op.oldText).length - 1
    if (occurrences === 0) {
      throw new Error(
        `edit: op ${n} not found — oldText must match the file exactly, including whitespace and newlines.`,
      )
    }
    if (occurrences > 1 && op.all !== true) {
      throw new Error(
        `edit: op ${n} has ${occurrences} occurrences — oldText must be unique (add context, or set all: true).`,
      )
    }
    return op.all === true
      ? content.split(op.oldText).join(op.newText ?? '')
      : content.replace(op.oldText, () => op.newText ?? '')
  }
  if (op.kind === 'insert') {
    const extra = /** @type {{ oldText?: unknown, newText?: unknown, all?: unknown }} */ (op)
    if (extra.oldText !== undefined || extra.newText !== undefined || extra.all !== undefined) {
      throw new Error(`edit: op ${n} mixes oldText/newText with text/line — one kind per op.`)
    }
    if (typeof op.text !== 'string' || op.text === '') {
      throw new Error(`edit: op ${n} has an empty text.`)
    }
    if (op.line !== undefined && (!Number.isInteger(op.line) || op.line < 1)) {
      throw new Error(`edit: op ${n} has a line that is not an integer ≥ 1.`)
    }
    if (op.line === undefined) {
      if (content === '') return op.text
      const text = op.text.replace(/\n$/, '')
      return content.endsWith('\n') ? `${content}${text}\n` : `${content}\n${text}`
    }
    const lines = content.split('\n')
    // A trailing newline is not a line; a line number past the last real
    // line appends, like an insert without a line.
    const realLines =
      content === '' || content.endsWith('\n')
        ? lines.length - (content === '' ? 0 : 1)
        : lines.length
    if (op.line - 1 >= realLines) {
      return applyOp(content, { kind: 'insert', text: op.text }, n)
    }
    lines.splice(op.line - 1, 0, op.text)
    return lines.join('\n')
  }
  throw new Error(`edit: op ${n} must be a replace or insert.`)
}

/**
 * The file's lines, with a trailing newline's empty last element dropped.
 *
 * @param {string} text
 * @returns {string[]}
 */
const linesOf = (text) => {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** @typedef {{ kind: 'context' | 'remove' | 'add', old: number, new: number, text: string }} DiffOp */

/**
 * Line diff of the middle part after common ends are trimmed. Falls back
 * to remove-all/add-all when the middle is too large for the O(n·m) table.
 *
 * @param {string[]} a the old middle lines
 * @param {string[]} b the new middle lines
 * @param {number} oldBase 1-based old line number where the middle starts
 * @param {number} newBase 1-based new line number where the middle starts
 * @returns {DiffOp[]}
 */
const middleDiff = (a, b, oldBase, newBase) => {
  /** @type {DiffOp[]} */
  const ops = []
  if (a.length * b.length > 4_000_000) {
    a.forEach((text, i) => ops.push({ kind: 'remove', old: oldBase + i, new: 0, text }))
    b.forEach((text, i) => ops.push({ kind: 'add', old: 0, new: newBase + i, text }))
    return ops
  }
  // lcs[i][j] = length of the longest common subsequence of a[i..], b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    const row = /** @type {Uint32Array} */ (lcs[i])
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] =
        a[i] === b[j]
          ? (lcs[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(lcs[i + 1]?.[j] ?? 0, row[j + 1] ?? 0)
    }
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({
        kind: 'context',
        old: oldBase + i,
        new: newBase + j,
        text: /** @type {string} */ (a[i]),
      })
      i++
      j++
    } else if (i >= a.length) {
      ops.push({ kind: 'add', old: 0, new: newBase + j, text: /** @type {string} */ (b[j]) })
      j++
    } else if (j >= b.length || (lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0)) {
      ops.push({ kind: 'remove', old: oldBase + i, new: 0, text: /** @type {string} */ (a[i]) })
      i++
    } else {
      ops.push({ kind: 'add', old: 0, new: newBase + j, text: /** @type {string} */ (b[j]) })
      j++
    }
  }
  return ops
}

/**
 * pi's display diff of two contents: runs of context lines only where
 * they touch a change (up to `context` each side), a single ` ...` marker
 * for each elided run, numbers padded to the wider line count. Context
 * and removals carry the old line number, additions the new one.
 *
 * @param {string} before
 * @param {string} after
 * @param {number} context
 * @returns {string}
 */
export const displayDiff = (before, after, context = 4) => {
  const oldLines = linesOf(before)
  const newLines = linesOf(after)
  let prefix = 0
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }
  const ops = [
    ...oldLines
      .slice(0, prefix)
      .map((text, i) => ({ kind: /** @type {const} */ ('context'), old: i + 1, new: i + 1, text })),
    ...middleDiff(
      oldLines.slice(prefix, oldLines.length - suffix),
      newLines.slice(prefix, newLines.length - suffix),
      prefix + 1,
      prefix + 1,
    ),
    ...oldLines.slice(oldLines.length - suffix).map((text, i) => ({
      kind: /** @type {const} */ ('context'),
      old: oldLines.length - suffix + i + 1,
      new: newLines.length - suffix + i + 1,
      text,
    })),
  ]
  const width = String(Math.max(oldLines.length, newLines.length, 1)).length
  const skip = ` ${' '.repeat(width)} ...`
  /** @type {string[]} */
  const out = []
  let start = 0
  while (start < ops.length) {
    const kind = /** @type {DiffOp} */ (ops[start]).kind
    let end = start
    while (end < ops.length && /** @type {DiffOp} */ (ops[end]).kind === kind) end++
    const run = /** @type {DiffOp[]} */ (ops.slice(start, end))
    const prevLeads = start > 0 && /** @type {DiffOp} */ (ops[start - 1]).kind !== 'context'
    const nextLeads = end < ops.length && /** @type {DiffOp} */ (ops[end]).kind !== 'context'
    if (kind === 'context') {
      if (prevLeads && nextLeads) {
        if (run.length <= context * 2) {
          pushRun(out, run, width)
        } else {
          pushRun(out, run.slice(0, context), width)
          out.push(skip)
          pushRun(out, run.slice(run.length - context), width)
        }
      } else if (prevLeads) {
        pushRun(out, run.slice(0, context), width)
        if (run.length > context) out.push(skip)
      } else if (nextLeads) {
        if (run.length > context) out.push(skip)
        pushRun(out, run.slice(run.length - context), width)
      }
    } else {
      pushRun(out, run, width)
    }
    start = end
  }
  return out.join('\n')
}

/**
 * @param {string[]} out
 * @param {DiffOp[]} run
 * @param {number} width
 */
const pushRun = (out, run, width) => {
  for (const op of run) {
    const sign = op.kind === 'add' ? '+' : op.kind === 'remove' ? '-' : ' '
    const number = String(op.kind === 'add' ? op.new : op.old).padStart(width, ' ')
    out.push(`${sign}${number} ${op.text}`)
  }
}
