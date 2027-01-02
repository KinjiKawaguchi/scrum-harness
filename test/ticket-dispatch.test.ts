import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { linuxFreeMemoryMB } from '../src/adapters/linux/memory.ts'
import { macosFreeMemoryMB } from '../src/adapters/macos/memory.ts'
import { machineProbe } from '../src/adapters/system/machine-load.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { LaunchPlan, MachineLoad, PullRequestRead, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { dispatchTicket } from '../src/tickets/dispatch.ts'
import { readyTickets } from '../src/tickets/dispatch-ready.ts'
import { lintTicketEpicShared } from '../src/tickets/epic-sharing.ts'
import { evaluateCapacity, readCapacity } from '../src/tickets/capacity.ts'
import { RETRY_MS } from '../src/tickets/dispatch-refused.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { readTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-dispatch-'))
const worktrees = join(dir, 'tickets')
const dispatch = { machine: 'box', as: 'Alice' }
const ticketOf = (extra: object = {}) => ({ worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'], dispatch, ...extra })
const configOf = (extra: object = {}) => {
  const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket: ticketOf(extra) }
  return parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch }) as Config
}
const config = configOf()
const ticket = config.launch?.ticket as NonNullable<NonNullable<Config['launch']>['ticket']>

const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const ready = (number: number, extra: Partial<BoardItem> = {}) => issue(number, { status: 'Next', ...extra })
const plenty: MachineLoad = { freeMemoryMB: 8192, freeDiskMB: 100_000, loadPerCpu: 0.5 }

function state(items: readonly BoardItem[], stateDir?: string) {
  const p = paths(stateDir ?? mkdtempSync(join(tmpdir(), 'scrum-dispatch-state-')))
  saveSnapshot(p, snapshot(items))
  return p
}

function depsOf(p: ReturnType<typeof state>, machine = 'box', now = () => NOW): TicketDeps {
  let time = now().getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null })
  return { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => [1, 2, 3, 4, 5, 6, 7].map((n) => signal(`app-${n}`)), machine }
}

function world(items: readonly BoardItem[], options: { load?: MachineLoad | null; pr?: (branch: string) => PullRequestRead | 'none' | null; stateDir?: string } = {}) {
  const p = state(items, options.stateDir)
  const started: LaunchPlan[] = []
  const made = new Set<string>()
  const written: string[] = []
  const base = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: { windows: () => ['home'], start: (_s: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => open, pullRequestOf: (_repo: string, branch: string) => options.pr?.(branch) ?? 'none' },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (d) => (made.has(d) ? 'clean' : null) }),
    machine: { read: () => (options.load === undefined ? plenty : options.load) },
  })
  const ports = { ...base, writer: { ...base.writer, assign: (it: BoardItem, who: string) => void written.push(`assign ${it.number} ${who}`), setStatus: (it: BoardItem, status: string) => void written.push(`status ${it.number} ${status}`) } }
  const run = (cfg: Config = config, deps: TicketDeps = depsOf(p), at = snapshot(items)) => dispatchTicket(cfg, ports, deps, at, () => true)
  return { p, started, written, run, ports }
}

const alice = (): string => 'Alice'
const names = (p: ReturnType<typeof state>) => readTicketSessions(p.ticketSessions).map((one: TicketSession) => one.name)

