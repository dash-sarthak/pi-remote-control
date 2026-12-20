import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  activityChanges,
  activityLabel,
  applyEvent,
  artifactOf,
  editDiff,
  fromWire,
  liveLabel,
  parseShell,
  replyCopies,
  reusedRows,
  segments,
  commandCopy,
  shellOutcome,
  showsThinking,
  toolSummary,
  transcriptPrint,
} from '../assets/conversation.js'

/** @typedef {import('../assets/conversation.js').Turn} Turn */

/**
 * Fold a sequence of wire events onto an initial conversation.
 * @param {Turn[]} turns
 * @param {Array<{ type: string } & Record<string, unknown>>} events
 * @returns {Turn[]}
 */
const play = (turns, events) => events.reduce((acc, event) => applyEvent(acc, event), turns)

describe('the conversation model', () => {
  it('keeps assistant messages that hold only thinking and tool calls', () => {
    const turns = fromWire([
      { role: 'user', text: 'look around' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', text: 'start with ls' },
          { type: 'toolCall', id: 't1', name: 'bash', args: { command: 'ls' } },
        ],
      },
    ])
    assert.deepEqual(turns, [
      { role: 'user', text: 'look around' },
      {
        role: 'assistant',
        error: null,
        blocks: [
          { type: 'thinking', text: 'start with ls' },
          {
            type: 'tool',
            id: 't1',
            name: 'bash',
            args: { command: 'ls' },
            status: 'pending',
            output: '',
            durationMs: null,
          },
        ],
      },
    ])
  })

  it('folds tool results into the tool call they answer', () => {
    const turns = fromWire([
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 't1', name: 'bash', args: { command: 'ls' } }],
      },
      { role: 'toolResult', toolCallId: 't1', text: 'a.txt', isError: false, durationMs: 70 },
      { role: 'assistant', content: [{ type: 'text', text: 'one file' }] },
    ])
    assert.equal(turns.length, 2)
    assert.deepEqual(/** @type {any} */ (turns[0]).blocks[0], {
      type: 'tool',
      id: 't1',
      name: 'bash',
      args: { command: 'ls' },
      status: 'done',
      output: 'a.txt',
      durationMs: 70,
    })
  })

  it('marks failed tool results as errors', () => {
    const turns = fromWire([
      { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'read', args: {} }] },
      { role: 'toolResult', toolCallId: 't1', text: 'ENOENT', isError: true },
    ])
    assert.equal(/** @type {any} */ (turns[0]).blocks[0].status, 'error')
  })

  it('surfaces aborted replies the way pi does', () => {
    const turns = fromWire([{ role: 'assistant', content: [], stopReason: 'aborted' }])
    assert.deepEqual(turns, [{ role: 'assistant', blocks: [], error: 'Operation aborted' }])
  })

  it('surfaces provider errors with their message', () => {
    const turns = fromWire([
      { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'rate limited' },
    ])
    assert.equal(/** @type {any} */ (turns[0]).error, 'rate limited')
  })

  it('streams thinking and text into blocks by content index', () => {
    const turns = play(
      [{ role: 'user', text: 'hi' }],
      [
        { type: 'message_start' },
        { type: 'block_start', index: 0, kind: 'thinking' },
        { type: 'block_delta', index: 0, delta: 'hm' },
        { type: 'block_delta', index: 0, delta: 'm' },
        { type: 'block_start', index: 1, kind: 'text' },
        { type: 'block_delta', index: 1, delta: 'Hello' },
      ],
    )
    assert.deepEqual(turns.at(-1), {
      role: 'assistant',
      error: null,
      blocks: [
        { type: 'thinking', text: 'hmm' },
        { type: 'text', text: 'Hello' },
      ],
    })
  })

  it('keeps thinking after the message ends', () => {
    const turns = play(
      [],
      [
        { type: 'message_start' },
        { type: 'block_start', index: 0, kind: 'thinking' },
        { type: 'block_delta', index: 0, delta: 'plan' },
        {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', text: 'plan' },
              { type: 'text', text: 'done' },
            ],
          },
        },
        { type: 'settled' },
      ],
    )
    assert.deepEqual(/** @type {any} */ (turns[0]).blocks, [
      { type: 'thinking', text: 'plan' },
      { type: 'text', text: 'done' },
    ])
  })

  it('runs a tool call through pending, running and done with its output', () => {
    const started = play(
      [],
      [
        { type: 'message_start' },
        { type: 'block_start', index: 0, kind: 'toolCall' },
        {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 't1', name: 'bash', args: { command: 'ls' } }],
          },
        },
        { type: 'tool_start', id: 't1', name: 'bash', args: { command: 'ls' } },
        { type: 'tool_update', id: 't1', output: 'a' },
      ],
    )
    assert.equal(/** @type {any} */ (started[0]).blocks[0].status, 'running')
    assert.equal(/** @type {any} */ (started[0]).blocks[0].output, 'a')
    const ended = applyEvent(started, {
      type: 'tool_end',
      id: 't1',
      output: 'a\nb',
      isError: false,
      durationMs: 100,
    })
    assert.deepEqual(/** @type {any} */ (ended[0]).blocks[0], {
      type: 'tool',
      id: 't1',
      name: 'bash',
      args: { command: 'ls' },
      status: 'done',
      output: 'a\nb',
      durationMs: 100,
    })
  })

  it('opens a new assistant turn per streamed message', () => {
    const turns = play(
      [],
      [
        { type: 'message_start' },
        { type: 'message_end', message: { role: 'assistant', content: [] } },
        { type: 'message_start' },
      ],
    )
    assert.equal(turns.length, 2)
  })

  it('ignores block events with no open assistant turn', () => {
    const turns = applyEvent([{ role: 'user', text: 'x' }], {
      type: 'block_delta',
      index: 0,
      delta: 'y',
    })
    assert.deepEqual(turns, [{ role: 'user', text: 'x' }])
  })
})

