import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alertsCommand } from '../src/alerts/command.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { otherTeamsCommand } from '../src/otherteams/command.ts'
import { MACHINE_KEPT_MS, parseMachineFindings, pullMachines } from '../src/otherteams/machines.ts'
import type { RemoteRun } from '../src/ports/index.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { paths } from '../src/store.ts'
import { config as base, NOW, snapshot } from './helpers.ts'
import { fakePorts } from './fake-ports.ts'

const minutes = (count: number): Date => new Date(NOW.getTime() + count * 60_000)
const signal = (name: string, since: number): SessionSignal => ({ sessionId: `sess-${name}`, name, state: 'idle', since: minutes(since).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
const sessionsOf = (signals: readonly SessionSignal[]) => ({ find: () => ({ name: null, pid: null }), signals: () => signals })
const leadConfig = (): Config => parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], otherTeams: { enabled: true, machines: { far: { ssh: 'far-host', command: ['env', 'SCRUM_STATE_DIR=/state/team', 'scrum'] } } } }) as Config
const finding = { team: 'epic-1', rule: 'T-IDLE', key: 'T-IDLE:Bob', subject: 'Bob', severity: 'high', message: 'Bob has been idle for 600 minutes', fix: 'Assign work' }
const answering = (output: string, isOk = true) => {
  const asked: { destination: string; command: readonly string[] }[] = []
  const remote = { run: (destination: string, command: readonly string[]): RemoteRun => (asked.push({ destination, command }), { isOk, output }) }
  return { asked, ports: fakePorts({ remote }) }
}
const lead = () => paths(mkdtempSync(join(tmpdir(), 'scrum-other-machines-')))
const lint = (p: ReturnType<typeof paths>, now: Date) => lintAll(loadContext(p, leadConfig(), now, sessionsOf([]))).active

describe('the lead reads the findings of the teams on another machine', () => {
  it('asks the machine over ssh with the command its setting names, and shows what it says with the machine and the team', () => {
    const p = lead()
    const { asked, ports } = answering(JSON.stringify([finding]))
    assert.deepEqual(pullMachines(p, leadConfig(), NOW, ports), [])
    assert.deepEqual(asked, [{ destination: 'far-host', command: ['env', 'SCRUM_STATE_DIR=/state/team', 'scrum', 'other-teams'] }])
    const shown = lint(p, minutes(1)).filter((one) => one.rule === 'T-IDLE')
    assert.equal(shown.length, 1)
    assert.match(shown[0]?.message ?? '', /^\[far:epic-1\] Bob has been idle for 600 minutes/)
    assert.equal(shown[0]?.severity, 'high')
  })

  it('reports a machine that was never asked, and one that cannot be reached, and keeps its last answer for a while', () => {
    const p = lead()
    assert.match(lint(p, NOW).find((one) => one.rule === 'M-MACHINE-UNREAD')?.message ?? '', /machine far are not read: they were never asked/)
    pullMachines(p, leadConfig(), NOW, answering(JSON.stringify([finding])).ports)
    const lines = pullMachines(p, leadConfig(), minutes(5), answering('ssh: connect to host far-host: Connection timed out', false).ports)
    assert.match(lines[0] ?? '', /^far: its teams could not be read: ssh: connect to host/)
    const active = lint(p, minutes(6))
    assert.equal(active.some((one) => one.rule === 'T-IDLE'), true, 'the last answer is still shown')
    assert.match(active.find((one) => one.rule === 'M-MACHINE-UNREAD')?.message ?? '', /Connection timed out/)
  })

  it('stops showing an answer that is too old, and says that the machine is not read', () => {
    const p = lead()
    pullMachines(p, leadConfig(), NOW, answering(JSON.stringify([finding])).ports)
    const active = lint(p, new Date(NOW.getTime() + MACHINE_KEPT_MS + 60_000))
    assert.equal(active.some((one) => one.rule === 'T-IDLE'), false)
    assert.match(active.find((one) => one.rule === 'M-MACHINE-UNREAD')?.message ?? '', /too old to show/)
  })

  it('takes nothing from a machine whose answer is not a list of sound findings', () => {
    for (const text of ['not json', '{}', JSON.stringify([{ ...finding, severity: 'low' }]), JSON.stringify([{ ...finding, rule: 'lower-case' }]), JSON.stringify([finding, 3])]) assert.equal(parseMachineFindings(text), null, text)
    const p = lead()
    assert.match(pullMachines(p, leadConfig(), NOW, answering('{}').ports)[0] ?? '', /not a list of findings/)
  })

  it('keeps each text of an answer to one plain line', () => {
    const [one] = parseMachineFindings(JSON.stringify([{ ...finding, message: `first\nsecond\u0007${'x'.repeat(900)}` }])) ?? []
    assert.equal(/[\u0000-\u001f]/.test(one?.message ?? ''), false)
    assert.equal((one?.message ?? '').length <= 500, true)
  })

  it('does not ask a machine unless the lead reads other teams', () => {
    const off = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config
    const { asked, ports } = answering('[]')
    assert.deepEqual(pullMachines(lead(), off, NOW, ports), [])
    assert.deepEqual(asked, [])
  })

  it('is asked by `scrum alerts`, which also prints the machine that cannot be read', () => {
    const p = lead()
    const { asked, ports } = answering('Permission denied', false)
    assert.match(alertsCommand(p, leadConfig(), NOW, ports), /far: its teams could not be read: Permission denied/)
    assert.equal(asked.length, 1)
  })
})

describe('scrum other-teams', () => {
  it('prints the high and medium findings of the teams beside this folder, this team too, and writes nothing there', () => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-other-teams-cmd-'))
    for (const name of ['team-a', 'team-b']) {
      mkdirSync(join(root, name), { recursive: true })
      writeFileSync(join(root, name, 'config.json'), JSON.stringify({ ...base, techlead: 'Worker', members: ['Bob'] }))
      saveSnapshot(paths(join(root, name)), { ...snapshot([]), fetchedAt: NOW.toISOString() })
    }
    const before = readdirSync(root, { recursive: true }).toSorted()
    const printed = JSON.parse(otherTeamsCommand(paths(join(root, 'team-a')), leadConfig(), NOW, sessionsOf([signal('Bob', -600)]))) as { team: string; rule: string; severity: string }[]
    assert.deepEqual(printed.filter((one) => one.rule === 'T-IDLE').map((one) => one.team).toSorted(), ['team-a', 'team-b'])
    assert.equal(printed.every((one) => one.severity !== 'low'), true)
    assert.deepEqual(readdirSync(root, { recursive: true }).toSorted(), before)
    assert.notEqual(parseMachineFindings(JSON.stringify(printed)), null, 'what it prints is what the lead accepts')
  })
})