describe('which tickets are ready, and in which order', () => {
  it('takes the Next items nobody holds, highest priority first, then the order field, then the number', () => {
    const items = [
      ready(5, { priority: 'medium' }),
      ready(6, { priority: 'high' }),
      ready(7, { order: 1 }),
      ready(8, { order: 2 }),
      issue(9, { status: 'In Progress' }),
      ready(10, { assignee: 'Bob' }),
      ready(11, { reason: 'Needs decision' }),
      ready(12, { priority: 'deferred' }),
      ready(13, { title: 'release/1.2' }),
      ready(14, { assignee: 'Alice', priority: 'highest' }),
    ]
    const found = readyTickets(snapshot(items), config, ticket, alice, [], [])
    assert.deepEqual(found.map((one) => one.item.number), [14, 6, 5, 7, 8])
  })

  it('takes an unassigned Backlog item that has a priority, after Next, and not one that has none, is deferred, is blocked or is held by another', () => {
    const backlog = (number: number, overrides: Parameters<typeof ready>[1] = {}) => ready(number, { status: 'Backlog', ...overrides })
    const items = [
      ready(5, { priority: 'low' }),
      backlog(6, { priority: 'highest' }),
      backlog(7),
      backlog(8, { priority: 'deferred' }),
      backlog(9, { priority: 'high', reason: 'Needs decision' }),
      backlog(10, { priority: 'high', assignee: 'Bob' }),
      backlog(11, { priority: 'high', subIssues: 2 }),
      backlog(12, { priority: 'high' }),
    ]
    assert.deepEqual(readyTickets(snapshot(items), config, ticket, alice, [], []).map((one) => one.item.number), [5, 6, 12])
  })

  it('leaves out an Epic: one with sub-issues, one another item names as its parent, and the Epic the team was made for', () => {
    const team = configOf({ epic: 'example-org/app#20' })
    const teamTicket = team.launch?.ticket as typeof ticket
    const under = { epic: 'app#20' }
    const items = [ready(5, under), ready(6, { ...under, subIssues: 2 }), ready(7, under), ready(8, { epic: 'app#7' }), ready(20), ready(21, { ...under, repo: 'example-org/app', number: 21 })]
    const found = readyTickets(snapshot(items), team, teamTicket, alice, [], [])
    assert.deepEqual(found.map((one) => one.item.number), [5, 8, 21])
    assert.deepEqual(readyTickets(snapshot(items), config, ticket, alice, [], []).map((one) => one.item.number), [5, 8, 21])
  })

  it('leaves out a ticket that has a session or a window, and one of a repository the team has no clone of', () => {
    const session = { name: 'app-5', ticket: { repo: 'app', number: 5 }, branch: 'ticket/app-5', base: 'main', worktree: '/w', startedAt: NOW.toISOString() }
    const items = [ready(5), ready(6), ready(7), ready(8, { repo: 'example-org/app-mobile' })]
    const found = readyTickets(snapshot(items), config, ticket, alice, [session], ['app-6'])
    assert.deepEqual(found.map((one) => one.item.number), [7])
  })

  it('leaves out an item with no priority when the team skips them', () => {
    const skipping = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], dispatch: { enabled: true, unprioritized: 'skip' }, launch: { tmuxSession: 'team', members: { Lead: { dir } }, ticket: ticketOf() } }) as Config
    const found = readyTickets(snapshot([ready(5), ready(6, { priority: 'low' })]), skipping, skipping.launch?.ticket as typeof ticket, alice, [], [])
    assert.deepEqual(found.map((one) => one.item.number), [6])
  })
})

describe('a team made for one Epic', () => {
  const ofEpic = configOf({ epic: 'example-org/app#100' })
  const epicTicket = ofEpic.launch?.ticket as typeof ticket

  it('takes the children of its Epic at any level and any stage, and nothing else', () => {
    const items = [
      ready(100),
      ready(101, { epic: 'app#100' }),
      issue(102, { status: 'Backlog', priority: 'high', epic: 'app#100' }),
      issue(103, { status: 'Backlog', epic: 'app#100' }),
      ready(104, { epic: 'app#100' }),
      ready(110, { epic: 'app#104' }),
      ready(200),
      ready(201, { epic: 'app#200' }),
      ready(777),
    ]
    const found = readyTickets(snapshot(items), ofEpic, epicTicket, alice, [], [])
    assert.deepEqual(found.map((one) => one.item.number), [101, 110, 102], 'a child of a child counts; the container in between is an Epic and is not started; Next comes before Backlog; a Backlog child with no priority is not taken')
    assert.deepEqual(readyTickets(snapshot(items), config, ticket, alice, [], []).map((one) => one.item.number).includes(777), true, 'a team made for no Epic is not narrowed')
  })

  const sharedRoot = () => mkdtempSync(join(tmpdir(), 'scrum-epic-teams-'))
  const teamState = (root: string, name: string, epic: string | null): string => {
    const stateDir = join(root, name)
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, 'config.json'), JSON.stringify(epic === null ? {} : { launch: { ticket: { epic } } }))
    return stateDir
  }
  const epicOne = configOf({ epic: 'example-org/app#1' })
  const board = [ready(1), ready(2, { epic: 'app#1' })]

  it('starts one session for a child when it is the only team naming the Epic', () => {
    const root = sharedRoot()
    teamState(root, 'epic-200', 'example-org/app#200')
    const w = world(board, { stateDir: teamState(root, 'epic-1', 'example-org/app#1') })
    assert.match(w.run(epicOne).join('\n'), /^app-2: started/)
    assert.deepEqual(names(w.p), ['app-2'])
  })

  it('starts nothing, in either team, while two teams on the machine name the same Epic, and says so', () => {
    const root = sharedRoot()
    const first = teamState(root, 'epic-1', 'example-org/app#1')
    const second = teamState(root, 'epic-400', 'app#1')
    const results = [first, second].map((stateDir) => world(board, { stateDir }))
    for (const w of results) {
      assert.deepEqual(w.run(epicOne), [])
      assert.deepEqual([names(w.p), w.started.length, w.written], [[], 0, []])
      assert.match(readCapacity(w.p.ticketCapacity)?.why ?? '', /names the same Epic as this team/)
    }
    const [finding] = lintTicketEpicShared(first, epicOne.launch?.ticket)
    assert.equal(finding?.rule, 'M-TICKET-EPIC-SHARED')
    assert.equal(finding?.severity, 'high')
    assert.match(finding?.message ?? '', /epic-400/)
  })

  it('raises nothing for a team that names its Epic alone, or for one that routes by `epics`', () => {
    const root = sharedRoot()
    const own = teamState(root, 'epic-1', 'example-org/app#1')
    teamState(root, 'epic-200', 'example-org/app#200')
    assert.deepEqual(lintTicketEpicShared(own, epicOne.launch?.ticket), [])
    assert.deepEqual(lintTicketEpicShared(own, undefined), [])
    assert.deepEqual(lintTicketEpicShared(own, { epic: 'app#1', epics: {} }), [])
  })
})

