import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Completion } from '../src/sprint/completion.ts'
import { estimateGuide, FEWEST_FOR_GUIDE } from '../src/sprint/estimate-guide.ts'
import { firstPrompt } from '../src/tickets/first-prompt.ts'

const done = (label: string, points: number | null, effort: number | null, budget: number | null = 2, detectedAt = '2026-12-01T00:00:00.000Z'): Completion =>
  ({ label, points, budget, effort, detectedAt, status: 'Done', exact: true })

const many: readonly Completion[] = [
  done('app#1', 1, 1, 1), done('app#2', 1, 2, 1), done('app#3', 3, 2), done('app#4', 3, 4), done('app#5', 3, 3), done('app#6', 5, 5, 3), done('app#7', 8, 6, 5), done('app#8', 3, 2),
]

describe('estimateGuide', () => {
  it('says, for each size, how many issues, their share, the median and range of the checkpoints they took, and how many went over', () => {
    const text = estimateGuide(many) ?? ''
    assert.match(text, /What the 8 issues this team finished took/)
    assert.match(text, /^1 point: 2 issues \(25%\), median 1.5 checkpoints \(1-2\), 1 over budget$/m)
    assert.match(text, /^3 points: 4 issues \(50%\), median 2.5 checkpoints \(2-4\), 2 over budget$/m)
    assert.match(text, /^5 points: 1 issue \(13%\), median 5 checkpoints \(5-5\), 1 over budget$/m)
    assert.match(text, /not to pick a size: when most issues were given one value, the estimates were not made from the work/)
  })

  it('counts an issue once, by its last record, and leaves out ones with no points or no measured effort', () => {
    const records = [...many, done('app#1', 1, 3, 1, '2026-12-05T00:00:00.000Z'), done('app#9', null, 2), done('app#10', 2, null)]
    const text = estimateGuide(records) ?? ''
    assert.match(text, /What the 8 issues/)
    assert.match(text, /^1 point: 2 issues \(25%\), median 2.5 checkpoints \(2-3\)/m)
    assert.doesNotMatch(text, /^2 points/m)
  })

  it('gives nothing while there are too few finished issues to say anything', () => {
    assert.equal(estimateGuide(many.slice(0, FEWEST_FOR_GUIDE - 1)), null)
    assert.equal(estimateGuide([]), null)
    assert.notEqual(estimateGuide(many.slice(0, FEWEST_FOR_GUIDE)), null)
  })
})

describe('the guide in the first message', () => {
  const facts = { ticket: { ref: { repo: 'app', number: 5 }, title: 't', body: 'b', comments: [] }, branch: 'ticket/app-5', base: 'main' }

  it('comes with the instruction to estimate, before the ticket, and is left out when there is none', () => {
    const withGuide = firstPrompt({ ...facts, estimate: { command: 'c', field: 'Points', guide: 'GUIDE LINE' } })
    assert.ok(withGuide.indexOf('estimate this ticket') < withGuide.indexOf('GUIDE LINE'))
    assert.ok(withGuide.indexOf('GUIDE LINE') < withGuide.indexOf('The ticket, as written'))
    assert.doesNotMatch(firstPrompt({ ...facts, estimate: { command: 'c', field: 'Points' } }), /GUIDE LINE|finished took/)
  })
})
