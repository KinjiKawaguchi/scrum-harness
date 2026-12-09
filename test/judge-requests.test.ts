import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { lintDecisionsWithoutRequest } from '../src/board/judge-requests.ts'
import { scopeToTeam } from '../src/board/team-scope.ts'
import type { Snapshot } from '../src/board/types.ts'
import { lintAll } from '../src/findings/lint.ts'
import { close, parseNewRequest } from '../src/requests/model.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { config, issue, NOW } from './helpers.ts'

const blocked = { reason: config.reasonJudge, since: '2026-10-07' }

const requestFor = (id: string, issue: string | undefined): OwnerRequest => {
  const result = parseNewRequest({ title: 'Which way?', ...(issue === undefined ? {} : { issue }) }, 'TechLead', NOW, id)
  if (!result.ok) throw new Error(result.message)
  return result.value
}

const board = (items: Snapshot['items']): Snapshot => ({ fetchedAt: NOW.toISOString(), items, openIssues: [] })

const found = (snapshot: Snapshot, requests: readonly OwnerRequest[]): string[] => lintDecisionsWithoutRequest(snapshot, requests, config).map((one) => one.subject)

describe('B-JUDGE-NO-REQUEST', () => {
  it('names an open issue blocked on a decision that no open request names', () => {
    const snapshot = board([issue(14, blocked), issue(15, blocked)])
    assert.deepEqual(found(snapshot, []), ['app#14', 'app#15'])
    const findings = lintDecisionsWithoutRequest(snapshot, [], config)
    assert.deepEqual([findings[0]?.rule, findings[0]?.severity], ['B-JUDGE-NO-REQUEST', 'medium'])
    assert.match(findings[0]?.message ?? '', /^app#14 is blocked on "Needs decision" but no open request names it/)
    assert.match(findings[0]?.fix ?? '', /File a request with an explanation for it .*"issue":"app#14".*or clear the reason$/)
  })

  it('says nothing of an item that an open request names in its issue', () => {
    const snapshot = board([issue(14, blocked), issue(15, blocked)])
    assert.deepEqual(found(snapshot, [requestFor('r-20261008-060000-aaaa', 'app#14')]), ['app#15'])
  })

  it('names an item again when the request that named it is closed, or names another issue, or none', () => {
    const snapshot = board([issue(14, blocked)])
    const closed = close(requestFor('r-20261008-060000-aaaa', 'app#14'), 'done', NOW)
    assert.deepEqual(found(snapshot, [closed]), ['app#14'])
    assert.deepEqual(found(snapshot, [requestFor('r-20261008-060000-bbbb', 'app#99')]), ['app#14'])
    assert.deepEqual(found(snapshot, [requestFor('r-20261008-060000-cccc', undefined)]), ['app#14'])
  })

  it('leaves out an item that is closed, not an issue, unreadable, not blocked on a decision, or by an author the board leaves out', () => {
    const snapshot = board([
      issue(1, { ...blocked, state: 'CLOSED' }),
      issue(2, { reason: 'Waiting on previous', since: '2026-10-07' }),
      issue(3, { ...blocked, author: 'external-dev' }),
      issue(4, { ...blocked, kind: 'pr' }),
      issue(5, { ...blocked, number: null }),
    ])
    assert.deepEqual(found(snapshot, []), [])
  })

  it('reads this team\'s requests only: a team with a filter names its own items, one without names every item of the board', () => {
    const items = [issue(14, { ...blocked, team: 'app' }), issue(21, { ...blocked, team: 'web' })]
    const own = scopeToTeam(items, [], { field: 'Team', value: 'app', adoptsUnassigned: false }).items
    assert.deepEqual(found(board(own), []), ['app#14'])
    assert.deepEqual(found(board(items), []), ['app#14', 'app#21'])
    assert.deepEqual(found(board(items), [requestFor('r-20261008-060000-aaaa', 'app#14'), requestFor('r-20261008-060000-bbbb', 'app#21')]), [])
  })

  it('is part of the checks that run, and goes away when a request names the item', () => {
    const snapshot = board([issue(14, { ...blocked, owner: config.ownerUser, status: config.statuses.next })])
    const run = (requests: readonly OwnerRequest[]) => lintAll({ snapshot, members: [], acks: [], config, now: NOW, requests }).active.filter((one) => one.rule === 'B-JUDGE-NO-REQUEST').map((one) => one.subject)
    assert.deepEqual(run([]), ['app#14'])
    assert.deepEqual(run([requestFor('r-20261008-060000-aaaa', 'app#14')]), [])
  })
})