describe('the ticket dispatch', () => {
  it('starts one session, for the first ticket of the order, and takes the item for the member named', () => {
    const w = world([ready(5), ready(6, { priority: 'high' }), ready(7)])
    const lines = w.run()
    assert.match(lines.join('\n'), /^app-6: started/)
    assert.deepEqual(names(w.p), ['app-6'])
    assert.equal(w.started.length, 1)
    assert.deepEqual(w.written, ['assign 6 Alice', 'status 6 In Progress'])
  })

  it('takes no ticket and starts nothing while the record of sessions cannot be read, and says which file', () => {
    const w = world([ready(5), ready(6)])
    mkdirSync(join(w.p.ticketSessions, '..'), { recursive: true })
    writeFileSync(w.p.ticketSessions, '[')
    assert.match(w.run().join('\n'), /^ticket dispatch: nothing started: .*ticket-sessions\.json cannot be read/)
    assert.deepEqual([w.started.length, w.written, readFileSync(w.p.ticketSessions, 'utf8')], [0, [], '['])
  })

  it('starts nothing on another machine than the one the team names, and nothing without the section', () => {
    const w = world([ready(5)])
    assert.deepEqual(w.run(config, depsOf(w.p, 'other')), [])
    assert.deepEqual(w.run(configOf({ dispatch: undefined })), [])
    assert.deepEqual(names(w.p), [])
  })

  it('starts nothing while as many sessions run as the team may, and counts a handed-over one out', () => {
    const w = world([ready(5), ready(6)])
    const record = (name: string, isHandedOver: boolean) => ({ name, ticket: { repo: 'app', number: Number(name.slice(4)) }, branch: `ticket/${name}`, base: 'main', worktree: '/w', startedAt: NOW.toISOString(), isHandedOver })
    writeFileSync(w.p.ticketSessions, JSON.stringify([record('app-1', false), record('app-2', false)]))
    assert.deepEqual(w.run(), [])
    writeFileSync(w.p.ticketSessions, JSON.stringify([record('app-1', false), record('app-2', true)]))
    assert.match(w.run().join('\n'), /^app-5: started/)
  })

  it('says why it starts nothing when the machine is short of memory, disk or time, or cannot be read', () => {
    const cases: readonly [MachineLoad | null, RegExp][] = [
      [{ ...plenty, freeMemoryMB: 1000 }, /1000 MiB of memory is free \(launch.ticket.dispatch.minFreeMemoryMB is 2048\)/],
      [{ ...plenty, freeDiskMB: 500 }, /500 MiB of disk is free at .*tickets \(launch.ticket.dispatch.minFreeDiskMB is 10240\)/],
      [{ ...plenty, loadPerCpu: 3 }, /the load is 3.0 per CPU/],
      [null, /could not be read/],
    ]
    for (const [load, expected] of cases) {
      const w = world([ready(5)], { load })
      assert.match(w.run().join('\n'), expected)
      assert.deepEqual([names(w.p), w.started.length], [[], 0])
    }
  })

  it('measures every disk it is told of, and names the one that is short', () => {
    const spread = configOf({ dispatch: { ...dispatch, diskPaths: [worktrees, '/var/tmp'] } })
    const w = world([ready(5)])
    const reads: string[] = []
    const ports = { ...w.ports, machine: { read: (path: string) => (reads.push(path), { ...plenty, freeDiskMB: path === '/var/tmp' ? 500 : 100_000 }) } }
    const lines = dispatchTicket(spread, ports, depsOf(w.p), snapshot([ready(5)]), () => true)
    assert.match(lines.join('\n'), /500 MiB of disk is free at \/var\/tmp/)
    assert.deepEqual(reads, [worktrees, '/var/tmp'])
    assert.deepEqual(names(w.p), [])
  })

  it('says nothing when no ticket is ready, whatever the machine is like', () => {
    const w = world([issue(5, { status: 'In Progress' })], { load: null })
    assert.deepEqual(w.run(), [])
  })

  it('skips a ticket whose branch has an open pull request, and starts the next', () => {
    const open_ = (number: number): PullRequestRead => ({ number, state: 'open', labels: [], checks: {} })
    const w = world([ready(5), ready(6)], { pr: (branch) => (branch === 'ticket/app-5' ? open_(77) : 'none') })
    const lines = w.run()
    assert.match(lines[0] ?? '', /app#5: not started by the ticket dispatch: app-5: not started: pull request #77 of its branch is open/)
    assert.match(lines[1] ?? '', /^app-6: started/)
    assert.deepEqual(names(w.p), ['app-6'])
  })

  it('does not try a refused ticket again for an hour, so that the ones behind it still start', () => {
    const items = [ready(5), ready(6)]
    const w = world(items, { pr: (branch) => (branch === 'ticket/app-5' ? { number: 77, state: 'open', labels: [], checks: {} } : 'none') })
    let time = NOW.getTime()
    const deps = { ...depsOf(w.p), now: () => new Date(time) }
    w.run(config, deps)
    writeFileSync(w.p.ticketSessions, '[]')
    assert.match(w.run(config, deps).join('\n'), /^app-6: started/)
    assert.equal(w.run(config, deps).filter((line) => line.includes('app#5')).length, 0)
    time += RETRY_MS + 1000
    writeFileSync(w.p.ticketSessions, '[]')
    assert.match(w.run(config, deps).join('\n'), /app#5: not started by the ticket dispatch/)
  })

  it('tries at most three tickets in a run', () => {
    const w = world([ready(1), ready(2), ready(3), ready(4), ready(5)], { pr: () => ({ number: 9, state: 'open', labels: [], checks: {} }) })
    assert.equal(w.run().length, 3)
  })

  it('does not start a ticket that is read as closed', () => {
    const w = world([ready(5)])
    const closed = { ...w.ports, tickets: { ...w.ports.tickets, read: () => ({ ...open, isOpen: false }) } }
    const lines = dispatchTicket(config, closed, depsOf(w.p), snapshot([ready(5)]), () => true)
    assert.match(lines.join('\n'), /is closed/)
    assert.deepEqual(names(w.p), [])
  })
})

describe('the capacity the dispatch keeps for the stall watch', () => {
  const read = (w: ReturnType<typeof world>) => readCapacity(w.p.ticketDispatch.replace('ticket-dispatch.json', 'ticket-capacity.json'))

  it('starts counting when a ticket is ready, nothing starts, and says what held it back', () => {
    const w = world([ready(5)], { load: { ...plenty, freeDiskMB: 500 } })
    w.run()
    const kept = read(w)
    assert.deepEqual([kept?.since, kept?.startable, kept?.working, kept?.capacity], [NOW.toISOString(), 1, 0, 2])
    assert.match(kept?.why ?? '', /500 MiB of disk is free/)
  })

  it('raises M-TICKET-STALLED with the load as the reason when the load has held every start back for stallLeadMinutes', () => {
    const w = world([ready(5)], { load: { ...plenty, loadPerCpu: 6.4 } })
    w.run()
    const kept = read(w) as NonNullable<ReturnType<typeof read>>
    const later = new Date(NOW.getTime() + 31 * 60_000)
    const found = evaluateCapacity({ ...kept, at: later.toISOString() }, config, later).findings
    assert.deepEqual(found.map((finding) => finding.rule), ['M-TICKET-STALLED'])
    assert.match(found[0]?.message ?? '', /the load is 6\.4 per CPU/)
  })

  it('counts from the start when a session starts, and not at all when nothing is ready', () => {
    const w = world([ready(5), ready(6)])
    w.run()
    assert.equal(read(w)?.why, null)
    assert.equal(read(w)?.since, NOW.toISOString())
    const none = world([issue(5, { status: 'In Progress' })])
    none.run()
    assert.equal(read(none)?.since, null)
  })

  it('names the refusals when every ticket tried was refused', () => {
    const w = world([ready(5)], { pr: () => ({ number: 9, state: 'open', labels: [], checks: {} }) })
    w.run()
    assert.match(read(w)?.why ?? '', /1 ticket refused \(example-org\/app#5: pull request #9 of its branch is open\)/)
  })

  it('keeps nothing on another machine than the one the team names', () => {
    const w = world([ready(5)])
    w.run(config, depsOf(w.p, 'other'))
    assert.equal(read(w), null)
  })
})

describe('launch.ticket.dispatch in the configuration', () => {
  const raw = { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker' }
  it('takes the machine and the member, with defaults for the limits', () => {
    assert.deepEqual(parseTicket({ ...raw, dispatch: { machine: 'box', as: 'Alice' } })?.dispatch, { machine: 'box', as: 'Alice', stallLeadMinutes: 30, stallOwnerMinutes: 60, minFreeMemoryMB: 2048, minFreeDiskMB: 10_240, maxLoadPerCpu: 2 })
    assert.deepEqual(parseTicket({ ...raw, dispatch: { machine: 'box', as: 'Alice', minFreeMemoryMB: 512, minFreeDiskMB: 1024, maxLoadPerCpu: 1.5 } })?.dispatch, { machine: 'box', as: 'Alice', stallLeadMinutes: 30, stallOwnerMinutes: 60, minFreeMemoryMB: 512, minFreeDiskMB: 1024, maxLoadPerCpu: 1.5 })
  })

  it('takes the folders whose disks are measured, and refuses an empty list, a relative path, or the same folder twice', () => {
    assert.deepEqual(parseTicket({ ...raw, dispatch: { machine: 'box', as: 'Alice', diskPaths: ['/w', '/var/tmp'] } })?.dispatch?.diskPaths, ['/w', '/var/tmp'])
    for (const diskPaths of [[], ['rel'], ['/w', '/w'], '/w']) assert.equal(parseTicket({ ...raw, dispatch: { machine: 'box', as: 'Alice', diskPaths } }), null)
  })

  it('refuses a missing machine or member, an unknown key, and a limit of the wrong kind', () => {
    for (const dispatch of [{ as: 'Alice' }, { machine: 'box' }, { machine: 'box', as: 'Alice', more: 1 }, { machine: 'a b', as: 'Alice' }, { machine: 'box', as: 'Alice', minFreeMemoryMB: -1 }, { machine: 'box', as: 'Alice', maxLoadPerCpu: 0 }, 'box']) {
      assert.equal(parseTicket({ ...raw, dispatch }), null)
    }
  })
})

describe('reading how loaded the machine is', () => {
  it('reads the free memory of macOS from vm_stat: free, inactive, speculative and purgeable pages', () => {
    const out = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', 'Pages free:   1000.', 'Pages active: 5000.', 'Pages inactive:   2000.', 'Pages speculative:   500.', 'Pages purgeable:   500.'].join('\n')
    assert.equal(macosFreeMemoryMB(() => ({ status: 0, stdout: out, stderr: '' })), 62)
    assert.equal(macosFreeMemoryMB(() => ({ status: 1, stdout: '', stderr: 'no' })), null)
    assert.equal(macosFreeMemoryMB(() => ({ status: 0, stdout: 'nothing known', stderr: '' })), null)
  })

  it('reads MemAvailable of Linux, and null when the file is not there', () => {
    const file = join(dir, 'meminfo')
    writeFileSync(file, 'MemTotal:       16000000 kB\nMemFree:          100000 kB\nMemAvailable:    2097152 kB\n')
    assert.equal(linuxFreeMemoryMB(file), 2048)
    assert.equal(linuxFreeMemoryMB(join(dir, 'nowhere')), null)
  })

  it('gives the disk and the load of the machine with the memory it is given, and null when it cannot read the memory or the folder', () => {
    const load = machineProbe(() => 4096).read(dir)
    assert.equal(load?.freeMemoryMB, 4096)
    assert.ok((load?.freeDiskMB ?? 0) > 0)
    assert.ok((load?.loadPerCpu ?? -1) >= 0)
    assert.equal(machineProbe(() => null).read(dir), null)
    assert.equal(machineProbe(() => 4096).read(join(dir, 'nowhere', 'deeper')), null)
  })
})
