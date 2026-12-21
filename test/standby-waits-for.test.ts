import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decideAction } from '../src/dispatch/decide.ts'
import { lintAll } from '../src/findings/lint.ts'
import { isWaitOver, waitedIssues, waitRefOf } from '../src/members/standby-wait.ts'
import { leftOutOfCount, pruneStandby, readStandby, standbyCommand, viewStandby, waitedByMember, type Standby } from '../src/members/standby.ts'
import { answer, close, parseNewRequest } from '../src/requests/model.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { dispatchStep } from '../src/dispatch/run.ts'
import { refreshSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import { writeRequest } from '../src/requests/store.ts'
import { paths, writeJson } from '../src/store.ts'
import { writeHeartbeat } from '../src/team/heartbeat.ts'
import type { Exec } from '../src/adapters/github/board-writer.ts'
import { dispatchPorts } from './fake-ports.ts'
import type { MemberState } from '../src/team/types.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'

const config = { ...base, dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [] } }
const REQUEST = 'r-20261008-060000-aaaa'
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
const minutesAgo = (minutes: number): string => at(-minutes).toISOString()
const mark = (waitsFor: string | undefined, extra: Partial<Standby> = {}): Standby => ({ name: 'SWE1', reason: `waits for ${waitsFor}`, since: minutesAgo(60), by: 'TechLead', ...(waitsFor === undefined ? {} : { waitsFor }), ...extra })
const filed = (issueRef: string | null = 'app#7'): OwnerRequest => {
  const made = parseNewRequest({ title: 'Which mock?', context: 'Two layouts.', options: [{ key: 'a', text: 'Wide' }, { key: 'b', text: 'Narrow' }], ...(issueRef === null ? {} : { issue: issueRef }) }, 'SWE1', at(-600), REQUEST)
  if (!made.ok) throw new Error(made.message)
  return made.value
}
const doing = (number: number, overrides: Parameters<typeof issue>[1] = {}) => issue(number, { status: 'In Progress', assignee: 'SWE1', ...overrides })
const next = (number: number, overrides: Parameters<typeof issue>[1] = {}) => issue(number, { status: 'Next', ...overrides })
const idle: MemberState = { name: 'SWE1', state: 'idle', since: minutesAgo(30) }

describe('the reference a standby reason waits for', () => {
  it('reads only the form `waits for <ref>`: a request id, or an issue or a pull request as repo#n, with or without the owner or the repository', () => {
    assert.equal(waitRefOf(`waits for ${REQUEST}`, config), REQUEST)
    assert.equal(waitRefOf('waits for app#42', config), 'app#42')
    assert.equal(waitRefOf('Waits for example-org/app-mobile#42', config), 'app-mobile#42')
    assert.equal(waitRefOf('  waits for #42  ', config), 'app#42')
  })

  it('takes any other reason for no wait: a role, a budget, a sentence, or a reference that is not one', () => {
    for (const reason of ['ready work ran out', 'waits for the budget', 'waits for app#42 and app#43', 'waits for #0', 'waits for r-2026-aaaa', 'is waiting for app#42', 'waits for app#42 to merge', 'waits for ']) {
      assert.equal(waitRefOf(reason, config), null, reason)
    }
  })
})

describe('what a wait is over', () => {
  it('is over for a request that is answered or closed, and not for one that is open or not known', () => {
    assert.equal(isWaitOver(REQUEST, null, [filed()]), false)
    assert.equal(isWaitOver(REQUEST, null, [answer(filed(), { choice: 'b', text: 'Narrow' }, at(-5), 'owner', 'owner')]), true)
    assert.equal(isWaitOver(REQUEST, null, [close(filed(), '', at(-5))]), true)
    assert.equal(isWaitOver(REQUEST, null, []), false)
  })

  it('is over for an issue that is closed and a pull request that is merged or closed, and not for one that is open or not on the board', () => {
    const board = snapshot([issue(5, { state: 'CLOSED' }), issue(6), pr(7, { state: 'MERGED' }), pr(8, { state: 'OPEN' }), pr(9, { state: 'CLOSED' })])
    assert.deepEqual(['app#5', 'app#6', 'app#7', 'app#8', 'app#9', 'app#10'].map((ref) => isWaitOver(ref, board, [])), [true, false, true, false, true, false])
    assert.equal(isWaitOver('app#5', null, []), false)
  })
})

