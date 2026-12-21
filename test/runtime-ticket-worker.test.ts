import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { ticketWorkerOf } from '../src/agency-runtime/ticket-worker.ts'
import type { TeamView } from '../src/agency-runtime/types.ts'
import { paths, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { board, config } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const signal = (name: string, state: SessionSignal['state'], minutesAgo: number, isAlive = true): SessionSignal => ({ sessionId: `id-${name}`, name, state, since: iso(minutesAgo), updatedAt: iso(minutesAgo), isAlive, nameSince: iso(600) })
const record = (repo: string, number: number): TicketSession => ({ name: `${repo}-${number}`, ticket: { repo, number }, branch: `ticket/${repo}-${number}`, base: 'main', worktree: `/w/${repo}-${number}`, startedAt: iso(60) })

describe('ticketWorkerOf', () => {
  const two = [record('app', 42), record('app', 43)]

  it('is away, holding nothing, when no session of the team is live', () => {
    const worker = ticketWorkerOf('AppWorker', two, [signal('app-42', 'busy', 1, false)])
    assert.deepEqual(worker, { id: 'AppWorker', label: 'AppWorker', kind: 'agent', role: 'member', holding: [], state: 'away', status: 'No ticket session running' })
  })

  it('is working on both tickets when two sessions are live, since the earlier change', () => {
    const worker = ticketWorkerOf('AppWorker', two, [signal('app-42', 'busy', 5), signal('app-43', 'idle', 9)])
    assert.equal(worker.state, 'working')
    assert.deepEqual(worker.holding, ['app#42', 'app#43'])
    assert.equal(worker.status, 'Working on app#42, app#43')
    assert.equal(worker.since, iso(9))
  })

  it('holds only the tickets of the sessions that are live', () => {
    const worker = ticketWorkerOf('AppWorker', two, [signal('app-42', 'idle', 2), signal('app-43', 'busy', 2, false)])
    assert.equal(worker.state, 'idle')
    assert.deepEqual(worker.holding, ['app#42'])
  })

  it('waits on the owner when any session waits on a permission prompt', () => {
    const worker = ticketWorkerOf('AppWorker', two, [signal('app-42', 'busy', 2), signal('app-43', 'waiting', 1)])
    assert.equal(worker.state, 'working')
    assert.deepEqual(worker.waitingOn, { kind: 'person', person: 'owner' })
  })

  it('names a ticket by repository and number, without its owner', () => {
    const owned: TicketSession = { ...record('app', 7), ticket: { owner: 'acme', repo: 'app', number: 7 } }
    assert.deepEqual(ticketWorkerOf('AppWorker', [owned], [signal('app-7', 'busy', 1)]).holding, ['app#7'])
  })
})

describe('the team view of a team that runs ticket sessions', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-ticket-worker-')))
    saveSnapshot(p, board())
  })

  const ticketConfig = { ...config, launch: { ...(config.launch ?? {}), ticket: { worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 6, requiredChecks: [] } } } as RuntimeDeps['config']
  const view = (signals: readonly SessionSignal[], overrides: Partial<RuntimeDeps> = {}): TeamView => {
    const deps: RuntimeDeps = { p, config: ticketConfig, now: NOW, ports: { ...fakePorts(), sessions: { find: () => ({ name: null, pid: null }), signals: () => signals } }, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined, ...overrides }
    const output = runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view' }), deps)
    assert.equal(output.exitCode, 0, output.stdout)
    return (JSON.parse(output.stdout) as { result: TeamView }).result
  }

  it('shows the worker as working on both tickets of two live sessions', () => {
    saveTicketSessions(p.ticketSessions, [record('app', 42), record('app', 43)])
    const worker = view([signal('app-42', 'busy', 3), signal('app-43', 'busy', 4)]).people.find((one) => one.id === 'AppWorker')
    assert.equal(worker?.state, 'working')
    assert.deepEqual(worker?.holding, ['app#42', 'app#43'])
  })

  it('shows the worker as away when its sessions have ended', () => {
    saveTicketSessions(p.ticketSessions, [record('app', 42)])
    assert.equal(view([]).people.find((one) => one.id === 'AppWorker')?.state, 'away')
  })

  it('leaves the worker out of a team that runs no ticket sessions', () => {
    assert.equal(view([], { config }).people.some((one) => one.id === 'AppWorker'), false)
  })
})