describe('tool call summaries', () => {
  it('shows bash calls as a shell command', () => {
    assert.equal(toolSummary('bash', { command: 'ls -la' }), '$ ls -la')
  })

  it('shows web searches as a quoted query', () => {
    assert.equal(
      toolSummary('web_search', { query: 'rust lifetimes' }),
      'web_search "rust lifetimes"',
    )
  })

  it('shows installs with the packages asked for', () => {
    assert.equal(
      toolSummary('install', { packages: 'poppler', reason: 'to read your PDF' }),
      'install poppler',
    )
  })

  it('shows a watched video by its link, without the language or range asked for', () => {
    assert.equal(
      toolSummary('watch_video', {
        url: 'https://youtu.be/M7lc1UVf-VE',
        lang: 'en',
        range: '0:00-20:00',
      }),
      'watch_video https://youtu.be/M7lc1UVf-VE',
    )
  })

  it('shows a youtube search by its query', () => {
    assert.equal(
      toolSummary('youtube_search', { query: 'neural networks' }),
      'youtube_search "neural networks"',
    )
  })

  it('shows file tools with their path', () => {
    assert.equal(toolSummary('read', { path: '~/a.txt' }), 'read ~/a.txt')
    assert.equal(toolSummary('edit', { path: 'src/x.mjs', edits: [] }), 'edit src/x.mjs')
  })

  it('falls back to the tool name with compact arguments', () => {
    assert.equal(toolSummary('grep', { pattern: 'foo' }), 'grep {"pattern":"foo"}')
    assert.equal(toolSummary('noop', {}), 'noop')
  })
})

/**
 * @param {string} name
 * @param {'pending' | 'running' | 'done' | 'error'} status
 * @returns {import('../assets/conversation.js').ToolBlock}
 */
const tool = (name, status = 'done') => ({
  type: 'tool',
  id: name,
  name,
  args: {},
  status,
  output: '',
  durationMs: null,
})

