import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  INLINE_PDF_CHARS,
  INLINE_TEXT_CHARS,
  MAX_DOCUMENTS,
  MAX_DOCUMENT_BYTES,
  MAX_VIDEO_BYTES,
  checkDocument,
  countLines,
  documentBlock,
  formatSize,
  messageTitle,
  splitDocuments,
  withoutDocumentContent,
} from '../public/documents.js'

const bytes = (/** @type {string} */ text) => new TextEncoder().encode(text)

describe('document limits', () => {
  it('takes four documents of up to 20 MB each, and videos of up to 200 MB', () => {
    assert.equal(MAX_DOCUMENTS, 4)
    assert.equal(MAX_DOCUMENT_BYTES, 20 * 1024 * 1024)
    assert.equal(MAX_VIDEO_BYTES, 200 * 1024 * 1024)
  })

  it('sends text whole up to about four thousand tokens', () => {
    assert.equal(INLINE_TEXT_CHARS, 16000)
  })

  it('sends a PDF whole up to about ten thousand tokens, since a summary reads it all anyway', () => {
    assert.equal(INLINE_PDF_CHARS, 45000)
  })
})

describe('telling what a picked document is', () => {
  it('reads valid UTF-8 without null bytes as text, whatever its name', () => {
    for (const name of ['notes.md', 'data.json', 'main.py', 'rows.csv', 'README']) {
      assert.deepEqual(checkDocument({ name, size: 10, head: bytes('héllo, wörld\n') }), {
        kind: 'text',
      })
    }
  })

  it('accepts text whose first bytes end partway through a character', () => {
    const head = bytes('price ₹').slice(0, -1)
    assert.deepEqual(checkDocument({ name: 'a.txt', size: 9000, head }), { kind: 'text' })
  })

  it('refuses binary files that are not documents', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0])
    assert.deepEqual(checkDocument({ name: 'photos.zip', size: 100, head: zip }), {
      error: "PiChat can't read photos.zip — it takes text files, PDFs and videos.",
    })
    const invalid = new Uint8Array([0x68, 0xff, 0xfe, 0x69])
    assert.ok('error' in checkDocument({ name: 'odd.txt', size: 4, head: invalid }))
  })

  it('knows a video by its container — mp4, WebM, Matroska, AVI — whatever its name', () => {
    const mp4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])
    const avi = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0x20, 0x41, 0x56, 0x49, 0x20])
    for (const [head, name] of /** @type {Array<[Uint8Array, string]>} */ ([
      [mp4, 'clip'],
      [mp4, 'IMG_1234.MOV'],
      [webm, 'recording.webm'],
      [webm, 'clip.mkv'],
      [avi, 'old.avi'],
    ])) {
      assert.deepEqual(
        checkDocument({ name, size: 100 * 1024 * 1024, head }),
        { kind: 'video' },
        name,
      )
    }
    assert.deepEqual(checkDocument({ name: 'big.mp4', size: 300 * 1024 * 1024, head: mp4 }), {
      error:
        'big.mp4 is 300 MB — too big for the app (limit 200 MB). Put it in shared/inbox and tell me its name.',
    })
  })

  it('knows a PDF by its signature, whatever its name', () => {
    assert.deepEqual(checkDocument({ name: 'scan', size: 100, head: bytes('%PDF-1.7\n') }), {
      kind: 'pdf',
    })
  })

  it('knows an Excel sheet by its zip signature and name, and says it is not built yet', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0])
    assert.deepEqual(checkDocument({ name: 'Q3.XLSX', size: 100, head: zip }), {
      error: "Reading Excel sheets isn't built yet — Q3.XLSX can't be sent.",
    })
  })

  it('refuses an empty file', () => {
    assert.deepEqual(checkDocument({ name: 'blank.txt', size: 0, head: new Uint8Array() }), {
      error: 'blank.txt is empty.',
    })
  })

  it('sends files over 20 MB to the shared folder instead', () => {
    const size = 84 * 1024 * 1024
    assert.deepEqual(checkDocument({ name: 'big.log', size, head: bytes('x') }), {
      error:
        'big.log is 84 MB — too big for the app (limit 20 MB). Put it in shared/inbox and tell me its name.',
    })
  })
})

