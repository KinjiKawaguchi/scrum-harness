import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintTicketDead, lintTicketOrphans, lintTicketPrompt } from '../src/tickets/rules.ts'
import { showsChoice } from '../src/members/stuck-screen.ts'
import type { LaunchPlan, PullRequestRead, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { dispatchTicket } from '../src/tickets/dispatch.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { livenessOf } from '../src/tickets/liveness-config.ts'
import { readOrphans, watchOrphans } from '../src/tickets/orphans.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { MOST_RESTARTS_PER_HOUR } from '../src/tickets/revive.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-liveness-'))
const worktrees = join(dir, 'tickets')
const ticketOf = (extra: object = {}) => ({ worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 4, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'], ...extra })
const configOf = (extra: object = {}) =>
  parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket: ticketOf(extra) } }) as Config
const config = configOf()

const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const TEACH = ['Teach auto mode about your environment?', 'Auto mode works better when it knows your environment. Takes about a minute.', '\u276f 1. Yes', '  2. Not now', "  3. Don't show again", 'enter to confirm \u00b7 esc to cancel'].join('\n')
const UNKNOWN = ['Allow this tool to run?', '\u276f 1. Yes', '  2. No', 'enter to confirm \u00b7 esc to cancel'].join('\n')

const record = (number: number, extra: Partial<TicketSession> = {}): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: `ticket/app-${number}`, base: 'main', worktree: join(worktrees, `app-${number}`), startedAt: '2026-10-07T00:00:00.000Z', ...extra })

type Setup = { windows?: readonly string[]; shellOnly?: readonly string[]; screens?: Record<string, string>; pr?: PullRequestRead | 'none'; read?: TicketRead; load?: { freeMemoryMB: number; freeDiskMB: number; loadPerCpu: number } }

function world(sessions: readonly TicketSession[], setup: Setup = {}, cfg: Config = config) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-liveness-state-')))
  saveTicketSessions(p.ticketSessions, sessions)
  let time = NOW.getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 864_000_000).toISOString(), isAlive: true, nameSince: null })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => [1, 2, 3, 4, 5, 6, 42].map((n) => signal(`app-${n}`)), machine: 'box' }
  const started: LaunchPlan[] = []
  const stopped: string[] = []
  const pressed: string[] = []
  const windows = [...(setup.windows ?? [])]
  for (const one of sessions) mkdirSync(one.worktree, { recursive: true })
  const made = new Set<string>(sessions.map((one) => one.worktree))
  const ports = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: {
      windows: () => windows,
      holdsMember: (_s: string, name: string) => (windows.includes(name) ? !(setup.shellOnly ?? []).includes(name) : null),
      start: (_s: string, plan: LaunchPlan) => void (started.push(plan), windows.push(plan.name)),
      stop: (_s: string, name: string) => void (stopped.push(name), windows.splice(windows.indexOf(name), 1)),
      screen: (_s: string, name: string) => setup.screens?.[name] ?? null,
      say: () => undefined,
      press: (_s: string, name: string, key: string) => void pressed.push(`${name}:${key}`),
    },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => setup.read ?? open, pullRequestOf: () => setup.pr ?? 'none' },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (d) => (made.has(d) ? 'clean' : null) }),
    machine: { read: () => setup.load ?? { freeMemoryMB: 8192, freeDiskMB: 100_000, loadPerCpu: 0 } },
  })
  const run = () => endTicketSessions(cfg, ports, deps)
  return { p, deps, ports, started, stopped, pressed, run, advance: (minutes: number) => void (time += minutes * 60_000) }
}