describe('what a transcript visibly shows', () => {
  /** @type {(key: string) => boolean} */
  const closed = () => false
  /**
   * @param {...string} keys disclosures whose content is on screen
   * @returns {(key: string) => boolean}
   */
  const open =
    (...keys) =>
    (key) =>
      keys.includes(key)

  it('does not change while thinking streams into a closed activity row', () => {
    const before = transcriptPrint(
      segments([
        { role: 'user', text: 'go' },
        { role: 'assistant', error: null, blocks: [{ type: 'thinking', text: 'hm' }] },
      ]),
      closed,
    )
    const after = transcriptPrint(
      segments([
        { role: 'user', text: 'go' },
        {
          role: 'assistant',
          error: null,
          blocks: [{ type: 'thinking', text: 'hm, much longer now' }],
        },
      ]),
      closed,
    )
    assert.deepEqual(after, before)
  })

  it('does not change while tool output streams into a closed activity row', () => {
    const before = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [tool('bash', 'running')] }]),
      closed,
    )
    const after = transcriptPrint(
      segments([
        {
          role: 'assistant',
          error: null,
          blocks: [{ ...tool('bash', 'running'), output: 'pages of output' }],
        },
      ]),
      closed,
    )
    assert.deepEqual(after, before)
  })

  it('changes when a visible thought gains its elapsed time', () => {
    const thought = (/** @type {number | undefined} */ durationMs) =>
      segments([
        {
          role: 'assistant',
          error: null,
          blocks: [
            { type: 'thinking', text: 'hm', ...(durationMs === undefined ? {} : { durationMs }) },
          ],
        },
      ])
    assert.notDeepEqual(
      transcriptPrint(thought(undefined), open('a0')),
      transcriptPrint(thought(2100), open('a0')),
    )
  })

  it('does not change when a thought inside a busy row gains its time', () => {
    const busy = (/** @type {number | undefined} */ durationMs) =>
      segments([
        {
          role: 'assistant',
          error: null,
          blocks: [
            { type: 'thinking', text: 'hm', ...(durationMs === undefined ? {} : { durationMs }) },
            tool('bash'),
          ],
        },
      ])
    assert.deepEqual(
      transcriptPrint(busy(2100), open('a0')),
      transcriptPrint(busy(undefined), open('a0')),
    )
  })

  it('changes when a step joins the activity or a tool fails', () => {
    const before = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [tool('bash')] }]),
      closed,
    )
    const joined = transcriptPrint(
      segments([
        {
          role: 'assistant',
          error: null,
          blocks: [tool('bash'), { type: 'thinking', text: 'x' }],
        },
      ]),
      closed,
    )
    const failed = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [tool('bash', 'error')] }]),
      closed,
    )
    assert.notDeepEqual(joined, before)
    assert.notDeepEqual(failed, before)
  })

  it('changes as reply text streams, and when a user message arrives', () => {
    const before = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [{ type: 'text', text: 'hel' }] }]),
      closed,
    )
    const grown = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [{ type: 'text', text: 'hello' }] }]),
      closed,
    )
    const user = transcriptPrint(segments([{ role: 'user', text: 'hi' }]), closed)
    assert.notDeepEqual(grown, before)
    assert.notDeepEqual(user, before)
  })

  it('shows an open row’s steps, and an open thought’s text', () => {
    const laid = segments([
      {
        role: 'assistant',
        error: null,
        blocks: [{ type: 'thinking', text: 'hm' }, tool('bash', 'running')],
      },
    ])
    const shut = transcriptPrint(laid, closed)
    const rowOpen = transcriptPrint(laid, open('a0'))
    const thoughtOpen = transcriptPrint(laid, open('a0', 'a0:0'))
    assert.notDeepEqual(rowOpen, shut)
    assert.notDeepEqual(thoughtOpen, rowOpen)
    const thoughtGrown = transcriptPrint(
      segments([
        {
          role: 'assistant',
          error: null,
          blocks: [{ type: 'thinking', text: 'hm, more' }, tool('bash', 'running')],
        },
      ]),
      open('a0', 'a0:0'),
    )
    assert.notDeepEqual(thoughtGrown, thoughtOpen)
  })

  it('shows an install card’s progress even while the row is closed', () => {
    const install = { ...tool('install', 'running'), output: 'poppler' }
    const before = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [install] }]),
      closed,
    )
    const done = transcriptPrint(
      segments([{ role: 'assistant', error: null, blocks: [{ ...install, status: 'done' }] }]),
      closed,
    )
    assert.notDeepEqual(done, before)
  })
})

describe('which rows a rebuild keeps', () => {
  /** @param {string[]} print */
  const build = (print) => ({ sessionId: 's1', status: /** @type {const} */ ('streaming'), print })

  it('keeps a row whose print is unchanged', () => {
    const kept = reusedRows(build(['a', 'b', 'c']), build(['a', 'b, longer', 'c']))
    assert.deepEqual(kept, [true, false, true])
  })

  it('keeps nothing from another session', () => {
    const before = { ...build(['a']), sessionId: 's0' }
    assert.deepEqual(reusedRows(before, build(['a'])), [false])
  })

  it('keeps nothing when the streaming status changed, even with equal prints', () => {
    const before = { ...build(['a']), status: /** @type {const} */ ('idle') }
    assert.deepEqual(reusedRows(before, build(['a'])), [false])
  })

  it('keeps nothing before the first build', () => {
    assert.deepEqual(reusedRows(null, build(['a', 'b'])), [false, false])
  })

  it('handles rows arriving and leaving', () => {
    const before = build(['a', 'b', 'c'])
    assert.deepEqual(reusedRows(before, build(['a', 'b'])), [true, true])
    assert.deepEqual(reusedRows(before, build(['a', 'b', 'c', 'd'])), [true, true, true, false])
  })

  it('rebuilds a row that shifted, since keeping is by position', () => {
    const before = build(['a', 'b'])
    assert.deepEqual(reusedRows(before, build(['x', 'a', 'b'])), [false, false, false])
  })

  it('rebuilds the live activity row when answer text starts streaming after it', () => {
    const activity = {
      kind: /** @type {const} */ ('activity'),
      steps: [{ type: /** @type {const} */ ('thinking'), text: 'hmm' }],
    }
    /** A streaming build whose last row is the live one. */
    const streaming = (/** @type {import('../assets/conversation.js').Segment[]} */ laid) => ({
      sessionId: 's1',
      status: /** @type {const} */ ('streaming'),
      print: transcriptPrint(laid, () => false, undefined, laid.length - 1),
    })
    const before = streaming([activity])
    const after = streaming([activity, { kind: 'text', text: 'Hi' }])
    assert.deepEqual(reusedRows(before, after), [false, false])
  })
})

