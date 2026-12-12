import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { TeamView } from '../src/agency-runtime/types.ts'
import type { Config } from '../src/config.ts'
import type { RemoteHost } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { parseTicket, type TicketConfig } from '../src/tickets/config.ts'
import { parseRemoteReport, receiveRemoteReport } from '../src/tickets/remote-report.ts'
import { reportOf, sendRemoteReport, type ReportDeps } from '../src/tickets/remote-send.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { board, config as runtimeConfig } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const signal = (name: string, state: SessionSignal['state'], minutesAgo: number, isAlive = true): SessionSignal => ({ sessionId: `id-${name}`, name, state, since: iso(minutesAgo), updatedAt: iso(minutesAgo), isAlive, nameSince: iso(600) })
const record = (number: number, extra: Partial<TicketSession> = {}): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: `ticket/app-${number}`, base: 'main', worktree: `/w/app-${number}`, startedAt: iso(60), ...extra })

const MACHINES = { node: { ssh: 'node-host', command: ['env', 'SCRUM_STATE_DIR=/srv/state', '/srv/scrum/bin/scrum'] }, lab: { hostname: 'lab-box', ssh: 'lab-host' } }
const SECTION = { worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker' }

describe('launch.ticket.nodeMachine', () => {
  it('is kept when it names a listed machine that has an ssh, and left out when it is not set', () => {
    assert.equal(parseTicket({ ...SECTION, machines: MACHINES, nodeMachine: 'node' })?.nodeMachine, 'node')
    assert.equal(parseTicket({ ...SECTION, machines: MACHINES })?.nodeMachine, undefined)
  })

  it('refuses a machine that is not listed, one without an ssh, and what is not a name', () => {
    const bad: readonly unknown[] = [{ ...SECTION, nodeMachine: 'node' }, { ...SECTION, machines: MACHINES, nodeMachine: 'other' }, { ...SECTION, machines: { node: {} }, nodeMachine: 'node' }, { ...SECTION, machines: MACHINES, nodeMachine: 'constructor' }, { ...SECTION, machines: MACHINES, nodeMachine: 1 }]
    for (const one of bad) assert.equal(parseTicket(one), null, JSON.stringify(one))
  })
})

describe('reportOf', () => {
  it('says, for each live session, its name, its ticket and its state, and nothing of its branch or worktree', () => {
    const report = reportOf('lab', [record(42), record(43), record(44)], [signal('app-42', 'busy', 5), signal('app-43', 'waiting', 2), signal('app-44', 'busy', 1, false)], NOW)
    assert.deepEqual(report, {
      machine: 'lab',
      sentAt: NOW.toISOString(),
      sessions: [
        { name: 'app-42', ticket: 'app#42', state: 'busy', since: iso(5) },
        { name: 'app-43', ticket: 'app#43', state: 'waiting', since: iso(2) },
      ],
    })
    assert.notEqual(parseRemoteReport(JSON.stringify(report)), null)
  })

  it('is a report with no session when none is live', () => {
    assert.deepEqual(reportOf('lab', [record(42)], [], NOW).sessions, [])
  })
})

/** A remote host that keeps what it was asked to run and answers as told. */
function fakeRemote(answer: { isOk: boolean; output: string } = { isOk: true, output: 'kept' }) {
  const calls: { destination: string; command: readonly string[]; input: string | undefined }[] = []
  const remote: RemoteHost = {
    run: (destination, command, input) => {
      calls.push({ destination, command, input })
      return answer
    },
  }
  return { remote, calls }
}

describe('sendRemoteReport', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-send-')))
    saveTicketSessions(p.ticketSessions, [record(42), record(43)])
  })

  const configWith = (ticket: Partial<TicketConfig>): Config => ({ ...base, launch: { ...(base.launch ?? { tmuxSession: 'team', members: [] }), ticket: { ...parseTicket({ ...SECTION, machines: MACHINES, nodeMachine: 'node' })!, ...ticket } } }) as Config
  const deps = (machine = 'lab-box'): ReportDeps => ({ machine, now: () => NOW, signals: () => [signal('app-42', 'busy', 5), signal('app-43', 'idle', 3)], ticketSessionsPath: p.ticketSessions })

  it('runs `ticket report` on the node machine with the command listed for it, the report of this machine on its standard input', () => {
    const { remote, calls } = fakeRemote()
    assert.equal(sendRemoteReport(configWith({}), { ...fakePorts(), remote }, deps()), null)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.destination, 'node-host')
    assert.deepEqual(calls[0]?.command, ['env', 'SCRUM_STATE_DIR=/srv/state', '/srv/scrum/bin/scrum', 'ticket', 'report'])
    const sent = parseRemoteReport(calls[0]?.input ?? '')
    assert.equal(sent?.machine, 'lab', 'the listed name, not the hostname')
    assert.deepEqual(sent?.sessions.map((one) => one.ticket), ['app#42', 'app#43'])
  })

  it('sends nothing when the team names no node machine, or this is that machine', () => {
    const { remote, calls } = fakeRemote()
    const { nodeMachine: _node, ...without } = configWith({}).launch!.ticket!
    assert.equal(sendRemoteReport({ ...base, launch: { ...configWith({}).launch!, ticket: without } } as Config, { ...fakePorts(), remote }, deps()), null)
    assert.equal(sendRemoteReport(configWith({}), { ...fakePorts(), remote }, deps('node')), null)
    assert.equal(calls.length, 0)
  })

  it('says why when the node machine could not be reached', () => {
    const { remote } = fakeRemote({ isOk: false, output: 'ssh: connect to host node-host port 22:\n Connection refused' })
    const line = sendRemoteReport(configWith({}), { ...fakePorts(), remote }, deps())
    assert.equal(line, "the ticket sessions of this machine could not be reported to node, the machine of the team's node: ssh: connect to host node-host port 22: Connection refused")
  })
})