describe('a session that stopped before its ticket was done', () => {
  it('is started again on its branch and worktree, told to go on from there, and the record keeps when', () => {
    const w = world([record(42)], { windows: [] })
    const lines = w.run()
    assert.match(lines.join('\n'), /app-42: app#42 had stopped and is started again/)
    assert.equal(w.started.length, 1)
    assert.match(JSON.stringify(w.started[0]), /do not start over/)
    const saved = readTicketSessions(w.p.ticketSessions)
    assert.equal(saved.length, 1)
    assert.equal(saved[0]?.restarts?.length, 1)
    assert.equal(saved[0]?.deadSince, undefined)
  })

  it('is not started again in a worktree that now holds a project hook file its base does not', () => {
    const w = world([record(42)], { windows: [] })
    const ports = { ...w.ports, worktrees: { ...w.ports.worktrees, changedFrom: () => ['.claude/settings.json'] } }
    const lines = endTicketSessions(config, ports, w.deps)
    assert.match(lines.join('\n'), /app-42: .*not started: the worktree has \.claude\/settings\.json that main does not have/)
    assert.equal(w.started.length, 0)
  })

  it('is compared, when it is started again, with the commit GitHub names now, whatever the record or the clone holds', () => {
    const w = world([record(42)], { windows: [] })
    const compared: string[] = []
    const ports = { ...w.ports, tickets: { ...w.ports.tickets, baseCommitOf: () => 'b'.repeat(40) }, worktrees: { ...w.ports.worktrees, changedFrom: (_dir: string, commit: string) => (compared.push(commit), []) } }
    assert.match(endTicketSessions(config, ports, w.deps).join('\n'), /app-42: app#42 had stopped and is started again/)
    assert.deepEqual(compared, ['b'.repeat(40)])
  })

  it('is not started again when GitHub does not name the base or the commit cannot be fetched', () => {
    for (const change of [{ tickets: { baseCommitOf: () => null } }, { worktrees: { fetchCommit: () => false } }] as const) {
      const w = world([record(42)], { windows: [] })
      const ports = { ...w.ports, tickets: { ...w.ports.tickets, ...('tickets' in change ? change.tickets : {}) }, worktrees: { ...w.ports.worktrees, ...('worktrees' in change ? change.worktrees : {}) } }
      assert.match(endTicketSessions(config, ports, w.deps).join('\n'), /app-42: .*not started: /)
      assert.equal(w.started.length, 0)
    }
  })

  it('is not brought back once its record is removed by hand: only a record is started again', () => {
    const w = world([record(1)], { windows: [] })
    saveTicketSessions(w.p.ticketSessions, [])
    assert.deepEqual(w.run(), [])
    assert.equal(w.started.length, 0)
  })

  it('is forgotten as before when its pull request is merged, its ticket is closed, or it was handed over', () => {
    const merged: PullRequestRead = { number: 9, state: 'merged', labels: [], checks: {} }
    const w = world([record(42)], { windows: [], pr: merged })
    assert.match(w.run().join('\n'), /app-42: the session has ended/)
    assert.deepEqual([w.started.length, readTicketSessions(w.p.ticketSessions).length], [0, 0])
    const closed = world([record(42)], { windows: [], read: { ...open, isOpen: false } })
    closed.run()
    assert.deepEqual([closed.started.length, readTicketSessions(closed.p.ticketSessions).length], [0, 0])
  })

  it('waits while the tracker cannot be read, and does not drop the record', () => {
    const w = world([record(42)], { windows: [] })
    const unread = { ...w.ports, tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => null, pullRequestOf: () => 'none' as const } }
    assert.deepEqual(endTicketSessions(config, unread, w.deps), [])
    assert.equal(readTicketSessions(w.p.ticketSessions).length, 1)
  })

  it('has its window closed and is started again when the window holds only a shell', () => {
    const w = world([record(42)], { windows: ['app-42'], shellOnly: ['app-42'] })
    const lines = w.run()
    assert.deepEqual(w.stopped, ['app-42'])
    assert.match(lines.join('\n'), /is started again/)
    assert.equal(w.started.length, 1)
  })

  it('is left alone while its window holds it', () => {
    const w = world([record(42)], { windows: ['app-42'], screens: { 'app-42': 'working\nesc to interrupt' } })
    assert.deepEqual(w.run(), [])
    assert.deepEqual([w.started.length, w.stopped.length], [0, 0])
  })

  it('starts one session again in a run, and the next at the following refresh', () => {
    const w = world([record(1), record(2)], { windows: [] })
    const first = w.run()
    assert.equal(w.started.length, 1)
    assert.match(first.join('\n'), /app-2: app#2 has stopped; it is started again at a later refresh/)
    w.run()
    assert.equal(w.started.length, 2)
  })

  it('is not started again while the machine is over its limits, and says why', () => {
    const limited = configOf({ dispatch: { machine: 'box', as: 'Alice' } })
    const w = world([record(42)], { windows: [], load: { freeMemoryMB: 100, freeDiskMB: 100_000, loadPerCpu: 0 } }, limited)
    assert.match(w.run().join('\n'), /has stopped; it is not started again while 100 MiB of memory is free/)
    assert.equal(w.started.length, 0)
  })

  it(`is not started a ${MOST_RESTARTS_PER_HOUR + 1}th time within an hour; the finding stands, and the start is allowed again after the hour`, () => {
    const recent = [5, 4, 3].map((minutes) => new Date(NOW.getTime() - minutes * 60_000).toISOString())
    const w = world([record(42, { restarts: recent })], { windows: [] })
    assert.match(w.run().join('\n'), /has stopped 3 times in the last hour/)
    assert.deepEqual(w.run(), [])
    assert.equal(w.started.length, 0)
    const findings = lintTicketDead(readTicketSessions(w.p.ticketSessions))
    assert.deepEqual(findings.map((one) => [one.rule, one.severity, one.subject]), [['M-TICKET-DEAD', 'high', 'app-42']])
    w.advance(61)
    assert.match(w.run().join('\n'), /is started again/)
    assert.deepEqual(lintTicketDead(readTicketSessions(w.p.ticketSessions)), [])
  })

  it('is marked stopped when it cannot be started again, and the mark goes when it runs', () => {
    const w = world([record(42)], { windows: [] })
    const refusing = { ...w.ports, members: { ...w.ports.members, start: () => { throw new Error('the host refused') } } }
    assert.match(endTicketSessions(config, refusing, w.deps).join('\n'), /could not be started again/)
    assert.equal(lintTicketDead(readTicketSessions(w.p.ticketSessions)).length, 1)
    const alive = world(readTicketSessions(w.p.ticketSessions), { windows: ['app-42'], screens: { 'app-42': 'working\nesc to interrupt' } })
    alive.run()
    assert.equal(lintTicketDead(readTicketSessions(alive.p.ticketSessions)).length, 0)
  })
})

describe('a window that shows a question', () => {
  const at = (screens: Record<string, string>) => world([record(42)], { windows: ['app-42'], screens })

  it('tells a question to choose from from a window at work or at rest', () => {
    assert.equal(showsChoice(TEACH), true)
    assert.equal(showsChoice(UNKNOWN), true)
    assert.equal(showsChoice('working\nesc to interrupt\n\u276f 1. next'), false)
    assert.equal(showsChoice('done\n\u276f '), false)
  })

  it('presses the keys of the known question after ten minutes of the same screen, and only once', () => {
    const w = at({ 'app-42': TEACH })
    assert.deepEqual(w.run(), [])
    w.advance(9)
    assert.deepEqual(w.run(), [])
    assert.deepEqual(w.pressed, [])
    w.advance(2)
    assert.match(w.run().join('\n'), /showed "Teach auto mode about your environment\?" for 11 minutes; pressed 2, Enter/)
    assert.deepEqual(w.pressed, ['app-42:2', 'app-42:Enter'])
    assert.equal(lintTicketPrompt(readTicketSessions(w.p.ticketSessions)).length, 0)
    w.advance(5)
    w.run()
    assert.equal(w.pressed.length, 2)
  })

  it('reports a question that is still there after its answer', () => {
    const w = at({ 'app-42': TEACH })
    w.run()
    w.advance(11)
    w.run()
    w.advance(11)
    assert.match(w.run().join('\n'), /nothing answers it/)
    assert.deepEqual(lintTicketPrompt(readTicketSessions(w.p.ticketSessions)).map((one) => [one.rule, one.severity]), [['M-TICKET-PROMPT', 'high']])
  })

  it('never answers a question it does not know, and reports it after ten minutes', () => {
    const w = at({ 'app-42': UNKNOWN })
    w.run()
    w.advance(11)
    assert.match(w.run().join('\n'), /has shown a question for 11 minutes and nothing answers it/)
    assert.deepEqual(w.pressed, [])
    assert.equal(lintTicketPrompt(readTicketSessions(w.p.ticketSessions)).length, 1)
    assert.deepEqual(w.run(), [])
  })

  it('answers a question the team set an answer for, and drops the record when the window moves on', () => {
    const own = configOf({ liveness: { promptMinutes: 3, answers: [{ contains: 'Allow this tool to run?', keys: ['Escape'] }] } })
    const w = world([record(42)], { windows: ['app-42'], screens: { 'app-42': UNKNOWN } }, own)
    w.run()
    w.advance(4)
    w.run()
    assert.deepEqual(w.pressed, ['app-42:Escape'])
    const moved = world(readTicketSessions(w.p.ticketSessions), { windows: ['app-42'], screens: { 'app-42': 'working\nesc to interrupt' } }, own)
    moved.run()
    assert.equal(readTicketSessions(moved.p.ticketSessions)[0]?.waiting, undefined)
  })

  it('starts the count again when the question changes', () => {
    const w = at({ 'app-42': UNKNOWN })
    w.run()
    w.advance(8)
    const screens = { 'app-42': UNKNOWN.replace('Allow this tool', 'Allow another tool') }
    const next = { ...w.ports, members: { ...w.ports.members, screen: (_s: string, name: string) => screens[name as 'app-42'] ?? null } }
    endTicketSessions(config, next, w.deps)
    w.advance(8)
    assert.deepEqual(endTicketSessions(config, next, w.deps), [])
  })
})

describe('launch.ticket.liveness in the configuration', () => {
  const raw = { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker' }
  it('takes the minutes and answers, and adds the known answer after the team\'s', () => {
    const parsed = parseTicket({ ...raw, liveness: { promptMinutes: 5, answers: [{ contains: 'Continue?', keys: ['y', 'Enter'] }] } })
    const settings = livenessOf(parsed?.liveness)
    assert.equal(settings.promptMinutes, 5)
    assert.deepEqual(settings.answers.map((one) => one.contains), ['Continue?', 'Teach auto mode about your environment?'])
    assert.equal(livenessOf(undefined).promptMinutes, 10)
    assert.equal(settings.ownerMinutes, 60)
  })

  it('takes the minutes after which the owner is told, from 1 to 1440', () => {
    assert.equal(livenessOf(parseTicket({ ...raw, liveness: { ownerMinutes: 45 } })?.liveness).ownerMinutes, 45)
    for (const ownerMinutes of [0, 1441, 1.5, '30']) assert.equal(parseTicket({ ...raw, liveness: { ownerMinutes } }), null)
  })

  it('refuses unknown keys, short or odd words, and keys that are not keys', () => {
    for (const liveness of [{ more: 1 }, { promptMinutes: 0 }, { answers: [{ contains: 'ab', keys: ['Enter'] }] }, { answers: [{ contains: 'Continue?', keys: [] }] }, { answers: [{ contains: 'Continue?', keys: ['C-c'] }] }, { answers: [{ contains: 'Continue?', keys: ['Enter'], more: 1 }] }, 'x']) {
      assert.equal(parseTicket({ ...raw, liveness }), null)
    }
  })
})

describe('an item In Progress that no session works on', () => {
  const dispatched = configOf({ dispatch: { machine: 'box', as: 'Alice' } })
  const items = [issue(42, { status: 'In Progress', assignee: 'Alice' }), issue(43, { status: 'In Progress', assignee: 'Bob' }), issue(44, { status: 'Next', assignee: 'Alice' }), issue(45, { status: 'In Progress', assignee: 'Alice' })]

  it('is kept with the time it was first seen, and the finding comes after an hour', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-orphans-')))
    watchOrphans(dispatched, snapshot(items), [record(45)], [], p.ticketOrphans, NOW)
    assert.deepEqual(readOrphans(p.ticketOrphans), { 'app#42': NOW.toISOString() })
    const later = new Date(NOW.getTime() + 30 * 60_000)
    watchOrphans(dispatched, snapshot(items), [record(45)], [], p.ticketOrphans, later)
    assert.deepEqual(lintTicketOrphans(readOrphans(p.ticketOrphans), later), [])
    const hour = new Date(NOW.getTime() + 61 * 60_000)
    watchOrphans(dispatched, snapshot(items), [record(45)], [], p.ticketOrphans, hour)
    assert.deepEqual(lintTicketOrphans(readOrphans(p.ticketOrphans), hour).map((one) => [one.rule, one.severity, one.subject]), [['M-TICKET-ORPHAN', 'medium', 'app#42']])
  })

  it('counts an item In Progress for a member an area names too', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-orphans-')))
    const withAreas = configOf({ dispatch: { machine: 'box', as: 'Alice' }, areas: [{ label: 'area:mobile', as: 'Bob' }] })
    watchOrphans(withAreas, snapshot(items), [record(45)], [], p.ticketOrphans, NOW)
    assert.deepEqual(Object.keys(readOrphans(p.ticketOrphans)), ['app#42', 'app#43'])
  })

  it('goes when a session or a window exists for it, or the team has no dispatch member', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-orphans-')))
    watchOrphans(dispatched, snapshot(items), [], [], p.ticketOrphans, NOW)
    assert.equal(Object.keys(readOrphans(p.ticketOrphans)).length, 2)
    watchOrphans(dispatched, snapshot(items), [record(42)], ['app-45'], p.ticketOrphans, NOW)
    assert.deepEqual(readOrphans(p.ticketOrphans), {})
    watchOrphans(config, snapshot(items), [], [], p.ticketOrphans, NOW)
    assert.deepEqual(readOrphans(p.ticketOrphans), {})
  })

  it('is looked at by the dispatch step of a refresh on the machine the team names', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-orphans-')))
    saveSnapshot(p, snapshot(items))
    const ports = fakePorts({ members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined } })
    const deps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
    dispatchTicket(dispatched, ports, deps, snapshot(items), () => true)
    assert.ok('app#42' in readOrphans(p.ticketOrphans))
  })
})