describe('the live activity label', () => {
  it('says Thinking while the model thinks, and before anything has streamed', () => {
    assert.equal(liveLabel([]), 'Thinking…')
    assert.equal(liveLabel([{ type: 'thinking', text: 'hm' }]), 'Thinking…')
  })

  it('says Thinking while the model is still writing a tool call', () => {
    assert.equal(liveLabel([tool('bash', 'pending')]), 'Thinking…')
  })

  it('says Thinking in the halt after a command finished, while the model moves next', () => {
    assert.equal(liveLabel([tool('bash', 'done')]), 'Thinking…')
    assert.equal(liveLabel([tool('bash', 'error')]), 'Thinking…')
  })

  it('says what kind of work is running, never the command itself', () => {
    assert.equal(liveLabel([tool('bash', 'running')]), 'Running a command…')
    assert.equal(liveLabel([tool('read', 'running')]), 'Reading a file…')
    assert.equal(liveLabel([tool('edit', 'running')]), 'Editing a file…')
    assert.equal(liveLabel([tool('write', 'running')]), 'Editing a file…')
    assert.equal(liveLabel([tool('web_search', 'running')]), 'Running a command…')
    assert.equal(liveLabel([tool('watch_video', 'running')]), 'Watching a video…')
    assert.equal(liveLabel([tool('video_frame', 'running')]), 'Looking closely at the video…')
    assert.equal(liveLabel([tool('youtube_search', 'running')]), 'Searching YouTube…')
  })
})

describe('elapsed thinking time', () => {
  it('lands on the thinking block that ended', () => {
    const turns = play(
      [],
      [
        { type: 'message_start' },
        { type: 'block_start', index: 0, kind: 'thinking' },
        { type: 'block_delta', index: 0, delta: 'plan' },
        { type: 'thinking_end', index: 0, durationMs: 2100 },
      ],
    )
    assert.deepEqual(/** @type {any} */ (turns[0]).blocks, [
      { type: 'thinking', text: 'plan', durationMs: 2100 },
    ])
  })

  it('survives the final assistant message replacing the streamed blocks', () => {
    const turns = play(
      [],
      [
        { type: 'message_start' },
        { type: 'block_start', index: 0, kind: 'thinking' },
        { type: 'block_delta', index: 0, delta: 'plan' },
        { type: 'thinking_end', index: 0, durationMs: 2100 },
        {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', text: 'plan' },
              { type: 'text', text: 'done' },
            ],
          },
        },
      ],
    )
    assert.deepEqual(/** @type {any} */ (turns[0]).blocks, [
      { type: 'thinking', text: 'plan', durationMs: 2100 },
      { type: 'text', text: 'done' },
    ])
  })
})

describe('conversation segments', () => {
  it('folds steps across consecutive assistant messages into one activity', () => {
    /** @type {import('../assets/conversation.js').ThinkingBlock} */
    const think = { type: 'thinking', text: 'a' }
    assert.deepEqual(
      segments([
        { role: 'user', text: 'go' },
        { role: 'assistant', error: null, blocks: [think, tool('bash')] },
        {
          role: 'assistant',
          error: null,
          blocks: [think, { type: 'text', text: 'done' }],
        },
      ]),
      [
        { kind: 'user', text: 'go' },
        { kind: 'activity', steps: [think, tool('bash'), think] },
        { kind: 'text', text: 'done' },
      ],
    )
  })

  it('splits activity around text and keeps errors in place', () => {
    assert.deepEqual(
      segments([
        {
          role: 'assistant',
          error: 'Operation aborted',
          blocks: [{ type: 'text', text: 'first' }, tool('read')],
        },
      ]),
      [
        { kind: 'text', text: 'first' },
        { kind: 'activity', steps: [tool('read')] },
        { kind: 'error', text: 'Operation aborted' },
      ],
    )
  })

  it('drops empty text blocks', () => {
    assert.deepEqual(
      segments([{ role: 'assistant', error: null, blocks: [{ type: 'text', text: '' }] }]),
      [],
    )
  })
})

