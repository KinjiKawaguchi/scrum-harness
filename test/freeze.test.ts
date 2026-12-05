import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Exec } from '../src/adapters/github/board-writer.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Config } from '../src/config.ts'
import { dispatchStep } from '../src/dispatch/run.ts'
import { lintAll } from '../src/findings/lint.ts'
import { activeFreeze, freezeCommand, freezeLine, readFreeze, type Freeze } from '../src/freeze/freeze.ts'
import { paths, type Paths } from '../src/store.ts'
import { writeHeartbeat } from '../src/team/heartbeat.ts'
import { dispatchPorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const minutesAfter = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
const config: Config = { ...base, techlead: 'TechLead', members: ['SWE1'], dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [] } }
const freeze = (until?: Date): Freeze => ({ reason: 'the merge queue drains', since: minutesAfter(-30).toISOString(), by: 'TechLead', ...(until === undefined ? {} : { until: until.toISOString() }) })
const exec: Exec = () => undefined

let p: Paths
beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-freeze-')))
})

describe('the command of the freeze', () => {
  it('is set by the lead with a reason, shown by anyone, and lifted by the lead', () => {
    const set = freezeCommand(p.freeze, config, { off: false, reason: 'the merge queue drains', until: '4h', caller: 'TechLead' }, NOW)
    assert.match(set, /^Frozen: no new work \(the merge queue drains\), set by TechLead since 2026-10-08T06:00:00\.000Z, until 2026-10-08T10:00:00\.000Z\./)
    assert.equal(readFreeze(p.freeze)?.by, 'TechLead')
    assert.match(freezeCommand(p.freeze, config, { off: false, caller: 'SWE1' }, NOW), /^Frozen: no new work/)
    assert.equal(freezeCommand(p.freeze, config, { off: true, caller: 'TechLead' }, NOW), 'Freeze ended: members are handed work again')
    assert.equal(freezeCommand(p.freeze, config, { off: false, caller: 'SWE1' }, NOW), 'The team is not frozen')
  })

  it('is refused for a member, and needs a reason and a future end', () => {
    assert.match(freezeCommand(p.freeze, config, { off: false, reason: 'tired', caller: 'SWE1' }, NOW), /^only the lead \(TechLead\) freezes or unfreezes the team; this session is SWE1/)
    assert.match(freezeCommand(p.freeze, config, { off: true, caller: 'SWE1' }, NOW), /^only the lead/)
    assert.match(freezeCommand(p.freeze, config, { off: false, until: '4h', caller: 'TechLead' }, NOW), /^--reason is needed/)
    assert.match(freezeCommand(p.freeze, config, { off: false, reason: 'x', until: 'never', caller: 'TechLead' }, NOW), /^--until must be a time in the future/)
    assert.equal(readFreeze(p.freeze), null)
  })

  it('lasts until its time, or until it is lifted when it has none', () => {
    assert.equal(activeFreeze(freeze(minutesAfter(60)), NOW)?.reason, 'the merge queue drains')
    assert.equal(activeFreeze(freeze(minutesAfter(60)), minutesAfter(61)), null)
    assert.equal(activeFreeze(freeze(), minutesAfter(10_000))?.by, 'TechLead')
    assert.equal(activeFreeze(null, NOW), null)
    assert.match(freezeLine(freeze()), /until .* freeze --off$/)
  })
})

describe('what a freeze holds back', () => {
  const idle = [{ name: 'SWE1', state: 'idle' as const, since: minutesAfter(-120).toISOString() }]

  it('flags no idle member (T-IDLE) and no member that waits while work is ready, and flags them again when it ends', () => {
    const context = { snapshot: snapshot([issue(11, { status: 'Next' })]), members: idle, acks: [], config, now: NOW } as unknown as Parameters<typeof lintAll>[0]
    const rules = (value: Freeze | null): readonly string[] => lintAll({ ...context, freeze: value }).active.map((finding) => finding.rule)
    assert.ok(rules(null).includes('T-IDLE'))
    assert.deepEqual(rules(freeze()).filter((rule) => rule === 'T-IDLE' || rule === 'T-READY-WAITS'), [])
    assert.ok(rules(freeze(minutesAfter(-1))).includes('T-IDLE'))
  })

  it('hands no board item to an idle member, and does again after it', () => {
    writeHeartbeat(p, { sessionId: 'session-SWE1', name: 'SWE1', pid: null }, 'idle', minutesAfter(-20))
    saveSnapshot(p, snapshot([issue(11, { status: 'Next' })]))
    freezeCommand(p.freeze, config, { off: false, reason: 'the merge queue drains', until: '60m', caller: 'TechLead' }, NOW)
    assert.equal(dispatchStep(p, config, 'SWE1', NOW, dispatchPorts(config, exec)), null)
    assert.match(dispatchStep(p, config, 'SWE1', minutesAfter(61), dispatchPorts(config, exec))?.message ?? '', /handed the next work to SWE1/)
  })

  it('still nudges a member to move its own work forward', () => {
    writeHeartbeat(p, { sessionId: 'session-SWE1', name: 'SWE1', pid: null }, 'idle', minutesAfter(-40))
    saveSnapshot(p, snapshot([issue(240, { status: 'In Progress', assignee: 'SWE1', title: 'Ongoing job' }), issue(11, { status: 'Next' })]))
    freezeCommand(p.freeze, config, { off: false, reason: 'the merge queue drains', caller: 'TechLead' }, NOW)
    assert.match(dispatchStep(p, config, 'SWE1', NOW, dispatchPorts(config, exec, () => null))?.message ?? '', /Continue app#240 Ongoing job/)
  })
})
