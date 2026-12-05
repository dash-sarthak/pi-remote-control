/**
 * The standard edit tool's pure engine: one text replacement, and pi's
 * display diff format (sign, padded line number, text; ` ...` marks
 * elided unchanged lines — the app parses this, see
 * public/conversation.js).
 *
 * Text is the anchor. oldText finds its place by exact text; when that
 * fails it retries loosely — what a formatter changes does not count:
 * spaces, indentation and line breaks (except one space between two
 * words), trailing commas before a closing bracket, and typographic
 * quotes and dashes against ASCII — so a format pass between the agent's
 * look at a file and its edit does not break the edit. The match must be
 * unique either way. A miss shows the current text nearest to oldText,
 * so the agent can retry without another read.
 *
 * @typedef {{ start: number, end: number }} Range
 * @typedef {{ content: string, notes: string[] }} ReplaceResult
 */

/**
 * Replace the one place oldText matches with newText.
 *
 * @param {string} content the file content
 * @param {string} oldText the text to replace; must match one place
 * @param {string} newText its replacement ('' deletes)
 * @returns {ReplaceResult} the new content, and notes the agent should
 *   see (loose match, already applied, no change)
 * @throws {Error} when oldText is empty, not found (with the nearest
 *   current text), or matches more than one place
 */
export const replaceText = (content, oldText, newText) => {
  if (oldText === '') {
    throw new Error(
      'edit: oldText is empty — give the exact text to replace, or content to write the whole file.',
    )
  }
  /** @type {string[]} */
  const notes = []
  const { ranges, loose } = locate(content, oldText)
  if (ranges.length === 0) {
    if (newText.trim() !== '' && count(content, newText) === 1) {
      notes.push('already applied — newText is in the file and oldText is not', 'no change')
      return { content, notes }
    }
    throw notFound(content, oldText, 'oldText not found')
  }
  if (ranges.length > 1) {
    throw new Error(
      `edit: oldText matches ${ranges.length} places (lines ${ranges.map((r) => lineOf(content, r.start)).join(', ')}) — add neighbouring lines to oldText so it matches one place.`,
    )
  }
  const range = /** @type {Range} */ (ranges[0])
  // A re-sent edit whose oldText still matches only inside the replacement
  // already present is the change applied again; refuse to double it.
  if (newText !== '' && content.includes(newText)) {
    const applied = locate(content, newText).ranges
    if (
      applied.length > 0 &&
      ranges.every((at) =>
        applied.some((inPlace) => at.start >= inPlace.start && at.end <= inPlace.end),
      )
    ) {
      notes.push(
        'already applied — oldText only matches inside the newText already in the file',
        'no change',
      )
      return { content, notes }
    }
  }
  if (loose) {
    notes.push(
      'oldText matched ignoring whitespace/quote differences (the file was likely reformatted)',
    )
  }
  const replacement = loose ? fitLoose(content, range, oldText, newText) : newText
  const out = content.slice(0, range.start) + replacement + content.slice(range.end)
  if (out === content) notes.push('no change')
  return { content: out, notes }
}

/** Typographic characters and their ASCII forms; every entry is one UTF-16 unit each side. */
const TYPOGRAPHIC = /** @type {Record<string, string>} */ ({
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u2032': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
  '\u2033': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
})

/** Characters whose neighbours need a space kept between them. */
const WORD = /[\p{L}\p{N}_$]/u

/**
 * The loose form of text, as a formatter would not change it: whitespace
 * survives only between two word characters (as one space), a comma
 * before a closing bracket is dropped, typographic characters become
 * ASCII. Returns, per loose character, its offset in the text.
 *
 * @param {string} text
 * @returns {{ text: string, at: number[] }}
 */
const looseForm = (text) => {
  let out = ''
  /** @type {number[]} */
  const at = []
  const isSpace = (/** @type {number} */ i) =>
    i < text.length && /\s/.test(/** @type {string} */ (text[i]))
  for (let i = 0; i < text.length; i++) {
    const ch = /** @type {string} */ (text[i])
    if (isSpace(i)) {
      let next = i
      while (isSpace(next)) next++
      const after = text[next]
      const prev = out.at(-1)
      if (prev !== undefined && after !== undefined && WORD.test(prev) && WORD.test(after)) {
        out += ' '
        at.push(i)
      }
      i = next - 1
      continue
    }
    if (ch === ',') {
      let next = i + 1
      while (isSpace(next)) next++
      const after = text[next]
      if (after !== undefined && ')]}'.includes(after)) continue
    }
    out += TYPOGRAPHIC[ch] ?? ch
    at.push(i)
  }
  return { text: out, at }
}

/**
 * @param {string} haystack
 * @param {string} needle non-empty
 * @returns {number[]} start offsets of non-overlapping occurrences
 */
const starts = (haystack, needle) => {
  /** @type {number[]} */
  const found = []
  for (
    let i = haystack.indexOf(needle);
    i !== -1;
    i = haystack.indexOf(needle, i + needle.length)
  ) {
    found.push(i)
  }
  return found
}

/**
 * @param {string} haystack
 * @param {string} needle
 */
const count = (haystack, needle) => (needle === '' ? 0 : starts(haystack, needle).length)

/**
 * Where needle sits in content: exact occurrences, else loose ones.
 *
 * @param {string} content
 * @param {string} needle
 * @returns {{ ranges: Range[], loose: boolean }}
 */