describe('copying a whole reply', () => {
  /** @type {import('../assets/conversation.js').Segment[]} */
  const laid = [
    { kind: 'user', text: 'first' },
    { kind: 'activity', steps: [{ type: 'thinking', text: 'hm' }] },
    { kind: 'text', text: 'Part **one**.' },
    { kind: 'activity', steps: [{ type: 'thinking', text: 'more' }] },
    { kind: 'text', text: '- part two' },
    { kind: 'user', text: 'second' },
    { kind: 'error', text: 'rate limited' },
    { kind: 'user', text: 'third' },
    { kind: 'text', text: 'Short answer.' },
  ]

  it('puts one copy after the last row of each reply, holding all its text as markdown', () => {
    assert.deepEqual(replyCopies(laid), [
      { after: 4, text: 'Part **one**.\n\n- part two' },
      { after: 8, text: 'Short answer.' },
    ])
  })

  it('offers no copy for a reply without text, nor before the first reply', () => {
    assert.deepEqual(replyCopies([{ kind: 'user', text: 'hi' }]), [])
    assert.deepEqual(replyCopies([]), [])
  })
})

describe('activity labels', () => {
  it('counts commands and files the way Claude does', () => {
    assert.equal(
      activityLabel([
        tool('bash'),
        tool('bash', 'error'),
        tool('bash'),
        tool('read'),
        tool('read'),
      ]),
      'Ran 3 commands (1 failed), read 2 files',
    )
  })

  it('names edits, writes and other tools', () => {
    assert.equal(
      activityLabel([tool('edit'), tool('write'), tool('grep')]),
      'Edited 2 files, used grep',
    )
  })

  it('counts videos watched', () => {
    assert.equal(activityLabel([tool('watch_video'), tool('watch_video')]), 'Watched 2 videos')
  })

  it('counts video moments looked at closely', () => {
    assert.equal(
      activityLabel([tool('video_frame'), tool('video_frame')]),
      'Looked at 2 video moments',
    )
    assert.equal(activityLabel([tool('video_frame')]), 'Looked at 1 video moment')
  })

  it('says searched youtube, without a count', () => {
    assert.equal(
      activityLabel([tool('youtube_search'), tool('youtube_search')]),
      'Searched YouTube',
    )
  })

  it('says Thought when only thinking happened', () => {
    assert.equal(activityLabel([{ type: 'thinking', text: 'x' }]), 'Thought')
  })

  it('says Thought for Ns on the closed row once the thoughts carry time', () => {
    assert.equal(
      activityLabel([{ type: 'thinking', text: 'x', durationMs: 2100 }]),
      'Thought for 2.1 seconds',
    )
    assert.equal(
      activityLabel([{ type: 'thinking', text: 'x', durationMs: 1000 }]),
      'Thought for 1 second',
    )
  })

  it('sums a row of thoughts, never mixing in unmeasured ones', () => {
    assert.equal(
      activityLabel([
        { type: 'thinking', text: 'a', durationMs: 1000 },
        { type: 'thinking', text: 'b', durationMs: 500 },
        { type: 'thinking', text: 'c' },
      ]),
      'Thought for 1.5 seconds',
    )
  })

  it('uses singular nouns for one of a kind', () => {
    assert.equal(activityLabel([tool('bash'), tool('read')]), 'Ran 1 command, read 1 file')
  })
})

describe('photo attachments in the conversation model', () => {
  const photo = { data: 'aGk', mimeType: 'image/png' }

  it('keeps photos from wire user messages on the turn', () => {
    assert.deepEqual(fromWire([{ role: 'user', text: 'see this', images: [photo] }]), [
      { role: 'user', text: 'see this', images: [photo] },
    ])
  })

  it('keeps photos from streamed user messages', () => {
    assert.deepEqual(applyEvent([], { type: 'user_message', text: 'look', images: [photo] }), [
      { role: 'user', text: 'look', images: [photo] },
    ])
  })

  it('leaves plain user turns without an images key', () => {
    assert.deepEqual(applyEvent([], { type: 'user_message', text: 'plain' }), [
      { role: 'user', text: 'plain' },
    ])
  })

  it('lays out a user message with its photos', () => {
    assert.deepEqual(segments([{ role: 'user', text: 'see', images: [photo, photo] }]), [
      { kind: 'user', text: 'see', images: [photo, photo] },
    ])
  })

  const NOTE =
    '[Image: original 1264x2780, displayed at 909x2000. Multiply coordinates by 1.39 to map to original image.]'

  it('hides the image size note pi appends for the model', () => {
    assert.deepEqual(fromWire([{ role: 'user', text: `see this\n\n${NOTE}`, images: [photo] }]), [
      { role: 'user', text: 'see this', images: [photo] },
    ])
  })

  it('hides the size note on streamed user messages', () => {
    assert.deepEqual(
      applyEvent([], { type: 'user_message', text: `look ${NOTE}`, images: [photo] }),
      [{ role: 'user', text: 'look', images: [photo] }],
    )
  })

  it('hides every size note when several photos were resized', () => {
    assert.deepEqual(
      fromWire([{ role: 'user', text: `a\n\n${NOTE}\n\n${NOTE}`, images: [photo, photo] }]),
      [{ role: 'user', text: 'a', images: [photo, photo] }],
    )
  })

  it('leaves a photo-only turn with no text once the note is gone', () => {
    assert.deepEqual(applyEvent([], { type: 'user_message', text: NOTE, images: [photo] }), [
      { role: 'user', text: '', images: [photo] },
    ])
  })
})

