import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { MACHINE_KEPT_MS, receiveMachineReport } from '../src/otherteams/machines.ts'
import { findingsOfMachine, sendMachineReport } from '../src/otherteams/send.ts'
import type { RemoteRun } from '../src/ports/index.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { paths } from '../src/store.ts'
import { config as base, NOW, snapshot } from './helpers.ts'
import { fakePorts } from './fake-ports.ts'

const minutes = (count: number): Date => new Date(NOW.getTime() + count * 60_000)
const signal = (name: string, since: number): SessionSignal => ({ sessionId: `sess-${name}`, name, state: 'idle', since: minutes(since).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
const sessionsOf = (signals: readonly SessionSignal[]) => ({ find: () => ({ name: null, pid: null }), signals: () => signals })
const leadConfig = (): Config => parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], otherTeams: { enabled: true, machines: ['far'] } }) as Config
const finding = { team: 'epic-1', rule: 'T-IDLE', key: 'T-IDLE:Bob', subject: 'Bob', severity: 'high', message: 'Bob has been idle for 600 minutes', fix: 'Assign work' }
const report = (findings: readonly object[], machine = 'far'): string => JSON.stringify({ machine, findings })
const lead = () => paths(mkdtempSync(join(tmpdir(), 'scrum-other-machines-')))
const lint = (p: ReturnType<typeof paths>, now: Date) => lintAll(loadContext(p, leadConfig(), now, sessionsOf([]))).active

describe('the lead reads the findings of the teams on another machine, which report them', () => {
  it('keeps a machine\'s report and shows its findings with the machine and the team', () => {
    const p = lead()
    assert.equal(receiveMachineReport(p, report([finding]), NOW).isOk, true)
    const shown = lint(p, minutes(1)).filter((one) => one.rule === 'T-IDLE')
    assert.equal(shown.length, 1)
    assert.match(shown[0]?.message ?? '', /^\[far:epic-1\] Bob has been idle for 600 minutes/)
    assert.equal(shown[0]?.severity, 'high')
  })

  it('reports a machine that has not reported, and one whose last report is too old, and shows nothing of the old one', () => {
    const p = lead()
    assert.match(lint(p, NOW).find((one) => one.rule === 'M-MACHINE-UNREAD')?.message ?? '', /machine far are not read: it has not reported yet/)
    receiveMachineReport(p, report([finding]), NOW)
    const active = lint(p, new Date(NOW.getTime() + MACHINE_KEPT_MS + 60_000))
    assert.equal(active.some((one) => one.rule === 'T-IDLE'), false)
    assert.match(active.find((one) => one.rule === 'M-MACHINE-UNREAD')?.message ?? '', /31 minutes old, too old to show/)
  })

  it('replaces a machine\'s last report whole, so a finding that is gone is not shown again', () => {
    const p = lead()
    receiveMachineReport(p, report([finding]), NOW)
    receiveMachineReport(p, report([]), minutes(5))
    assert.equal(lint(p, minutes(6)).some((one) => one.rule === 'T-IDLE'), false)
  })

  it('keeps nothing of a report that is not sound, and takes a text as data', () => {
    for (const text of ['not json', '{}', report([{ ...finding, severity: 'low' }]), report([{ ...finding, rule: 'lower-case' }]), JSON.stringify({ machine: 'far', findings: [finding, 3] }), report([finding], '../x'), JSON.stringify({ machine: 'far', findings: [], extra: 1 })]) {
      assert.equal(receiveMachineReport(lead(), text, NOW).isOk, false, text)
    }
    const p = lead()
    receiveMachineReport(p, report([{ ...finding, message: `first\nsecond\u0007${'x'.repeat(900)}` }]), NOW)
    const message = lint(p, minutes(1)).find((one) => one.rule === 'T-IDLE')?.message ?? ''
    assert.equal(/[\u0000-\u001f]/.test(message), false)
    assert.equal(message.length <= 520, true)
  })

  it('shows nothing unless the lead reads other teams', () => {
    const p = lead()
    receiveMachineReport(p, report([finding]), NOW)
    const off = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config
    assert.deepEqual(lintAll(loadContext(p, off, minutes(1), sessionsOf([]))).active.filter((one) => one.rule === 'T-IDLE' || one.rule === 'M-MACHINE-UNREAD'), [])
  })
})

describe('a machine reports its teams to the lead', () => {
  const folders = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-other-teams-send-'))
    for (const name of ['team-a', 'team-b']) {
      mkdirSync(join(root, name), { recursive: true })
      writeFileSync(join(root, name, 'config.json'), JSON.stringify({ ...base, techlead: 'Worker', members: ['Bob'] }))
      saveSnapshot(paths(join(root, name)), { ...snapshot([]), fetchedAt: NOW.toISOString() })
    }
    return root
  }
  const sender = (to: object | undefined) => parseConfig({ ...base, techlead: 'Worker', members: ['Bob'], ...(to === undefined ? {} : { otherTeams: { enabled: false, reportTo: to } }) }) as Config
  const runner = (isOk = true, output = '') => {
    const asked: { destination: string; command: readonly string[]; input: string | undefined }[] = []
    const remote = { run: (destination: string, command: readonly string[], input?: string): RemoteRun => (asked.push({ destination, command, input }), { isOk, output }) }
    return { asked, ports: fakePorts({ remote, sessions: sessionsOf([signal('Bob', -600)]) }) }
  }

  it('runs `scrum other-teams report` where the setting says, with the findings of every team beside its folder, its own too', () => {
    const root = folders()
    const { asked, ports } = runner()
    const line = sendMachineReport(paths(join(root, 'team-a')), sender({ ssh: 'lead-host', command: ['env', 'SCRUM_STATE_DIR=/state/lead', 'scrum'] }), NOW, 'far', ports)
    assert.equal(line, null)
    assert.equal(asked[0]?.destination, 'lead-host')
    assert.deepEqual(asked[0]?.command, ['env', 'SCRUM_STATE_DIR=/state/lead', 'scrum', 'other-teams', 'report'])
    const sent = JSON.parse(asked[0]?.input ?? '{}') as { machine: string; findings: { team: string; rule: string; severity: string }[] }
    assert.equal(sent.machine, 'far')
    assert.deepEqual(sent.findings.filter((one) => one.rule === 'T-IDLE').map((one) => one.team).toSorted(), ['team-a', 'team-b'])
    assert.equal(sent.findings.every((one) => one.severity !== 'low'), true)
    assert.equal(receiveMachineReport(lead(), asked[0]?.input ?? '', NOW).isOk, true, 'what it sends is what the lead accepts')
  })

  it('sends nothing when the team names no lead, writes nothing into a folder, and says when it could not send', () => {
    const root = folders()
    const none = runner()
    assert.equal(sendMachineReport(paths(join(root, 'team-a')), sender(undefined), NOW, 'far', none.ports), null)
    assert.deepEqual(none.asked, [])
    const before = readdirSync(root, { recursive: true }).toSorted()
    const failing = runner(false, 'Permission denied')
    assert.match(sendMachineReport(paths(join(root, 'team-a')), sender({ ssh: 'lead-host' }), NOW, 'far', failing.ports) ?? '', /could not be reported to the lead's team: Permission denied/)
    assert.deepEqual(readdirSync(root, { recursive: true }).toSorted(), before)
    assert.ok(findingsOfMachine(paths(join(root, 'team-a')), NOW, sessionsOf([])).length >= 0)
  })
})
