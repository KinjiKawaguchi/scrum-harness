import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Exec } from '../src/adapters/github/board-writer.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Config } from '../src/config.ts'
import { lintAll } from '../src/findings/lint.ts'
import { dispatchStep } from '../src/dispatch/run.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch } from '../src/members/config.ts'
import { continueIdle } from '../src/members/continue.ts'
import type { WatchdogDeps } from '../src/members/lifecycle.ts'
import { isOnHold, isOnStandby, readStandby, standbyCommand, standbyNote, viewStandby, type Standby } from '../src/members/standby.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import { writeHeartbeat } from '../src/team/heartbeat.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { dispatchPorts, fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const minutesAfter = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
const hold = (until?: Date): Standby => ({ name: 'CodexA', reason: "pacing the week's usage", since: minutesAfter(-30).toISOString(), by: 'TechLead', isBudgetHold: true, ...(until === undefined ? {} : { until: until.toISOString() }) })
const plain: Standby = { name: 'CodexA', reason: 'waiting for review order', since: minutesAfter(-30).toISOString(), by: 'TechLead' }
const config: Config = { ...base, techlead: 'TechLead', members: ['CodexA'], launch: parseLaunch({ tmuxSession: 'team', members: { CodexA: { dir: tmpdir(), product: 'codex', continuation: { text: 'Continue your current item.', afterMinutes: 10 } } } }) }
const working = snapshot([issue(7, { status: base.statuses.doing, assignee: 'CodexA' })])

describe('a standby that is a budget hold', () => {
  it('holds while the member has an item In Progress, which ends a plain standby', () => {
    assert.equal(isOnStandby([plain], working, config, 'CodexA', NOW), false)
    assert.equal(isOnStandby([hold()], working, config, 'CodexA', NOW), true)
    assert.equal(isOnHold([hold()], working, config, 'CodexA', NOW), true)
    assert.equal(isOnHold([plain], snapshot([]), config, 'CodexA', NOW), false)
  })

  it('also holds for an item in Next, and ends at its time, after which a plain standby\'s rule applies', () => {
    const next = snapshot([issue(8, { status: base.statuses.next, assignee: 'CodexA' })])
    assert.equal(isOnHold([hold(minutesAfter(60))], next, config, 'CodexA', NOW), true)
    const later = viewStandby([hold(minutesAfter(60))], next, config, minutesAfter(61))
    assert.deepEqual([later.active.length, later.ended.map((one) => one.why)], [0, ['until']])
  })

  it('is made with --budget, says so, and is a plain standby without it', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'scrum-hold-')), 'standby.json')
    const request = { name: 'CodexA', off: false, reason: "pacing the week's usage", until: '4h', caller: 'TechLead' }
    const text = standbyCommand(path, config, { ...request, isBudgetHold: true }, NOW)
    assert.match(text, /^CodexA: on a budget hold until 2026-10-08T10:00:00\.000Z \(pacing the week's usage\); it holds while the member has an item In Progress, and ends at that time or with .* member standby CodexA --off$/)
    assert.equal(readStandby(path)[0]?.isBudgetHold, true)
    assert.match(standbyCommand(path, config, request, NOW), /^CodexA: on standby until .*; it ends when the member gets an item/)
    assert.equal(readStandby(path)[0]?.isBudgetHold, undefined)
  })

  it('is asked for by the flag --budget of scrum member standby, and not by its absence', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-hold-cmd-')))
    const deps: WatchdogDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [] }
    const saved = process.env.SCRUM_NAME
    delete process.env.SCRUM_NAME
    try {
      memberCommand(config, fakePorts(), ['standby', 'CodexA'], { reason: 'budget', budget: true }, deps)
      assert.equal(readStandby(p.memberStandby)[0]?.isBudgetHold, true)
      memberCommand(config, fakePorts(), ['standby', 'CodexA'], { reason: 'review order' }, deps)
      assert.equal(readStandby(p.memberStandby)[0]?.isBudgetHold, undefined)
    } finally {
      if (saved !== undefined) process.env.SCRUM_NAME = saved
    }
  })

  it('is shown in the member list as a budget hold, with its end time', () => {
    assert.equal(standbyNote(hold(minutesAfter(240))), " [budget hold since 2026-10-08T05:30Z until 2026-10-08T10:00Z: pacing the week's usage]")
    assert.equal(standbyNote(plain), ' [standby since 2026-10-08T05:30Z: waiting for review order]')
  })
})