describe('images a tool hands back', () => {
  const shot = { data: 'iVBOR', mimeType: 'image/png' }
  const call = {
    role: /** @type {const} */ ('assistant'),
    content: [
      { type: /** @type {const} */ ('toolCall'), id: 't1', name: 'screenshot_app', args: {} },
    ],
  }

  it('stay on the tool call when a chat is reopened', () => {
    const turns = fromWire([
      call,
      { role: 'toolResult', toolCallId: 't1', text: 'Screenshot', isError: false, images: [shot] },
    ])
    assert.deepEqual(/** @type {any} */ (turns[0]).blocks[0].images, [shot])
  })

  it('land on the tool call as it finishes', () => {
    const started = applyEvent(applyEvent([], { type: 'message_start' }), {
      type: 'message_end',
      message: call,
    })
    const ended = applyEvent(started, {
      type: 'tool_end',
      id: 't1',
      output: 'Screenshot',
      isError: false,
      images: [shot],
    })
    assert.deepEqual(/** @type {any} */ (ended[0]).blocks[0].images, [shot])
  })
})

describe('the diff of a file edit', () => {
  const diff = [
    '    ...',
    '  9 const a = 1',
    '-10 const b = 2',
    '+10 const b = 3',
    '+11 const c = 4',
    ' 11 ',
    '    ...',
  ].join('\n')
  const call = {
    role: /** @type {const} */ ('assistant'),
    content: [
      { type: /** @type {const} */ ('toolCall'), id: 't1', name: 'edit', args: { path: 'a.js' } },
    ],
  }

  it('stays on the edit when a chat is reopened', () => {
    const turns = fromWire([
      call,
      { role: 'toolResult', toolCallId: 't1', text: 'Successfully replaced', isError: false, diff },
    ])
    assert.equal(/** @type {any} */ (turns[0]).blocks[0].diff, diff)
  })

  it('lands on the edit as it finishes', () => {
    const started = applyEvent(applyEvent([], { type: 'message_start' }), {
      type: 'message_end',
      message: call,
    })
    const ended = applyEvent(started, {
      type: 'tool_end',
      id: 't1',
      output: 'Successfully replaced',
      isError: false,
      diff,
    })
    assert.equal(/** @type {any} */ (ended[0]).blocks[0].diff, diff)
  })

  it('reads into numbered added, removed and context lines, with the skipped stretches', () => {
    assert.deepEqual(editDiff(diff), {
      added: 2,
      removed: 1,
      lines: [
        { kind: 'skip' },
        { kind: 'context', number: 9, text: 'const a = 1' },
        { kind: 'remove', number: 10, text: 'const b = 2' },
        { kind: 'add', number: 10, text: 'const b = 3' },
        { kind: 'add', number: 11, text: 'const c = 4' },
        { kind: 'context', number: 11, text: '' },
        { kind: 'skip' },
      ],
    })
  })

  it('keeps the indentation of the changed code', () => {
    assert.deepEqual(editDiff('+ 7     return x').lines, [
      { kind: 'add', number: 7, text: '    return x' },
    ])
  })

  it('totals the lines an activity row added and removed across its edits', () => {
    /** @param {string | undefined} change */
    const edit = (change) => ({
      type: /** @type {const} */ ('tool'),
      id: 'e',
      name: 'edit',
      args: {},
      status: /** @type {const} */ ('done'),
      output: '',
      durationMs: null,
      ...(change === undefined ? {} : { diff: change }),
    })
    assert.deepEqual(
      activityChanges([
        edit(diff),
        edit('-3 x\n-4 y'),
        edit(undefined),
        { type: 'thinking', text: '' },
      ]),
      { added: 2, removed: 3 },
    )
  })

  it('totals nothing for an activity row without edits', () => {
    assert.equal(activityChanges([{ type: 'thinking', text: 'hm' }]), null)
  })
})

