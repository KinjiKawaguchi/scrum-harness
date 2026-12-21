import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { ticketWorkerOf, type RemoteSessions } from '../src/agency-runtime/ticket-worker.ts'
import type { TeamView } from '../src/agency-runtime/types.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { parseRemoteReport, readRemoteReports, receiveRemoteReport, saveRemoteReport, type RemoteReport, type RemoteSession } from '../src/tickets/remote-report.ts'
import { paths, type Paths } from '../src/store.ts'
import { board, config } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const session = (number: number, state: RemoteSession['state'], since: string | null = iso(5)): RemoteSession => ({ name: `app-${number}`, ticket: `app#${number}`, state, since })
const report = (sessions: readonly RemoteSession[], sentMinutesAgo = 1, machine = 'lab'): RemoteReport => ({ machine, sentAt: iso(sentMinutesAgo), sessions })
const remote = (reports: readonly RemoteReport[], staleMinutes = 10): RemoteSessions => ({ reports, now: NOW, staleMs: staleMinutes * 60_000 })

describe('parseRemoteReport', () => {
  const valid = report([session(42, 'busy'), session(43, 'idle', null)])

  it('takes a report as it was written', () => {
    assert.deepEqual(parseRemoteReport(JSON.stringify(valid)), valid)
  })

  it('refuses what is not JSON, not an object, or too large', () => {
    assert.equal(parseRemoteReport('{'), null)
    assert.equal(parseRemoteReport('[]'), null)
    assert.equal(parseRemoteReport(JSON.stringify({ ...valid, sessions: [session(1, 'busy')].concat(Array.from({ length: 70_000 }, () => session(2, 'busy'))) })), null)
  })

  it('refuses a key it does not know, at the report or on a session', () => {
    assert.equal(parseRemoteReport(JSON.stringify({ ...valid, extra: 1 })), null)
    assert.equal(parseRemoteReport(JSON.stringify({ ...valid, sessions: [{ ...session(42, 'busy'), worktree: '/w/app-42' }] })), null)
  })

  it('refuses a machine name, a ticket, a state or a time of the wrong shape', () => {
    for (const bad of [{ ...valid, machine: '../lab' }, { ...valid, machine: '' }, { ...valid, sentAt: 'yesterday' }, { ...valid, sessions: [{ ...session(42, 'busy'), ticket: 'app#0' }] }, { ...valid, sessions: [{ ...session(42, 'busy'), state: 'stopped' }] }, { ...valid, sessions: [{ ...session(42, 'busy'), since: 'soon' }] }, { ...valid, sessions: [{ ...session(42, 'busy'), name: 'a b' }] }]) {
      assert.equal(parseRemoteReport(JSON.stringify(bad)), null, JSON.stringify(bad))
    }
  })

  it('refuses more sessions than a team can run', () => {
    assert.equal(parseRemoteReport(JSON.stringify({ ...valid, sessions: Array.from({ length: 51 }, (_, index) => session(index + 1, 'idle')) })), null)
  })
})

describe('the kept reports', () => {
  let dir: string
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'scrum-remote-report-')), 'remote')
  })

  it('keeps one report for each machine and replaces the last one whole', () => {
    saveRemoteReport(dir, report([session(42, 'busy')], 9))
    saveRemoteReport(dir, report([session(43, 'idle')], 1))
    saveRemoteReport(dir, report([session(7, 'busy')], 2, 'edge'))
    const kept = readRemoteReports(dir)
    assert.deepEqual(kept.map((one) => one.machine).sort(), ['edge', 'lab'])
    assert.deepEqual(kept.find((one) => one.machine === 'lab')?.sessions.map((one) => one.ticket), ['app#43'])
    assert.deepEqual(readdirSync(dir).sort(), ['edge.json', 'lab.json'])
  })

  it('reads nothing from a folder that is not there, and passes over files that are not reports', () => {
    assert.deepEqual(readRemoteReports(join(dir, 'missing')), [])
    saveRemoteReport(dir, report([session(42, 'busy')]))
    writeFileSync(join(dir, 'broken.json'), '{')
    writeFileSync(join(dir, 'other.json'), JSON.stringify(report([session(1, 'busy')], 1, 'lab')))
    writeFileSync(join(dir, 'notes.txt'), 'not a report')
    assert.deepEqual(readRemoteReports(dir).map((one) => one.machine), ['lab'])
  })

  it('keeps what `scrum ticket report` was given, and says why when it cannot', () => {
    const kept = receiveRemoteReport(dir, JSON.stringify(report([session(42, 'busy')])))
    assert.equal(kept.isOk, true)
    assert.match(kept.text, /lab \(1 sessions\)/)
    const refused = receiveRemoteReport(dir, '{"machine":"lab"}')
    assert.equal(refused.isOk, false)
    assert.match(refused.text, /not one/)
    assert.equal(readRemoteReports(dir).length, 1)
  })
})

