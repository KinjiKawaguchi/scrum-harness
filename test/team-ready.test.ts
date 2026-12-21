import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Snapshot } from '../src/board/types.ts'
import { teamCommand } from '../src/cli-commands.ts'
import { lintAll } from '../src/findings/lint.ts'
import type { Standby } from '../src/members/standby.ts'
import { lintReadyWaits, READY_IDLE_MINUTES } from '../src/team/ready.ts'
import { EVERY_ISSUE } from '../src/tickets/scope.ts'
import type { MemberState } from '../src/team/types.ts'
import { paths, writeJson } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const config = { ...base, members: ['SWE1', 'SWE2'] }
const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const member = (name: string, state: MemberState['state'], sinceMinutesAgo: number): MemberState => ({ name, state, since: minutesAgo(sinceMinutesAgo) })
const standbyOf = (name: string, reason = "pacing the week's usage"): Standby => ({ name, reason, since: minutesAgo(90), by: 'TechLead' })
const next = (number: number, extra: Parameters<typeof issue>[1] = {}) => issue(number, { status: 'Next', ...extra })
const lint = (members: readonly MemberState[], items: Parameters<typeof snapshot>[0], standby: readonly Standby[] = [], skip: readonly string[] = []) =>
  lintReadyWaits(members, standby, snapshot(items), config, EVERY_ISSUE, NOW, new Set(skip))