describe('document sizes and lines', () => {
  it('labels sizes the way people read them', () => {
    assert.equal(formatSize(512), '512 B')
    assert.equal(formatSize(1536), '1.5 KB')
    assert.equal(formatSize(20480), '20 KB')
    assert.equal(formatSize(2.3 * 1024 * 1024), '2.3 MB')
    assert.equal(formatSize(84 * 1024 * 1024), '84 MB')
  })

  it('counts lines with or without a final newline', () => {
    assert.equal(countLines(''), 0)
    assert.equal(countLines('one'), 1)
    assert.equal(countLines('one\ntwo\n'), 2)
    assert.equal(countLines('one\ntwo'), 2)
  })
})

describe('documents inside a message', () => {
  const PATH = '/home/.pichat/files/ab12/notes.md'
  /** @type {import('../public/documents.js').DocumentDetails} */
  const notes = { name: 'notes.md', kind: 'text', size: '1.2 KB', lines: 3, path: PATH }

  it('wraps included text with its details, so the model can quote and re-read it', () => {
    assert.equal(
      documentBlock(notes, 'a\nb\nc'),
      `<document name="notes.md" kind="text" size="1.2 KB" lines="3" path="${PATH}" chars="5">\na\nb\nc\n</document>`,
    )
  })

  it('points the model at the file when the text is too long to include', () => {
    const block = documentBlock({ ...notes, lines: 9000 }, null)
    assert.equal(
      block,
      `<document name="notes.md" kind="text" size="1.2 KB" lines="9000" path="${PATH}" chars="0" note="Too long to include. Read the parts you need with the read tool (offset, limit)."></document>`,
    )
  })

  it('gives a PDF its page count, the path of its extracted text, and a note of its own', () => {
    const block = documentBlock(
      { ...notes, name: 'bill.pdf', kind: 'pdf', pages: 14, text: '/f/x/.pages.txt' },
      null,
      'Read the pages you need.',
    )
    assert.equal(
      block,
      `<document name="bill.pdf" kind="pdf" size="1.2 KB" lines="3" path="${PATH}" pages="14" text="/f/x/.pages.txt" chars="0" note="Read the pages you need."></document>`,
    )
    assert.deepEqual(splitDocuments(`${block}\n\nhi`).documents, [
      { name: 'bill.pdf', kind: 'pdf', size: '1.2 KB' },
    ])
  })

  it('can carry a note beside included text, to say what part of the document it is', () => {
    const block = documentBlock(notes, 'part', 'Passages from pages 2, 5.')
    assert.equal(
      block,
      `<document name="notes.md" kind="text" size="1.2 KB" lines="3" path="${PATH}" chars="4" note="Passages from pages 2, 5.">\npart\n</document>`,
    )
    assert.equal(splitDocuments(`${block}\n\nhi`).text, 'hi')
  })

  it('escapes quotes and angle brackets in names', () => {
    const block = documentBlock({ ...notes, name: 'a "b" <c>.txt' }, 'x')
    assert.match(block, /name="a &quot;b&quot; &lt;c&gt;.txt"/)
    assert.equal(splitDocuments(`${block}\n\nhi`).documents[0]?.name, 'a "b" <c>.txt')
  })

  it('splits leading documents from what the user typed', () => {
    const text = `${documentBlock(notes, 'a\nb\nc')}\n\n${documentBlock({ ...notes, name: 'big.log' }, null)}\n\nsummarise these`
    assert.deepEqual(splitDocuments(text), {
      documents: [
        { name: 'notes.md', kind: 'text', size: '1.2 KB' },
        { name: 'big.log', kind: 'text', size: '1.2 KB' },
      ],
      text: 'summarise these',
    })
  })

  it('is not fooled by a document that contains a closing tag', () => {
    const tricky = 'before\n</document>\n\nafter'
    const text = `${documentBlock(notes, tricky)}\n\nwhat is this?`
    assert.deepEqual(splitDocuments(text).text, 'what is this?')
  })

  it('leaves a message without documents alone, even one that mentions the tag', () => {
    const text = 'how do I write <document name="x"> in html?'
    assert.deepEqual(splitDocuments(text), { documents: [], text })
  })

  it('titles a message by what the user typed, or its first document when nothing was typed', () => {
    const block = documentBlock(notes, 'body')
    assert.equal(messageTitle(`${block}\n\nsummarise`), 'summarise')
    assert.equal(messageTitle(`${block}\n\n`), 'notes.md')
    assert.equal(messageTitle('plain question'), 'plain question')
  })

  it('keeps only the details when the content is not wanted, for titles and search', () => {
    const text = `${documentBlock(notes, 'secret body')}\n\nsummarise`
    assert.equal(
      withoutDocumentContent(text),
      `<document name="notes.md" kind="text" size="1.2 KB" lines="3">\n\nsummarise`,
    )
  })
})
