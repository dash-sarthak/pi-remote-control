import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  addAttachment,
  cancelPhoto,
  composerMode,
  finishPhoto,
  initialState,
  photosPending,
  sendButtonMode,
  startPhoto,
  waitForWork,
} from '../assets/state.js'

const READY = { data: 'abc', mimeType: 'image/jpeg' }
/** @param {string} key */
const picked = (key) => ({ key, url: `blob:${key}` })

describe('photos while they are processed', () => {
  it('shows a picked photo at once, as processing', () => {
    const state = startPhoto(initialState(), picked('a'))
    assert.deepEqual(state.photoJobs, [picked('a')])
    assert.deepEqual(state.attachments, [])
    assert.equal(photosPending(state), true)
  })

  it('turns a processed photo into an attachment, in the order picked', () => {
    let state = startPhoto(startPhoto(initialState(), picked('a')), picked('b'))
    state = finishPhoto(state, 'a', READY)
    assert.deepEqual(state.photoJobs, [picked('b')])
    assert.deepEqual(state.attachments, [READY])
    state = finishPhoto(state, 'b', { ...READY, data: 'def' })
    assert.deepEqual(
      state.attachments.map((each) => each.data),
      ['abc', 'def'],
    )
    assert.equal(photosPending(state), false)
  })

  it('drops a photo that could not be read', () => {
    const state = finishPhoto(startPhoto(initialState(), picked('a')), 'a', null)
    assert.deepEqual([state.photoJobs, state.attachments], [[], []])
  })

  it('forgets a photo removed while processing, even when it finishes later', () => {
    const state = cancelPhoto(startPhoto(initialState(), picked('a')), 'a')
    assert.deepEqual(finishPhoto(state, 'a', READY).attachments, [])
  })

  it('counts processing photos toward the ten', () => {
    let state = initialState()
    for (let i = 0; i < 4; i++) state = addAttachment(state, READY)
    for (const key of 'abcdefgh') state = startPhoto(state, picked(key))
    assert.equal(state.attachments.length + state.photoJobs.length, 10)
  })

  it('keeps the composer open and the button on send while photos process', () => {
    const state = startPhoto(initialState(), picked('a'))
    assert.equal(composerMode(state), 'expanded')
    assert.equal(sendButtonMode({ ...state, status: 'streaming' }), 'send')
  })

  it('marks a send that waits for photos and uploads to finish', () => {
    const waiting = waitForWork(initialState(), true)
    assert.equal(waiting.sendWaiting, true)
    assert.equal(waitForWork(waiting, false).sendWaiting, false)
  })
})