describe('T-READY-WAITS: a member idles while ready work waits', () => {
  it('names the member, how long, and the ready issues in the board\'s order, the highest priority first', () => {
    const [finding, ...rest] = lint([member('SWE1', 'idle', 45)], [next(5, { priority: 'low' }), next(6, { priority: 'highest' }), next(7, { priority: 'high' }), next(8)])
    assert.equal(rest.length, 0)
    assert.deepEqual([finding?.rule, finding?.severity, finding?.subject, finding?.minutes], ['T-READY-WAITS', 'medium', 'SWE1', 45])
    assert.equal(finding?.message, 'SWE1 has been idle for 45 minutes while 4 ready issues wait: app#6 [highest], app#7 [high], app#5 [low], app#8')
    assert.match(finding?.fix ?? '', /Assign one with SendMessage/)
    assert.doesNotMatch(finding?.fix ?? '', /standby .* --off/)
  })

  it('shows the standby reason next to the ready work, so that a member kept idle for the budget is a stated choice and not a silence', () => {
    const [finding] = lint([member('SWE1', 'idle', 61)], [next(5, { priority: 'high' })], [standbyOf('SWE1')])
    assert.equal(finding?.message, "SWE1 has been on standby (pacing the week's usage) and idle for 61 minutes while 1 ready issue waits: app#5 [high]")
    assert.match(finding?.fix ?? '', /member standby SWE1 --off/)
  })

  it('names five issues and counts the rest', () => {
    const [finding] = lint([member('SWE1', 'idle', 40)], Array.from({ length: 8 }, (_, index) => next(index + 1)))
    assert.match(finding?.message ?? '', /8 ready issues wait: app#1, app#2, app#3, app#4, app#5 and 3 more$/)
  })

  it('is raised at the thirty minutes and not before, and only for an idle member', () => {
    assert.equal(lint([member('SWE1', 'idle', READY_IDLE_MINUTES - 1)], [next(5)]).length, 0)
    assert.equal(lint([member('SWE1', 'idle', READY_IDLE_MINUTES)], [next(5)]).length, 1)
    for (const state of ['busy', 'waiting', 'unknown'] as const) assert.equal(lint([member('SWE1', state, 90)], [next(5)]).length, 0, state)
    assert.equal(lint([{ name: 'SWE1', state: 'idle', since: null }], [next(5)]).length, 0)
  })

  it('counts only what the dispatch would hand to that member', () => {
    const items = [
      next(1, { assignee: 'SWE2' }),
      next(2, { reason: 'Needs decision' }),
      next(3, { state: 'CLOSED' }),
      next(4, { priority: 'deferred' }),
      next(6, { title: 'release/12 cut' }),
      next(7, { subIssues: 3 }),
      issue(8, { status: 'Backlog' }),
      issue(9, { status: 'In Progress' }),
      issue(10, { status: 'Release' }),
      next(11, { repo: 'example-org/app-mobile' }),
      next(12, { author: 'external-dev' }),
    ]
    assert.deepEqual(lint([member('SWE1', 'idle', 60)], items), [])
    const ready = lint([member('SWE1', 'idle', 60)], [...items, next(20), next(21, { assignee: 'SWE1' }), issue(22, { status: 'Backlog', assignee: 'SWE1' })])
    assert.match(ready[0]?.message ?? '', /3 ready issues wait: app#21, app#22, app#20$/)
  })

  it('is no finding when no work is ready, or the board has not been read', () => {
    assert.deepEqual(lint([member('SWE1', 'idle', 60)], []), [])
    assert.deepEqual(lintReadyWaits([member('SWE1', 'idle', 60)], [], null, config, EVERY_ISSUE, NOW, new Set()), [])
  })

  it('leaves the members it is told to leave', () => {
    assert.deepEqual(lint([member('SWE1', 'idle', 60), member('SWE2', 'idle', 60)], [next(5)], [], ['SWE1']).map((finding) => finding.subject), ['SWE2'])
  })
})

describe('T-READY-WAITS next to the other findings', () => {
  const context = (members: readonly MemberState[], extra: object = {}) =>
    ({ snapshot: snapshot([next(5, { priority: 'high' })]) as Snapshot, members, acks: [], config, now: NOW, ...extra }) as unknown as Parameters<typeof lintAll>[0]
  const rules = (ctx: Parameters<typeof lintAll>[0]) => lintAll(ctx).active.map((finding) => `${finding.rule}:${finding.subject}`)

  it('is the finding of a member on standby, whose idleness is not otherwise reported, and the reason is in it', () => {
    const found = lintAll(context([member('SWE1', 'idle', 90)], { standby: [standbyOf('SWE1', 'review order: SWE2 first')] })).active
    assert.deepEqual(found.map((finding) => finding.rule), ['T-READY-WAITS'])
    assert.match(found[0]?.message ?? '', /on standby \(review order: SWE2 first\)/)
  })

  it('is not raised in addition to T-IDLE, which names the member already', () => {
    assert.deepEqual(rules(context([member('SWE1', 'idle', 90)])), ['T-IDLE:SWE1'])
  })

  it('is raised for a member whose T-IDLE is acknowledged', () => {
    const ack = { rule: 'T-IDLE', subject: 'SWE1', until: new Date(NOW.getTime() + 3_600_000).toISOString(), reason: `Waiting for ${config.ownerLabel}'s answer`, at: NOW.toISOString() }
    assert.deepEqual(rules(context([member('SWE1', 'idle', 90)], { acks: [ack] })), ['T-READY-WAITS:SWE1'])
  })

  it('is not raised for a member that is stuck on an error, or while the weekly budget is used and the harness holds new work back on purpose', () => {
    const error = { name: 'SWE1', error: 'rate_limit', text: 'Limit', at: NOW.toISOString(), count: 1, isLast: true }
    assert.deepEqual(rules(context([member('SWE1', 'idle', 90)], { turnErrors: [error], standby: [standbyOf('SWE1')] })), ['M-API-ERROR:SWE1'])
    const budget = { weekStart: '2026-10-05', team: { spentUsd: 120, capUsd: 100, state: 'over' }, org: { spentUsd: 120, state: 'ok' } }
    assert.deepEqual(rules(context([member('SWE1', 'idle', 90)], { budget, standby: [standbyOf('SWE1')] })).filter((rule) => rule.startsWith('T-')), [])
  })

  it('is not raised for a member whose window shows that it is stuck (M-STUCK)', () => {
    const stuck = { SWE1: { kind: 'error', since: minutesAgo(30), seen: 'Selected model is at capacity.', isReported: true } }
    assert.deepEqual(rules(context([member('SWE1', 'idle', 90)], { stuck, standby: [standbyOf('SWE1')] })), ['M-STUCK:SWE1'])
  })

  it('is not raised after the standby has ended: the member is then reported as idle', () => {
    const ended = { ...standbyOf('SWE1'), until: minutesAgo(5) }
    assert.deepEqual(rules(context([member('SWE1', 'idle', 90)], { standby: [ended] })), ['T-IDLE:SWE1'])
  })
})

describe('scrum team', () => {
  it('names a member that idles with ready work under the table, with the work and the standby reason', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-team-ready-')))
    saveSnapshot(p, snapshot([next(5, { priority: 'high' })]))
    writeJson(p.memberStandby, [{ ...standbyOf('SWE1', 'review order'), until: new Date(Date.now() + 3_600_000).toISOString() }])
    const signal = { sessionId: 's1', name: 'SWE1', state: 'idle' as const, since: new Date(Date.now() - 50 * 60_000).toISOString(), updatedAt: new Date().toISOString(), isAlive: true, nameSince: null }
    const text = teamCommand(p, config, { ...fakePorts().sessions, signals: () => [signal] })
    assert.ok(text.split('\n').some((line) => /^SWE1\tidle 5\d min$/.test(line)))
    assert.match(text, /\nSWE1 has been on standby \(review order\) and idle for 5\d minutes while 1 ready issue waits: app#5 \[high\]$/)
  })
})