describe('ticketWorkerOf with sessions on another machine', () => {
  it('is working on the tickets another machine reported, with none of its own', () => {
    const worker = ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy', iso(8)), session(43, 'idle', iso(3))])]))
    assert.equal(worker.state, 'working')
    assert.deepEqual(worker.holding, ['app#42', 'app#43'])
    assert.equal(worker.status, 'Working on app#42, app#43')
    assert.equal(worker.since, iso(8))
  })

  it('shows a permission prompt of a remote session as waiting for the owner', () => {
    const worker = ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'waiting')])]))
    assert.equal(worker.state, 'working')
    assert.deepEqual(worker.waitingOn, { kind: 'person', person: 'owner' })
  })

  it('is unknown, not stopped, when the machine has not reported within the time', () => {
    const worker = ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy')], 11)]))
    assert.equal(worker.state, 'unknown')
    assert.equal(worker.status, 'No recent report from lab')
    assert.deepEqual(worker.holding, [])
  })

  it('counts a report exactly at the limit, and not one a minute older', () => {
    assert.equal(ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy')], 10)])).state, 'working')
    assert.equal(ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy')], 11)])).state, 'unknown')
  })

  it('takes the time from the configuration', () => {
    assert.equal(ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy')], 20)], 30)).state, 'working')
    assert.equal(ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy')], 20)], 15)).state, 'unknown')
  })

  it('is away when the machine reported no session, however old the report', () => {
    const worker = ticketWorkerOf('AppWorker', [], [], remote([report([], 600)]))
    assert.equal(worker.state, 'away')
    assert.equal(worker.status, 'No ticket session running')
  })

  it('is away when every remote session reports itself as unknown', () => {
    assert.equal(ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'unknown')])])).state, 'away')
  })

  it('shows only what is live when one machine is silent and another reports', () => {
    const worker = ticketWorkerOf('AppWorker', [], [], remote([report([session(42, 'busy')], 30, 'lab'), report([session(7, 'idle')], 1, 'edge')]))
    assert.equal(worker.state, 'idle')
    assert.deepEqual(worker.holding, ['app#7'])
  })
})

describe('the team view with a report of another machine', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-view-')))
    saveSnapshot(p, board())
  })

  const ticketSection = { worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 6, requiredChecks: [] }
  const view = (ticket: object = ticketSection): TeamView => {
    const withTicket = { ...config, launch: { ...(config.launch ?? {}), ticket } } as RuntimeDeps['config']
    const deps: RuntimeDeps = { p, config: withTicket, now: NOW, ports: { ...fakePorts(), sessions: { find: () => ({ name: null, pid: null }), signals: () => [] } }, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    const output = runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view' }), deps)
    assert.equal(output.exitCode, 0, output.stdout)
    return (JSON.parse(output.stdout) as { result: TeamView }).result
  }
  const worker = (teamView: TeamView) => teamView.people.find((one) => one.id === 'AppWorker')

  it('shows the worker as working on the tickets of the machine that reported them', () => {
    saveRemoteReport(p.remoteTicketSessions, report([session(42, 'busy'), session(43, 'busy')]))
    assert.deepEqual(worker(view())?.holding, ['app#42', 'app#43'])
    assert.equal(worker(view())?.state, 'working')
  })

  it('shows it as unknown after ten minutes without a report', () => {
    saveRemoteReport(p.remoteTicketSessions, report([session(42, 'busy')], 11))
    assert.equal(worker(view())?.state, 'unknown')
  })

  it('counts a report for as long as the configuration says', () => {
    saveRemoteReport(p.remoteTicketSessions, report([session(42, 'busy')], 11))
    assert.equal(worker(view({ ...ticketSection, remoteReportMinutes: 30 }))?.state, 'working')
  })
})

describe('launch.ticket.remoteReportMinutes', () => {
  const valid = { worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker' }

  it('is left out when it is not set, and kept as it is when it is', () => {
    assert.equal(parseTicket(valid)?.remoteReportMinutes, undefined)
    assert.equal(parseTicket({ ...valid, remoteReportMinutes: 30 })?.remoteReportMinutes, 30)
  })

  it('refuses what is not a whole number of minutes from 1 to 1440', () => {
    for (const bad of [0, 1441, 2.5, '10', null]) assert.equal(parseTicket({ ...valid, remoteReportMinutes: bad }), null, String(bad))
  })
})