describe('shell commands you run', () => {
  const ran = {
    role: /** @type {const} */ ('bash'),
    command: 'ls',
    output: 'a\nb\n',
    exitCode: 0,
    cancelled: false,
    excluded: false,
  }

  it('reads !command or !!command, the second kept from the model', () => {
    assert.deepEqual(parseShell('!ls -la'), { command: 'ls -la', excluded: false })
    assert.deepEqual(parseShell('  !!git status '), { command: 'git status', excluded: true })
  })

  it('shows no Thinking row under a command that is still running', () => {
    const running = segments(play([], [{ type: 'bash_start', id: 'b1', command: 'ls' }]))
    assert.equal(showsThinking(true, running), false)
    const done = segments(fromWire([ran]))
    assert.equal(showsThinking(true, done), true, 'a reply may follow a finished command')
    assert.equal(showsThinking(true, []), true)
    assert.equal(showsThinking(false, []), false)
  })

  it('reads nothing from plain text or a bare !', () => {
    assert.equal(parseShell('hello !there'), null)
    assert.equal(parseShell('!'), null)
    assert.equal(parseShell('!!  '), null)
  })

  it('reopens a stored command as a finished shell turn', () => {
    assert.deepEqual(fromWire([ran]), [{ ...ran, id: '', running: false }])
  })

  it('streams a command: started, output growing, then its exit', () => {
    const turns = play(
      [],
      [
        { type: 'bash_start', id: 'b1', command: 'ls', excluded: true },
        { type: 'bash_output', id: 'b1', delta: 'a\n' },
        { type: 'bash_output', id: 'b1', delta: 'b\n' },
      ],
    )
    assert.deepEqual(turns, [
      {
        role: 'bash',
        id: 'b1',
        command: 'ls',
        output: 'a\nb\n',
        exitCode: null,
        cancelled: false,
        excluded: true,
        running: true,
      },
    ])
    const done = applyEvent(turns, {
      type: 'bash_end',
      id: 'b1',
      output: 'a\nb\n',
      exitCode: 2,
      cancelled: false,
    })
    assert.deepEqual(done.at(-1), {
      role: 'bash',
      id: 'b1',
      command: 'ls',
      output: 'a\nb\n',
      exitCode: 2,
      cancelled: false,
      excluded: true,
      running: false,
    })
  })

  it('lays a command out as its own row, and a reply after it copies on its own', () => {
    const laid = segments([
      ...fromWire([ran]),
      { role: 'assistant', blocks: [{ type: 'text', text: 'Two files.' }], error: null },
    ])
    assert.deepEqual(laid[0], {
      kind: 'shell',
      command: 'ls',
      output: 'a\nb\n',
      exitCode: 0,
      cancelled: false,
      excluded: false,
      running: false,
    })
    assert.deepEqual(replyCopies(laid), [{ after: 1, text: 'Two files.' }])
  })

  it('reprints a command row as its output grows, so the rebuild remakes it', () => {
    const before = transcriptPrint(segments(fromWire([ran])), () => false)
    const after = transcriptPrint(
      segments(fromWire([{ ...ran, output: 'a\nb\nc\n' }])),
      () => false,
    )
    assert.notDeepEqual(before, after)
  })
})

describe('how a command the agent ran ended', () => {
  /**
   * @param {import('../assets/conversation.js').ToolBlock['status']} status
   * @param {string} output
   * @returns {import('../assets/conversation.js').ToolBlock}
   */
  const ran = (status, output) => ({
    type: 'tool',
    id: 't1',
    name: 'bash',
    args: { command: 'ls nope' },
    status,
    output,
    durationMs: 1200,
  })

  it("lifts pi's exit line out of a failed result, so it can stand as the status", () => {
    const failed = ran(
      'error',
      'ls: cannot access \u2018nope\u2019\n\n\nCommand exited with code 2\n',
    )
    assert.deepEqual(shellOutcome(failed), {
      output: 'ls: cannot access \u2018nope\u2019',
      exitCode: 2,
    })
  })

  it('leaves a failed result that never got to run whole, with no code', () => {
    const refused = ran('error', 'edit-guard: this command rewrites files in place')
    assert.deepEqual(shellOutcome(refused), {
      output: 'edit-guard: this command rewrites files in place',
      exitCode: null,
    })
  })

  it('counts a result that finished as exit 0, whatever its text says', () => {
    const done = ran('done', 'tail of a log\n\nCommand exited with code 1')
    assert.deepEqual(shellOutcome(done), {
      output: 'tail of a log\n\nCommand exited with code 1',
      exitCode: 0,
    })
  })

  it('knows nothing yet while the command runs', () => {
    assert.deepEqual(shellOutcome(ran('running', 'so far')), { output: 'so far', exitCode: null })
  })
})

