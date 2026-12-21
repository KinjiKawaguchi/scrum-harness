import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { withDerivedBlocks } from '../src/board/derived-block.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintStaffing, noteReadySince, readyUnassigned, staffingWaits, waitHoursOf, type ReadySince } from '../src/team/staffing.ts'
import { EVERY_ISSUE } from '../src/tickets/scope.ts'
import type { MemberState } from '../src/team/types.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

/** A team with an empty roster. */
const configOf = (extra: object = {}): Config =>
  parseConfig({
    ...base,
    techlead: 'Lead',
    members: [],
    orgUnit: 'epic-app',
    runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'epic-app' } },
    ...extra,
  }) as Config

const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const ready = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { status: 'Next', priority: 'high', ...overrides })
const seen = (...refs: readonly string[]) => (hours: number): ReadySince => Object.fromEntries(refs.map((ref) => [ref, hoursAgo(hours)]))
const idle = (name: string): MemberState => ({ name, state: 'idle', since: hoursAgo(2) })
const busy = (name: string): MemberState => ({ name, state: 'busy', since: hoursAgo(2) })

describe('the lead is told to add members when ready work waits and no member is idle', () => {
  it('names the team, the issue and the wait once ready, prioritized work has waited staffing.waitHours with an empty roster', () => {
    const config = configOf()
    const board = snapshot([ready(12)])
    assert.deepEqual(lintStaffing(board, [], config, EVERY_ISSUE, seen('app#12')(23), NOW), [])
    const [finding] = lintStaffing(board, [], config, EVERY_ISSUE, seen('app#12')(26), NOW)
    assert.equal(finding?.rule, 'T-NEEDS-MEMBERS')
    assert.equal(finding?.subject, 'epic-app')
    assert.match(finding?.message ?? '', /^Add members to epic-app: 1 ready, prioritized issue has waited unassigned for 24 hours or more and no member of the team is idle: app#12 \[high\] \(26 h\)\./)
  })

  it('uses staffing.waitHours, 24 hours when it is absent, and is off at 0', () => {
    assert.equal(waitHoursOf(configOf()), 24)
    assert.equal(waitHoursOf(configOf({ staffing: { waitHours: 48 } })), 48)
    assert.equal(waitHoursOf(configOf({ staffing: { waitHours: -1 } })), 24)
    const board = snapshot([ready(12)])
    assert.equal(lintStaffing(board, [], configOf({ staffing: { waitHours: 48 } }), EVERY_ISSUE, seen('app#12')(30), NOW).length, 0)
    assert.equal(lintStaffing(board, [], configOf({ staffing: { waitHours: 48 } }), EVERY_ISSUE, seen('app#12')(50), NOW).length, 1)
    assert.equal(lintStaffing(board, [], configOf({ staffing: { waitHours: 0 } }), EVERY_ISSUE, seen('app#12')(500), NOW).length, 0)
  })

  it('says nothing while a member of the team is idle, and speaks when the members are all busy', () => {
    const config = configOf({ members: ['Alice', 'Bob'] })
    const board = snapshot([ready(12)])
    assert.equal(staffingWaits(board, [busy('Alice'), idle('Bob')], config, EVERY_ISSUE, seen('app#12')(30), NOW).length, 0)
    assert.equal(staffingWaits(board, [busy('Alice'), busy('Bob')], config, EVERY_ISSUE, seen('app#12')(30), NOW).length, 1)
    assert.equal(staffingWaits(board, [busy('Alice'), { name: 'Lead', state: 'idle', since: hoursAgo(2) }], config, EVERY_ISSUE, seen('app#12')(30), NOW).length, 1)
  })

  it('counts a prioritized issue in Backlog as ready, and leaves out work that is not: blocked, unprioritized, deferred, assigned, or an epic', () => {
    const requests: OwnerRequest[] = [{ id: 'r-1', title: 't', context: '', kind: 'question', from: 'Lead', createdAt: hoursAgo(30), blocks: ['app#13'], options: [], waiting: 'owner', messages: [] }]
    const config = configOf()
    const board = withDerivedBlocks(
      snapshot([ready(12), ready(13), ready(14, { priority: null }), ready(15, { priority: 'deferred' }), ready(16, { assignee: 'Alice' }), ready(17, { subIssues: 3 }), ready(18, { status: 'Backlog' }), ready(19, { reason: 'Waiting on previous' }), ready(20, { status: 'Backlog', priority: null })]),
      requests,
      config,
    )
    assert.deepEqual(readyUnassigned(board, config, EVERY_ISSUE).map((item) => item.number), [12, 18])
  })

  it('writes a Backlog issue into the record of when work was first seen ready, with none in Next', () => {
    const config = configOf()
    assert.deepEqual(noteReadySince({}, snapshot([ready(18, { status: 'Backlog' }), ready(19, { status: 'Backlog', priority: 'deferred' })]), config, EVERY_ISSUE, NOW), { 'app#18': NOW.toISOString() })
  })

  it('keeps when an issue was first seen ready, drops it when it is not ready any more, and adds a new one at the time of the read', () => {
    const config = configOf()
    const first = noteReadySince({}, snapshot([ready(12)]), config, EVERY_ISSUE, new Date(NOW.getTime() - 5 * 3_600_000))
    assert.deepEqual(first, { 'app#12': hoursAgo(5) })
    assert.equal(noteReadySince(first, snapshot([ready(12)]), config, EVERY_ISSUE, NOW), first)
    assert.deepEqual(noteReadySince(first, snapshot([ready(12), ready(13)]), config, EVERY_ISSUE, NOW), { 'app#12': hoursAgo(5), 'app#13': NOW.toISOString() })
    assert.deepEqual(noteReadySince(first, snapshot([ready(12, { assignee: 'Alice' })]), config, EVERY_ISSUE, NOW), {})
  })
})
