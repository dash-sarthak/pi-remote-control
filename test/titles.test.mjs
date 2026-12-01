import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TITLE_PROMPT, cleanTitle, pickTitleModel, titleSource } from '../src/titles.mjs'

describe('chat titles', () => {
  it('asks for a short title-case name and nothing else', () => {
    assert.match(TITLE_PROMPT, /2-6 words/)
    assert.match(TITLE_PROMPT, /title only/i)
  })

  it('keeps a clean title as it is', () => {
    assert.equal(cleanTitle('Spain Digital Nomad Visa'), 'Spain Digital Nomad Visa')
  })

  it('strips quotes, markdown, a label and a trailing period', () => {
    assert.equal(cleanTitle('"Build Failure Triage."'), 'Build Failure Triage')
    assert.equal(cleanTitle('**Title:** `Fix Login Bug`'), 'Fix Login Bug')
    assert.equal(cleanTitle('# India Delimitation Bill'), 'India Delimitation Bill')
  })

  it('keeps only the first line', () => {
    assert.equal(
      cleanTitle('Toilet Stain Removal\nThis chat is about cleaning.'),
      'Toilet Stain Removal',
    )
  })

  it('cuts an overlong title at a word boundary', () => {
    const title = cleanTitle(`A ${'Very '.repeat(20)}Long Title`)
    assert.ok(title !== null && title.length <= 60)
    assert.doesNotMatch(title ?? '', / $/)
  })

  it('gives up on empty output', () => {
    assert.equal(cleanTitle('  "" '), null)
  })

  it('titles from the first message, trimmed to a sensible prompt length', () => {
    assert.equal(titleSource('  hello  '), 'hello')
    assert.ok(titleSource('x'.repeat(5000)).length <= 2000)
  })

  it('prefers a fast "flash" model among those with credentials', () => {
    const models = [
      { provider: 'zai', id: 'glm-5.3' },
      { provider: 'zai', id: 'glm-5.3-flash' },
    ]
    assert.equal(pickTitleModel(models)?.id, 'glm-5.3-flash')
    assert.equal(pickTitleModel([{ provider: 'zai', id: 'glm-5.3' }])?.id, 'glm-5.3')
    assert.equal(pickTitleModel([]), undefined)
  })
})