describe('a command card', () => {
  /** @type {import('../assets/conversation.js').ToolBlock} */
  const failed = {
    type: 'tool',
    id: 't1',
    name: 'bash',
    args: { command: 'ls nope' },
    status: 'error',
    output: 'ls: cannot access \u2018nope\u2019\n\n\nCommand exited with code 2',
    durationMs: 900,
  }
  /** @type {import('../assets/conversation.js').Segment} */
  const mine = {
    kind: 'shell',
    command: 'ls',
    output: 'a\nb\n',
    exitCode: 0,
    cancelled: false,
    excluded: false,
    running: false,
  }
  /** @type {import('../assets/conversation.js').Segment} */
  const agentCommand = { kind: 'activity', steps: [failed] }
  /**
   * @param {...string} keys disclosures whose content is on screen
   * @returns {(key: string) => boolean}
   */
  const showing =
    (...keys) =>
    (key) =>
      keys.includes(key)

  it('copies a command of your own with what it printed on a long press', () => {
    assert.equal(commandCopy(mine, null), 'ls\na\nb\n')
  })

  it("copies a command the agent ran with what it printed, without pi's exit line", () => {
    assert.equal(commandCopy(agentCommand, 0), 'ls nope\nls: cannot access \u2018nope\u2019')
  })

  it('copies only the command while nothing has printed yet', () => {
    assert.equal(commandCopy({ ...mine, output: '' }, null), 'ls')
    const running = /** @type {import('../assets/conversation.js').Segment} */ ({
      kind: 'activity',
      steps: [{ ...failed, status: 'running', output: '' }],
    })
    assert.equal(commandCopy(running, 0), 'ls nope')
  })

  it('has nothing to copy from a step that is not a command, or when no step is named', () => {
    const thought = /** @type {import('../assets/conversation.js').Segment} */ ({
      kind: 'activity',
      steps: [{ type: 'thinking', text: 'hm' }],
    })
    assert.equal(commandCopy(thought, 0), null)
    assert.equal(commandCopy(agentCommand, null), null)
    assert.equal(commandCopy({ kind: 'text', text: 'nothing' }, null), null)
  })

  it('reprints a command of your own when its line expands or folds, so the rebuild remakes the row', () => {
    const laid = [mine]
    assert.notDeepEqual(transcriptPrint(laid, showing()), transcriptPrint(laid, showing('s0')))
  })

  it('reprints an activity row when one of its commands expands', () => {
    const steps = ['a0', 'a0:0']
    assert.notDeepEqual(
      transcriptPrint([agentCommand], showing(...steps)),
      transcriptPrint([agentCommand], showing(...steps, 'c0:0')),
    )
  })
})

describe('artifact results', () => {
  const ARTIFACT_ID = '3f2c7a52-8fd1-4a44-9d31-8e08a416b1f5'
  /** A finished artifact tool step, as the tool writes its output. */
  const artifactBlock = (/** @type {Record<string, unknown>} */ overrides = {}) => ({
    type: 'tool',
    id: 't1',
    name: 'artifact',
    args: { title: 'Leaf', language: 'react' },
    status: 'done',
    durationMs: 420,
    output: `Artifact “Leaf” (react) saved — open it from the card in the chat.\npichat-artifact ${ARTIFACT_ID}`,
    ...overrides,
  })

  it('reads an artifact card from a finished artifact step', () => {
    assert.deepEqual(artifactOf(/** @type {any} */ (artifactBlock())), {
      id: ARTIFACT_ID,
      title: 'Leaf',
      language: 'react',
    })
  })

  it('reads an html artifact and its title', () => {
    const block = artifactBlock({
      output: `Artifact “Clock” (html) saved — open it from the card in the chat.\npichat-artifact ${ARTIFACT_ID}`,
    })
    assert.deepEqual(artifactOf(/** @type {any} */ (block)), {
      id: ARTIFACT_ID,
      title: 'Clock',
      language: 'html',
    })
  })

  it('reads nothing from a step still running, failed, or another tool', () => {
    assert.equal(
      artifactOf(/** @type {any} */ (artifactBlock({ status: 'running', output: '' }))),
      null,
    )
    assert.equal(
      artifactOf(/** @type {any} */ (artifactBlock({ status: 'pending', output: '' }))),
      null,
    )
    assert.equal(
      artifactOf(/** @type {any} */ (artifactBlock({ status: 'error', output: 'nope' }))),
      null,
    )
    assert.equal(artifactOf(/** @type {any} */ (artifactBlock({ name: 'bash' }))), null)
    assert.equal(
      artifactOf(/** @type {any} */ ({ type: 'thinking', text: `pichat-artifact ${ARTIFACT_ID}` })),
      null,
    )
  })

  it('reads nothing from a result without the marker', () => {
    assert.equal(artifactOf(/** @type {any} */ (artifactBlock({ output: 'saved somehow' }))), null)
  })
})