describe('a member on a budget hold with an item In Progress', () => {
  let p: Paths
  let said: string[]
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-hold-state-')))
    said = []
    saveSnapshot(p, working)
  })

  const idleSince = (minutes: number): SessionSignal => ({ sessionId: 's-CodexA', name: 'CodexA', state: 'idle', since: minutesAfter(-minutes).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
  const tell = (at: Date, idleMinutes: number): readonly string[] => {
    const ports = fakePorts({ members: { windows: () => ['CodexA'], start: () => undefined, stop: () => undefined, screen: () => null, say: (_s: string, _n: string, text: string) => void said.push(text), press: () => undefined } })
    const signals = [{ ...idleSince(idleMinutes), since: new Date(at.getTime() - idleMinutes * 60_000).toISOString() }]
    const deps: WatchdogDeps = { startFailuresPath: p.startFailures, paths: p, now: () => at, sleep: () => undefined, signals: () => signals }
    return continueIdle(config, ports, deps)
  }

  it('is given no continuation text for an hour, and is given one again after the hold ends', () => {
    writeJson(p.memberStandby, [hold(minutesAfter(60))])
    for (const minutes of [10, 20, 30, 40, 50, 59]) assert.deepEqual(tell(minutesAfter(minutes), 15), [], `at ${minutes} minutes`)
    assert.deepEqual(said, [])
    assert.equal(tell(minutesAfter(61), 15).length, 1)
    assert.deepEqual(said, ['Continue your current item.'])
  })

  it('is given the text as before when its standby is a plain one, which the item ended', () => {
    writeJson(p.memberStandby, [plain])
    assert.equal(tell(NOW, 15).length, 1)
  })

  it('is neither handed work nor nudged while the hold lasts, and is nudged again after it', () => {
    const enabled = { ...config, members: ['CodexA'], dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [] } }
    writeHeartbeat(p, { sessionId: 'session-CodexA', name: 'CodexA', pid: null }, 'idle', minutesAfter(-40))
    saveSnapshot(p, snapshot([issue(7, { status: base.statuses.doing, assignee: 'CodexA', title: 'Ongoing job' }), issue(11, { status: 'Next' })]))
    const exec: Exec = () => undefined
    writeJson(p.memberStandby, [hold(minutesAfter(60))])
    assert.equal(dispatchStep(p, enabled, 'CodexA', NOW, dispatchPorts(enabled, exec, () => null)), null)
    assert.match(dispatchStep(p, enabled, 'CodexA', minutesAfter(61), dispatchPorts(enabled, exec, () => null))?.message ?? '', /Continue app#7 Ongoing job/)
  })
})

describe('a hold for a wait', () => {
  const wait = (until?: Date): Standby => ({ name: 'CodexA', reason: 'waits for a commit signature', since: minutesAfter(-30).toISOString(), by: 'TechLead', isWaitHold: true, ...(until === undefined ? {} : { until: until.toISOString() }) })
  const idleMembers = [{ name: 'CodexA', state: 'idle', since: minutesAfter(-60).toISOString(), sessions: 1 }] as never
  const idleRules = (standby: readonly Standby[], now: Date) => lintAll({ snapshot: working, members: idleMembers, acks: [], config, now, standby }).active.filter((finding) => finding.rule === 'T-IDLE')

  it('raises no T-IDLE while the member holds an item In Progress, until the hold runs out, and then raises it again', () => {
    assert.equal(idleRules([wait(minutesAfter(60))], NOW).length, 0)
    assert.equal(idleRules([wait(minutesAfter(60))], minutesAfter(59)).length, 0)
    assert.equal(idleRules([wait(minutesAfter(60))], minutesAfter(61)).length, 1)
  })

  it('raises T-IDLE for the same member on a plain standby that has an item In Progress, and again when the hold is lifted', () => {
    assert.equal(idleRules([plain], NOW).length, 1)
    assert.equal(idleRules([], NOW).length, 1)
  })

  it('is a hold: nothing is handed to the member, and an answer to a request it filed does not end it', () => {
    assert.equal(isOnHold([wait(minutesAfter(60))], working, config, 'CodexA', NOW), true)
    assert.deepEqual(viewStandby([wait(minutesAfter(60))], working, config, NOW, new Map([['CodexA', minutesAfter(-1).toISOString()]])).ended, [])
  })

  it('is put by `scrum member standby --hold --until <time> --reason <text>`, and shown as a hold; without --until it is refused', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-wait-hold-')))
    const request = { name: 'CodexA', off: false, reason: 'waits for a commit signature', caller: '', isWaitHold: true } as const
    assert.match(standbyCommand(p.memberStandby, config, { ...request, until: undefined }, NOW), /^--hold needs --until/)
    assert.deepEqual(readStandby(p.memberStandby), [])
    const text = standbyCommand(p.memberStandby, config, { ...request, until: '2h' }, NOW)
    assert.match(text, /^CodexA: on a hold for a wait until .*\(waits for a commit signature\); it holds while the member has an item In Progress/)
    assert.equal(readStandby(p.memberStandby)[0]?.isWaitHold, true)
    assert.match(standbyNote(readStandby(p.memberStandby)[0]), /^ \[hold since .* until .*: waits for a commit signature\]$/)
  })
})
