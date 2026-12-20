import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { captureRequestOf } from '../public/capture.js'

const ID = '3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f'

describe("the app's capture requests", () => {
  it('takes a request for a named fixture', () => {
    assert.deepEqual(captureRequestOf({ id: ID, fixture: 'models' }), { id: ID, fixture: 'models' })
  })

  it('refuses ids and fixture names that could reach past their place in a url or script', () => {
    assert.equal(captureRequestOf({ id: "x'); alert(1); ('", fixture: 'models' }), null)
    assert.equal(captureRequestOf({ id: ID, fixture: '../../index' }), null)
    assert.equal(captureRequestOf({ id: ID, fixture: 'a/b' }), null)
    assert.equal(captureRequestOf({ fixture: 'models' }), null)
    assert.equal(captureRequestOf('nonsense'), null)
  })

  it('refuses a capture of the real app: the model sees fixtures only, never conversations', () => {
    assert.equal(captureRequestOf({ id: ID, fixture: null }), null)
    assert.equal(captureRequestOf({ id: ID }), null)
  })
})
