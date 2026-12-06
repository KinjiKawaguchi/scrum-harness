import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isBlocked } from '../src/board/blocked.ts'
import { takeProblem } from '../src/board/take.ts'
import { chooseNext, ownDoingIssue } from '../src/dispatch/choose.ts'
import type { Config } from '../src/config.ts'
import { config as base, issue, snapshot } from './helpers.ts'

const REASONS = ['None', null, '', 'Needs decision', 'Waiting on previous'] as const
const STATUSES = ['Backlog', 'Next', 'In Progress', 'Blocked'] as const

/** A reason other than None blocks; an empty one does not, unless the board has a Status for blocked and the item is in it. */
const expectedBlocked = (reason: string | null, status: string, blockedStatus: string | undefined): boolean =>
  reason === null || reason === '' ? blockedStatus !== undefined && status === blockedStatus : reason !== 'None'

describe('an item that is blocked', () => {
  it('is the same for taking and for handing over, for every reason, Status and board', () => {
    for (const blockedStatus of [undefined, 'Blocked']) {
      const config: Config = {
        ...base,
        dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], orderField: 'Order', utcOffset: '+09:00', notes: [] },
        ...(blockedStatus === undefined ? {} : { blockedStatus }),
      }
      for (const status of STATUSES) {
        for (const reason of REASONS) {
          const item = issue(9, { status, reason, assignee: status === 'In Progress' ? 'SWE1' : null })
          const note = `${reason} ${status} ${blockedStatus}`
          const blocked = expectedBlocked(reason, status, blockedStatus)
          assert.equal(isBlocked(item, config), blocked, note)
          const takeable = takeProblem(snapshot([item]), item, 'SWE1', config) === null
          assert.equal(takeable, !blocked, `take: ${note}`)
          if (status === 'Next') assert.equal(chooseNext(snapshot([item]), 'SWE1', config).kind === 'chosen', !blocked, `hand over: ${note}`)
          if (status === 'In Progress') assert.equal(ownDoingIssue(snapshot([item]), 'SWE1', config) !== null, !blocked, `own: ${note}`)
        }
      }
    }
  })
})
