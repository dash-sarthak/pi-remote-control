import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyEvent, fromWire, segments } from '../public/conversation.js'
import { documentBlock } from '../public/documents.js'
import {
  addDocument,
  beginTurn,
  composerMode,
  documentProgress,
  documentUploaded,
  dropDocument,
  initialState,
  queueTurn,
  sendButtonMode,
  sendableDocuments,
  uploadsPending,
} from '../public/state.js'

/** @type {import('../public/documents.js').DocumentDetails} */
const NOTES = { name: 'notes.md', kind: 'text', size: '1.2 KB', lines: 3, path: '/f/notes.md' }
const CARD = { name: 'notes.md', kind: 'text', size: '1.2 KB' }
const sent = `${documentBlock(NOTES, 'a\nb\nc')}\n\nsummarise`

describe('documents in the transcript', () => {
  it('shows a reopened message as a card and what the user typed', () => {
    assert.deepEqual(fromWire([{ role: 'user', text: sent }]), [
      { role: 'user', text: 'summarise', documents: [CARD] },
    ])
  })

  it('shows a streamed message the same way', () => {
    assert.deepEqual(applyEvent([], { type: 'user_message', text: sent }), [
      { role: 'user', text: 'summarise', documents: [CARD] },
    ])
  })

  it('lays out a user message with its documents', () => {
    assert.deepEqual(segments([{ role: 'user', text: 'summarise', documents: [CARD] }]), [
      { kind: 'user', text: 'summarise', documents: [CARD] },
    ])
  })
})

/** @param {string} key */
const picked = (key) => ({ key, name: `${key}.txt`, kind: 'text', size: '2 KB' })

describe('documents in the composer', () => {
  it('adds a picked document as uploading, up to four', () => {
    let state = initialState()
    for (const key of ['a', 'b', 'c', 'd', 'e']) state = addDocument(state, picked(key))
    assert.deepEqual(
      state.documents.map((each) => [each.key, each.status, each.progress]),
      [
        ['a', 'uploading', 0],
        ['b', 'uploading', 0],
        ['c', 'uploading', 0],
        ['d', 'uploading', 0],
      ],
    )
  })

  it('tracks upload progress, then the stored id', () => {
    let state = addDocument(initialState(), picked('a'))
    state = documentProgress(state, 'a', 0.5)
    assert.equal(state.documents[0]?.progress, 0.5)
    state = documentUploaded(state, 'a', 'f00d')
    assert.deepEqual(state.documents[0], {
      ...picked('a'),
      status: 'ready',
      progress: 1,
      id: 'f00d',
    })
  })

  it('ignores progress for a document that was removed meanwhile', () => {
    const state = dropDocument(addDocument(initialState(), picked('a')), 'a')
    assert.deepEqual(documentUploaded(state, 'a', 'f00d').documents, [])
  })

  it('holds sending while any document is still uploading', () => {
    let state = addDocument(addDocument(initialState(), picked('a')), picked('b'))
    state = documentUploaded(state, 'a', 'id-a')
    assert.equal(uploadsPending(state), true)
    state = documentUploaded(state, 'b', 'id-b')
    assert.equal(uploadsPending(state), false)
    assert.deepEqual(sendableDocuments(state), [
      { id: 'id-a', name: 'a.txt' },
      { id: 'id-b', name: 'b.txt' },
    ])
  })

  it('opens the composer while documents are attached', () => {
    assert.equal(composerMode(addDocument(initialState(), picked('a'))), 'expanded')
  })

  it('sends rather than stops mid-reply when only documents are attached', () => {
    const state = {
      ...addDocument(initialState(), picked('a')),
      status: /** @type {const} */ ('streaming'),
    }
    assert.equal(sendButtonMode(state), 'send')
  })

  it('moves documents onto the turn as cards when it begins, clearing the composer', () => {
    const state = documentUploaded(addDocument(initialState(), picked('a')), 'a', 'id-a')
    const begun = beginTurn(state, 'read this')
    assert.deepEqual(begun.turns.at(-1), {
      role: 'user',
      text: 'read this',
      documents: [{ name: 'a.txt', kind: 'text', size: '2 KB' }],
    })
    assert.deepEqual(begun.documents, [])
  })

  it('clears documents when the message is queued behind a running reply', () => {
    const state = documentUploaded(addDocument(initialState(), picked('a')), 'a', 'id-a')
    assert.deepEqual(queueTurn(state).documents, [])
  })
})
