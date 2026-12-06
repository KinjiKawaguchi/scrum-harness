import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processesIn, stopProcessesIn, type OsProcesses } from '../src/adapters/git/stop-processes.ts'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { StoppedProcess, WorktreeState } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions, isBelow } from '../src/tickets/refresh.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { realRun } from '../src/adapters/run.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-leftover-'))
const ticket = { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: [] }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: {}, members: { Lead: { dir }, Alice: { dir } }, ticket } }) as Config
const record: TicketSession = { name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'app-1', base: 'main', worktree: join(dir, 'tickets', 'app-1'), startedAt: '2026-12-05T00:00:00.000Z' }

type Leftover = (dir: string) => boolean
const NO_PROCESSES = (): readonly StoppedProcess[] => []

/** A refresh of a session whose ticket is closed, with the worktree in `state` and `removeLeftover` as given. */
function refresh(session: TicketSession, state: WorktreeState | null, removeLeftover: Leftover, stop: (dir: string) => readonly StoppedProcess[] = NO_PROCESSES, isWaiting = false) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-leftover-state-')))
  saveTicketSessions(p.ticketSessions, [session])
  const asked: string[] = []
  const ports = fakePorts({
    members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { read: () => ({ title: 't', body: '', isOpen: isWaiting, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => (isWaiting ? { number: 9, state: 'open' as const, labels: ['merge-ready'], checks: {} } : 'none') },
    worktrees: { add: () => undefined, remove: () => undefined, state: () => state, removeLeftover: (d: string) => { asked.push(d); return removeLeftover(d) }, stopProcessesIn: stop, removeMergedBranch: () => 'none' },
  })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
  return { lines: endTicketSessions(config, ports, deps), asked, records: () => readTicketSessions(p.ticketSessions) }
}

describe('what a removed worktree left behind', () => {
  it('is removed at the refresh that ends the session, and the line says so', () => {
    const found = refresh(record, null, () => true)
    assert.deepEqual(found.asked, [record.worktree])
    assert.match(found.lines[0] ?? '', /what its worktree left behind is removed/)
    assert.deepEqual(found.records(), [])
  })

  it('is not told when there was nothing left', () => {
    const found = refresh(record, null, () => false)
    assert.match(found.lines[0] ?? '', /its worktree is already gone/)
    assert.deepEqual(found.records(), [])
  })

  it('keeps the record, and tells, when it cannot be removed, so the next refresh tries again', () => {
    const found = refresh(record, null, () => { throw new Error('Device or resource busy') })
    assert.match(found.lines[0] ?? '', /could not be removed: Device or resource busy/)
    assert.equal(found.records().length, 1)
  })

  it('is left alone when the session names a folder that is not below the worktrees folder', () => {
    for (const worktree of [join(dir, 'app'), ticket.worktrees, join(ticket.worktrees, '..', 'app-1'), '/']) {
      const found = refresh({ ...record, worktree }, null, () => true)
      assert.deepEqual(found.asked, [], worktree)
    }
  })

  it('is not asked for while the worktree holds unfinished work', () => {
    const found = refresh(record, 'unfinished', () => true)
    assert.deepEqual(found.asked, [])
  })

  it('is judged by where the folder is, as a path is written', () => {
    assert.equal(isBelow('/w/tickets', '/w/tickets/app-1'), true)
    assert.equal(isBelow('/w/tickets', '/w/tickets'), false)
    assert.equal(isBelow('/w/tickets', '/w/tickets-other/app-1'), false)
    assert.equal(isBelow('/w/tickets', '/w/tickets/../app-1'), false)
    assert.equal(isBelow('', '/w/tickets/app-1'), false)
  })
})

describe('the folder of a removed worktree, through the file system', () => {
  const worktrees = gitWorktrees(realRun)

  it('removes a folder that holds no .git, whatever it holds', () => {
    const shell = join(mkdtempSync(join(tmpdir(), 'scrum-shell-')), 'app-1')
    mkdirSync(join(shell, 'target', 'debug'), { recursive: true })
    writeFileSync(join(shell, 'target', 'debug', 'a.bin'), 'x')
    assert.equal(worktrees.removeLeftover(shell), true)
    assert.equal(existsSync(shell), false)
  })

  it('leaves a folder that holds a .git, and one that is not there', () => {
    const live = join(mkdtempSync(join(tmpdir(), 'scrum-shell-')), 'app-1')
    mkdirSync(live, { recursive: true })
    writeFileSync(join(live, '.git'), 'gitdir: elsewhere')
    assert.equal(worktrees.removeLeftover(live), false)
    assert.equal(existsSync(live), true)
    assert.equal(worktrees.removeLeftover(join(live, 'none')), false)
  })
})

describe('what still runs in the folder of an ended session', () => {
  const stopping = (stopped: readonly StoppedProcess[]) => {
    const stops: string[] = []
    return { stops, stop: (d: string) => { stops.push(d); return stopped } }
  }

  it('is stopped before the worktree is removed, and the line names what was stopped', () => {
    const order: string[] = []
    const found = refresh(record, 'clean', () => false, () => { order.push('stop'); return [{ pid: 4242, name: 'agency' }] })
    assert.deepEqual(order, ['stop'])
    assert.match(found.lines[0] ?? '', /its worktree is removed; stopped what still ran in it: agency \(pid 4242\)/)
  })

  it('is told for a session that waits for the daemon too, whose record stays', () => {
    const waiting = { ...record, isHandedOver: true }
    const found = refresh(waiting, 'clean', () => false, () => [{ pid: 7, name: 'node' }, { pid: 8, name: 'agency' }], true)
    assert.match(found.lines[0] ?? '', /stopped what still ran in it: node \(pid 7\), agency \(pid 8\)/)
    assert.equal(found.records().length, 1)
  })

  it('is not looked for outside the worktrees folder, nor while the worktree holds unfinished work', () => {
    const outside = stopping([{ pid: 1, name: 'x' }])
    refresh({ ...record, worktree: join(dir, 'app') }, 'clean', () => false, outside.stop)
    assert.deepEqual(outside.stops, [])
    const unfinished = stopping([{ pid: 1, name: 'x' }])
    refresh(record, 'unfinished', () => false, unfinished.stop)
    assert.deepEqual(unfinished.stops, [])
  })

  it('is told with the failure when the folder still cannot be removed', () => {
    const found = refresh(record, null, () => { throw new Error('busy') }, () => [{ pid: 9, name: 'agency' }])
    assert.match(found.lines[0] ?? '', /could not be removed: busy; stopped what still ran in it: agency \(pid 9\)/)
  })
})

describe('the processes of the user that run in a folder, read from lsof', () => {
  const folder = mkdtempSync(join(tmpdir(), 'scrum-procs-'))
  const lsof = [`p100`, `cagency`, `fcwd`, `n${folder}/web (deleted)`, `ftxt`, `n${folder}/target/debug/agency`, `p200`, `cbash`, `fcwd`, `n${folder}-other/x`, `p300`, `czsh`, `fcwd`, `n/`, `p400`, `cnode`, `fcwd`, `n${folder}`, `p${process.pid}`, `cnode`, `fcwd`, `n${folder}/here`].join('\n')
  const fakeRun = () => ({ status: 0, stdout: lsof, stderr: '' })
  const os = (running: Set<number>, signals: number[]): OsProcesses => ({
    userId: 501, ownPids: [process.pid], terminate: (pid) => { signals.push(pid); running.delete(pid); return true }, isRunning: (pid) => running.has(pid), pause: () => undefined,
  })

  it('takes the ones whose working folder or program is in the folder, once each, and not a sibling, the root, or the harness itself', () => {
    assert.deepEqual(processesIn(fakeRun, folder, os(new Set(), [])), [{ pid: 100, name: 'agency' }, { pid: 400, name: 'node' }])
  })

  it('sends TERM to them and answers with what it stopped; none when the folder is not there', () => {
    const signals: number[] = []
    assert.deepEqual(stopProcessesIn(fakeRun, folder, os(new Set([100, 400]), signals)).map((one) => one.pid), [100, 400])
    assert.deepEqual(signals, [100, 400])
    assert.deepEqual(stopProcessesIn(fakeRun, join(folder, 'none'), os(new Set(), [])), [])
  })

  it('asks the macOS place of lsof when the first name is not found', () => {
    const asked: string[] = []
    const run = (program: string) => { asked.push(program); return program === 'lsof' ? { status: null, stdout: '', stderr: 'not found' } : { status: 0, stdout: lsof, stderr: '' } }
    assert.equal(processesIn(run, folder, os(new Set(), [])).length, 2)
    assert.deepEqual(asked, ['lsof', '/usr/sbin/lsof'])
  })

  it('answers none when lsof is not there or finds nothing', () => {
    assert.deepEqual(processesIn(() => ({ status: null, stdout: '', stderr: 'not found' }), folder, os(new Set(), [])), [])
    assert.deepEqual(processesIn(() => ({ status: 1, stdout: '', stderr: '' }), folder, os(new Set(), [])), [])
  })
})
