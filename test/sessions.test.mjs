import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { sessionGroups } from '../public/sessions.js'

const NOW = new Date(2026, 11, 7, 15, 0).getTime()
const at = (/** @type {number} */ day, /** @type {number} */ hour) =>
  new Date(2026, 11, day, hour).getTime()
const chat = (/** @type {string} */ id, /** @type {number} */ modified) => ({
  id,
  title: id,
  modified,
})

describe('the sessions page', () => {
  it('groups chats by the day they were last used, newest group first', () => {
    const groups = sessionGroups(
      [chat('a', at(7, 9)), chat('b', at(6, 22)), chat('c', at(3, 10)), chat('d', at(-10, 10))],
      NOW,
    )
    assert.deepEqual(
      groups.map((group) => [group.label, group.sessions.map((s) => s.id)]),
      [
        ['Today', ['a']],
        ['Yesterday', ['b']],
        ['Previous 7 days', ['c']],
        ['Older', ['d']],
      ],
    )
  })

  it('leaves out the groups with no chats', () => {
    const groups = sessionGroups([chat('a', at(7, 1)), chat('d', at(-10, 10))], NOW)
    assert.deepEqual(
      groups.map((group) => group.label),
      ['Today', 'Older'],
    )
  })

  it('counts a chat from just after midnight as today', () => {
    const groups = sessionGroups([chat('a', at(7, 0) + 1)], NOW)
    assert.equal(groups[0]?.label, 'Today')
  })
})