const locate = (content, needle) => {
  const exact = starts(content, needle)
  if (exact.length > 0) {
    return { ranges: exact.map((start) => ({ start, end: start + needle.length })), loose: false }
  }
  const wanted = looseForm(needle).text.trim()
  if (wanted === '') return { ranges: [], loose: true }
  const hay = looseForm(content)
  return {
    ranges: starts(hay.text, wanted).map((start) => ({
      start: /** @type {number} */ (hay.at[start]),
      end: /** @type {number} */ (hay.at[start + wanted.length - 1]) + 1,
    })),
    loose: true,
  }
}

/**
 * The replacement for a loose match: oldText's own leading and trailing
 * whitespace fell outside the matched range, so it is dropped from
 * newText too; and when the match has oldText's line structure but a
 * consistently deeper or shallower indentation, newText's lines after the
 * first are shifted by the same amount.
 *
 * @param {string} content
 * @param {Range} range
 * @param {string} oldText
 * @param {string} newText
 * @returns {string}
 */
const fitLoose = (content, range, oldText, newText) => {
  const lead = /** @type {string} */ (/^\s*/.exec(oldText)?.[0])
  const trail = /** @type {string} */ (/\s*$/.exec(oldText.slice(lead.length))?.[0])
  let text = newText
  if (lead !== '' && text.startsWith(lead)) text = text.slice(lead.length)
  if (trail !== '' && text.endsWith(trail)) text = text.slice(0, text.length - trail.length)
  const agentLines = oldText.slice(lead.length, oldText.length - trail.length).split('\n')
  const fileLines = content.slice(range.start, range.end).split('\n')
  if (agentLines.length !== fileLines.length || agentLines.length < 2) return text
  const lineStart = content.lastIndexOf('\n', range.start - 1) + 1
  const before = content.slice(lineStart, range.start)
  /** @type {[string, string][]} */
  const pairs = agentLines.map((line, i) => [
    i === 0 ? (lead.split('\n').at(-1) ?? '') : indentOf(line),
    i === 0 ? before : indentOf(/** @type {string} */ (fileLines[i])),
  ])
  if (/\S/.test(before)) pairs.shift()
  const shift = consistentShift(pairs.filter((_, i) => agentLines[i]?.trim() !== ''))
  if (shift === null) return text
  return text
    .split('\n')
    .map((line, i) => {
      if (i === 0 || line.trim() === '') return line
      if (shift.add !== '') return shift.add + line
      return line.startsWith(shift.remove) ? line.slice(shift.remove.length) : line
    })
    .join('\n')
}

/** @param {string} line */
const indentOf = (line) => /** @type {string} */ (/^[ \t]*/.exec(line)?.[0])

/**
 * The one prefix every file indent adds to (or removes from) the agent's.
 *
 * @param {[string, string][]} pairs agent indent, file indent
 * @returns {{ add: string, remove: string } | null} null when no pairs,
 *   no difference, or the differences disagree
 */
const consistentShift = (pairs) => {
  const first = pairs[0]
  if (first === undefined) return null
  const [agent, file] = first
  const shift =
    file.length >= agent.length && file.endsWith(agent)
      ? { add: file.slice(0, file.length - agent.length), remove: '' }
      : agent.endsWith(file)
        ? { add: '', remove: agent.slice(0, agent.length - file.length) }
        : null
  if (shift === null || (shift.add === '' && shift.remove === '')) return null
  const holds = pairs.every(([a, f]) =>
    shift.add !== '' ? f === shift.add + a : a === shift.remove + f,
  )
  return holds ? shift : null
}

/**
 * @param {string} content
 * @param {number} offset
 * @returns {number} the 1-based line holding offset
 */
const lineOf = (content, offset) => content.slice(0, offset).split('\n').length

/** @param {string} line @returns {Set<string>} */
const wordsOf = (line) =>
  new Set(
    line
      .replace(/./g, (ch) => TYPOGRAPHIC[ch] ?? ch)
      .toLowerCase()
      .match(/\w+/g) ?? [],
  )

/**
 * @param {Set<string>} a
 * @param {Set<string>} b
 */
const similarity = (a, b) => {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const word of a) if (b.has(word)) shared++
  return shared / (a.size + b.size - shared)
}

/**
 * The not-found error: names what failed and shows the current lines most
 * like the needle, numbered, so the agent can copy them into a retry.
 *
 * @param {string} content
 * @param {string} needle
 * @param {string} what e.g. `op 2 not found`
 * @returns {Error}
 */
const notFound = (content, needle, what) => {
  const head = `edit: ${what} — the text must match the file's current content (whitespace and line breaks may differ, nothing else).`
  const fileLines = content.split('\n')
  const wanted = needle
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(0, 40)
    .map(wordsOf)
  const fileWords = fileLines.map(wordsOf)
  let best = { score: 0, at: 0 }
  for (let s = 0; s < fileLines.length; s++) {
    let score = 0
    for (const [j, words] of wanted.entries()) {
      let top = 0
      for (let d = -2; d <= 2; d++) {
        const candidate = fileWords[s + j + d]
        if (candidate !== undefined) top = Math.max(top, similarity(words, candidate))
      }
      score += top
    }
    if (score > best.score) best = { score, at: s }
  }
  if (wanted.length === 0 || best.score / wanted.length < 0.2) {
    return new Error(
      `${head}\nThere is nothing similar to it in the file — read the file, then retry.`,
    )
  }
  const from = Math.max(0, best.at - 2)
  const to = Math.min(fileLines.length, best.at + wanted.length + 2, from + 40)
  const width = String(to).length
  const shown = fileLines
    .slice(from, to)
    .map((line, i) => `${String(from + i + 1).padStart(width, ' ')}| ${line}`)
    .join('\n')
  return new Error(
    `${head}\nThe closest current text (lines ${from + 1}–${to}, numbers are not part of the file):\n${shown}\nCopy the text from these lines and retry.`,
  )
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
