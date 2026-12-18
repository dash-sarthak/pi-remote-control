import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { swipeDirection, tabAfter, tabDirection } from '../public/tabswipe.js'

describe('swiping between the tabs', () => {
  it('reads a quick sideways stroke: leftward goes to the next tab, rightward back', () => {
    assert.equal(swipeDirection(-120, 10, 250), 'next')
    assert.equal(swipeDirection(120, -10, 250), 'prev')
  })

  it('ignores short strokes, mostly vertical ones and slow drags', () => {
    assert.equal(swipeDirection(-40, 0, 150), null, 'too short')
    assert.equal(swipeDirection(-120, 80, 250), null, 'a scroll that drifted sideways')
    assert.equal(swipeDirection(-120, 0, 900), null, 'too slow to be a swipe')
  })

  it('walks Chat, Sessions, Trash in the tab bar’s order and stops at the ends', () => {
    assert.equal(tabAfter('chat', 'next'), 'sessions')
    assert.equal(tabAfter('sessions', 'next'), 'trash')
    assert.equal(tabAfter('trash', 'next'), null)
    assert.equal(tabAfter('trash', 'prev'), 'sessions')
    assert.equal(tabAfter('sessions', 'prev'), 'chat')
  })

  it('knows which way any tab change moves along the bar, however it was asked for', () => {
    assert.equal(tabDirection('chat', 'sessions'), 'next')
    assert.equal(tabDirection('chat', 'trash'), 'next')
    assert.equal(tabDirection('trash', 'sessions'), 'prev')
    assert.equal(tabDirection('sessions', 'chat'), 'prev')
    assert.equal(tabDirection('trash', 'trash'), null)
  })

  it('leaves a rightward swipe on Chat to the drawer', () => {
    assert.equal(tabAfter('chat', 'prev'), null)
  })
})