describe('a standby that waits for a reference', () => {
  it('stays while the member gets an item, where a plain standby ends', () => {
    const board = snapshot([doing(1), next(2, { assignee: 'SWE1' })])
    assert.equal(viewStandby([mark('app#9')], board, config, NOW).active.length, 1)
    assert.deepEqual(viewStandby([mark(undefined, { reason: 'ready work ran out' })], board, config, NOW).ended.map((one) => one.why), ['item'])
  })

  it('ends when what it waits for is answered, closed or merged, and says so, and the refresh drops the mark', () => {
    const board = snapshot([pr(9, { state: 'MERGED' })])
    assert.deepEqual(viewStandby([mark('app#9')], board, config, NOW).ended.map((one) => one.why), ['wait'])
    assert.deepEqual(viewStandby([mark(REQUEST)], null, config, NOW, new Map(), [answer(filed(), { choice: 'a', text: 'Wide' }, at(-1), 'owner', 'owner')]).ended.map((one) => one.why), ['wait'])
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-waits-')))
    standbyCommand(p.memberStandby, config, { name: 'SWE1', off: false, reason: 'waits for app#9', until: undefined, caller: '' }, NOW)
    pruneStandby(p.memberStandby, snapshot([pr(9, { state: 'OPEN' })]), config, NOW)
    assert.equal(readStandby(p.memberStandby)[0]?.waitsFor, 'app#9')
    pruneStandby(p.memberStandby, board, config, NOW)
    assert.deepEqual(readStandby(p.memberStandby), [])
  })

  it('is dropped by a refresh of the board when the request it waits for is answered', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-waits-refresh-')))
    writeJson(p.memberStandby, [mark(REQUEST)])
    writeRequest(p, filed())
    const source = { fetchSnapshot: (now: Date) => ({ fetchedAt: now.toISOString(), items: [], openIssues: [] }), statusEvents: () => new Map() }
    refreshSnapshot(p, config, NOW, source)
    assert.equal(readStandby(p.memberStandby).length, 1)
    writeRequest(p, answer(filed(), { choice: 'b', text: 'Narrow' }, at(-5), 'owner', 'owner'))
    refreshSnapshot(p, config, NOW, source)
    assert.deepEqual(readStandby(p.memberStandby), [])
  })

  it('still ends at --until', () => {
    assert.deepEqual(viewStandby([mark('app#9', { until: minutesAgo(1) })], snapshot([]), config, NOW).ended.map((one) => one.why), ['until'])
  })

  it('is recorded by the command from the reason, never from a hold, and is told when it ends', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-waits-')))
    const set = (reason: string, extra: object = {}) => standbyCommand(p.memberStandby, config, { name: 'SWE1', off: false, reason, until: undefined, caller: '', ...extra }, NOW)
    assert.match(set('waits for app#9'), /it ends when app#9 is answered, closed or merged/)
    assert.equal(readStandby(p.memberStandby)[0]?.waitsFor, 'app#9')
    set('waits for the budget')
    assert.equal(readStandby(p.memberStandby)[0]?.waitsFor, undefined)
    set('waits for app#9', { isBudgetHold: true })
    assert.equal(readStandby(p.memberStandby)[0]?.waitsFor, undefined)
  })
})

describe('the issues a member waits for', () => {
  it('are the issue, the issue a pull request closes, or the issue a request names', () => {
    assert.deepEqual([...waitedIssues('app#5', snapshot([doing(5)]), [])], ['app#5'])
    assert.deepEqual([...waitedIssues('app#9', snapshot([pr(9, { state: 'OPEN', closes: 'app#5' })]), [])].toSorted(), ['app#5', 'app#9'])
    assert.deepEqual([...waitedIssues(REQUEST, null, [filed('app#7')])], ['app#7'])
    assert.deepEqual([...waitedIssues(REQUEST, null, [filed(null)])], [])
  })

  it('are, for a request about no issue, the member\'s own In Progress issues; and none for a member that waits for nothing', () => {
    const board = snapshot([doing(1), doing(2, { assignee: 'SWE2' }), next(3)])
    assert.deepEqual([...waitedByMember([mark(REQUEST)], board, config, 'SWE1', NOW, [filed(null)])], ['app#1'])
    assert.deepEqual([...waitedByMember([mark(REQUEST)], board, config, 'SWE2', NOW, [filed(null)])], [])
    assert.deepEqual([...waitedByMember([mark(undefined, { reason: 'ready work ran out' })], board, config, 'SWE1', NOW)], [])
  })
})