describe('two ticket sessions of a team on another machine than its node', () => {
  it('show in the node machine\'s team view as the worker, working, holding both tickets', () => {
    const lab = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-lab-')))
    const node = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-node-')))
    saveSnapshot(node, board())
    saveTicketSessions(lab.ticketSessions, [record(42), record(43)])
    const ticket = parseTicket({ ...SECTION, machines: MACHINES, nodeMachine: 'node' })!
    // The other machine's refresh sends its report; the node machine keeps it as `scrum ticket report` does.
    const remote: RemoteHost = { run: (_destination, _command, input) => ({ isOk: receiveRemoteReport(node.remoteTicketSessions, input ?? '').isOk, output: '' }) }
    const labDeps: ReportDeps = { machine: 'lab-box', now: () => NOW, signals: () => [signal('app-42', 'busy', 5), signal('app-43', 'busy', 2)], ticketSessionsPath: lab.ticketSessions }
    assert.equal(sendRemoteReport({ ...base, launch: { ...(base.launch ?? { tmuxSession: 'team', members: [] }), ticket } } as Config, { ...fakePorts(), remote }, labDeps), null)

    // The node machine has no session of its own and no activity: what it shows is what the other machine reported.
    const withTicket = { ...runtimeConfig, launch: { ...(runtimeConfig.launch ?? {}), ticket } } as RuntimeDeps['config']
    const nodeDeps: RuntimeDeps = { p: node, config: withTicket, now: new Date(NOW.getTime() + 60_000), ports: { ...fakePorts(), sessions: { find: () => ({ name: null, pid: null }), signals: () => [] } }, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    const output = runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view' }), nodeDeps)
    assert.equal(output.exitCode, 0, output.stdout)
    const worker = (JSON.parse(output.stdout) as { result: TeamView }).result.people.find((one) => one.id === 'AppWorker')
    assert.equal(worker?.state, 'working')
    assert.deepEqual(worker?.holding, ['app#42', 'app#43'])
  })
})