describe('the dispatch to a member that waits', () => {
  it('hands it another ready issue and does not nudge it for the one it waits for', () => {
    const board = snapshot([doing(5), next(11)])
    assert.equal(decideAction(board, idle, [], config, NOW).kind, 'nudge')
    const waited = waitedByMember([mark('app#5')], board, config, 'SWE1', NOW)
    const action = decideAction(board, idle, [], config, NOW, undefined, {}, waited)
    assert.equal(action.kind === 'dispatch' ? action.item.number : null, 11)
  })

  it('never hands it the issue it waits for, and still nudges it on an In Progress issue it does not wait for', () => {
    const waited = waitedByMember([mark('app#11')], snapshot([next(11), next(12)]), config, 'SWE1', NOW)
    const handed = decideAction(snapshot([next(11), next(12)]), idle, [], config, NOW, undefined, {}, waited)
    assert.equal(handed.kind === 'dispatch' ? handed.item.number : null, 12)
    const board = snapshot([doing(5), doing(6), next(11)])
    const other = decideAction(board, idle, [], config, NOW, undefined, {}, waitedByMember([mark('app#5')], board, config, 'SWE1', NOW))
    assert.equal(other.kind === 'nudge' ? other.item.number : null, 6)
  })

  it('is not counted twice: the issue it waits for is not a second In Progress item, and no T-READY-WAITS asks the lead while the dispatch runs', () => {
    const board = snapshot([doing(5), doing(11), next(12)])
    const run = (standby: readonly Standby[], cfg = config) => lintAll({ snapshot: board, members: [{ name: 'SWE1', state: 'idle', since: minutesAgo(60), sessions: 1 } as never], acks: [], config: cfg, now: NOW, standby }).active
    assert.equal(run([mark('app#5')]).some((one) => one.rule === 'B-DOING-MANY'), false)
    assert.equal(run([mark(undefined, { reason: 'ready work ran out' })]).some((one) => one.rule === 'B-DOING-MANY'), true)
    assert.equal(run([mark('app#5')]).some((one) => one.rule === 'T-READY-WAITS'), false)
    assert.equal(run([mark('app#5')], { ...config, dispatch: { ...config.dispatch, enabled: false } }).some((one) => one.rule === 'T-READY-WAITS'), true)
    const free = lintAll({ snapshot: snapshot([next(12)]), members: [{ name: 'SWE1', state: 'idle', since: minutesAgo(60), sessions: 1 } as never], acks: [], config, now: NOW, standby: [mark(undefined, { reason: 'ready work ran out' })] }).active
    assert.equal(free.some((one) => one.rule === 'T-READY-WAITS'), true, 'a standby that waits for nothing is still told')
  })
})

describe('the dispatch step for a member that waits', () => {
  const stepWith = (standby: readonly Standby[]): string => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-waits-run-')))
    writeHeartbeat(p, { sessionId: 'session-SWE1', name: 'SWE1', pid: null }, 'idle', at(-40))
    saveSnapshot(p, snapshot([doing(5, { title: 'Ongoing job' }), next(11)]))
    writeJson(p.memberStandby, standby)
    const exec: Exec = () => undefined
    return dispatchStep(p, config, 'SWE1', NOW, dispatchPorts(config, exec, () => null))?.message ?? ''
  }

  it('hands the next work to a member whose standby waits for its own In Progress issue, and nudges one whose standby does not', () => {
    assert.match(stepWith([mark('app#5')]), /handed the next work to SWE1/)
    assert.match(stepWith([]), /Continue app#5 Ongoing job/)
    assert.match(stepWith([mark(undefined, { reason: 'ready work ran out' })]), /Continue app#5 Ongoing job/)
  })
})

describe('what a standby that waits leaves out of the count of In Progress items', () => {
  it('is the one issue it waits for when it is the member\'s own, and nothing else', () => {
    const board = snapshot([doing(5), doing(6), doing(7, { assignee: 'SWE2' })])
    assert.deepEqual([...leftOutOfCount([mark('app#5')], board, config, NOW)], ['app#5'])
    assert.deepEqual([...leftOutOfCount([mark('app#7')], board, config, NOW)], [], 'an issue of someone else is not left out')
    assert.deepEqual([...leftOutOfCount([mark('app#99')], board, config, NOW)], [])
    assert.deepEqual([...leftOutOfCount([mark(undefined, { reason: 'ready work ran out' })], board, config, NOW)], [])
  })

  it('is, for a request that names no issue, the member\'s In Progress issue only when it has exactly one: it is no way to keep several', () => {
    assert.deepEqual([...leftOutOfCount([mark(REQUEST)], snapshot([doing(5)]), config, NOW, [filed(null)])], ['app#5'])
    assert.deepEqual([...leftOutOfCount([mark(REQUEST)], snapshot([doing(5), doing(6)]), config, NOW, [filed(null)])], [])
  })

  it('does not stop B-DOING-MANY for the other items: a member that waits and holds two more still raises it', () => {
    const board = snapshot([doing(5), doing(6), doing(11)])
    const found = lintAll({ snapshot: board, members: [], acks: [], config, now: NOW, standby: [mark('app#5')] }).active.filter((one) => one.rule === 'B-DOING-MANY')
    assert.equal(found.length, 1)
    assert.match(found[0]?.message ?? '', /SWE1 holds 2 In Progress items: app#6 app#11/)
  })

  it('reads a pull request and the issue it closes, both In Progress for the member, as one wait: the issue is the one left out, and the pull request is no item', () => {
    const board = snapshot([doing(5), pr(9, { state: 'OPEN', status: 'In Progress', assignee: 'SWE1', closes: 'app#5' }), next(11)])
    assert.deepEqual([...leftOutOfCount([mark('app#9')], board, config, NOW)], ['app#5'])
    assert.equal(lintAll({ snapshot: board, members: [], acks: [], config, now: NOW, standby: [mark('app#9')] }).active.some((one) => one.rule === 'B-DOING-MANY'), false)
    const action = decideAction(board, idle, [], config, NOW, undefined, {}, waitedByMember([mark('app#9')], board, config, 'SWE1', NOW))
    assert.equal(action.kind === 'dispatch' ? action.item.number : null, 11)
  })
})
