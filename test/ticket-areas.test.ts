import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { itemNodeSelection } from '../src/adapters/github/item-node.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { LaunchPlan, PullRequestRead, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { areaBriefsOf, memberOf, parseAreas } from '../src/tickets/areas.ts'
import { readCapacity } from '../src/tickets/capacity.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { dispatchTicket } from '../src/tickets/dispatch.ts'
import { firstPrompt } from '../src/tickets/first-prompt.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { readTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { newlyHandedOver, turnOverTickets } from '../src/tickets/turnover.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-areas-'))
const worktrees = join(dir, 'tickets')
const brief = join(dir, 'guarded.txt')
writeFileSync(brief, 'Touch only src/auth/. No go before a red PASS at the head. The pull request goes to the lead.\n')
const webBrief = join(dir, 'web.txt')
writeFileSync(webBrief, 'Run the browser tests before you push.\n')
const GUARDED = 'Touch only src/auth/. No go before a red PASS at the head. The pull request goes to the lead.'
const WEB = 'Run the browser tests before you push.'
// The web area is listed first, so that a ticket of both areas shows that the guarded brief is never shadowed by the order of the list.
const areas = [{ label: 'area:web', as: 'Dan', brief: webBrief }, { label: 'area:guarded', as: 'Bob', brief }, { label: 'area:mobile', as: 'Carol' }]

function configOf(extra: { readonly ticket?: object; readonly wipLimit?: number } = {}): Config {
  const ticket = { worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 4, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'], dispatch: { machine: 'box', as: 'Alice' }, areas, ...extra.ticket }
  const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
  return parseConfig({ ...base, techlead: 'Lead', members: ['Alice', 'Bob', 'Carol', 'Dan'], wipLimit: extra.wipLimit ?? 10, launch }) as Config
}

const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const ready = (number: number, extra: Partial<BoardItem> = {}) => issue(number, { status: 'Next', ...extra })
const doing = (number: number) => issue(number, { status: 'In Progress', assignee: 'Dave' })

function world(items: readonly BoardItem[], labelsOf: (number: number) => readonly string[] = () => []) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-areas-state-')))
  saveSnapshot(p, snapshot(items))
  const started: LaunchPlan[] = []
  const made = new Set<string>()
  const written: string[] = []
  const prs = new Map<string, PullRequestRead>()
  const windows = new Set<string>(['home'])
  const ports_ = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: { windows: () => [...windows], start: (_s: string, plan: LaunchPlan) => void (started.push(plan), windows.add(plan.name)), stop: (_s: string, name: string) => void windows.delete(name), screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: (_repo: string, number: number) => ({ ...open, labels: labelsOf(number) }), pullRequestOf: (_repo: string, branch: string) => prs.get(branch) ?? 'none' },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (d) => (made.has(d) ? 'clean' : null) }),
    machine: { read: () => ({ freeMemoryMB: 8192, freeDiskMB: 100_000, loadPerCpu: 0.5 }) },
  })
  const ports = { ...ports_, writer: { ...ports_.writer, assign: (it: BoardItem, who: string) => void written.push(`assign ${it.number} ${who}`), setStatus: () => undefined } }
  let time = NOW.getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (ms) => void (time += ms), signals: () => [1, 2, 3, 4, 5, 6, 7, 8].map((n) => signal(`app-${n}`)), machine: 'box' }
  return { p, started, written, prs, ports, deps, items }
}

const names = (p: ReturnType<typeof paths>) => readTicketSessions(p.ticketSessions).map((one: TicketSession) => one.name)
const session = (name: string, isHandedOver = false): TicketSession => ({ name, ticket: { repo: 'app', number: Number(name.slice(4)) }, branch: `ticket/${name}`, base: 'main', worktree: join(worktrees, name), startedAt: NOW.toISOString(), ...(isHandedOver ? { isHandedOver } : {}) })

describe('launch.ticket.areas in the configuration', () => {
  const raw = { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker' }

  it('takes a label with a member, a brief, or both', () => {
    assert.deepEqual(parseTicket({ ...raw, areas: [{ label: 'area:a', as: 'Bob' }, { label: 'area:b', brief: '~/briefs/b.txt' }] })?.areas, [{ label: 'area:a', as: 'Bob' }, { label: 'area:b', brief: '~/briefs/b.txt' }])
  })

  it('refuses an empty list, an entry with neither member nor brief, an unknown key, a relative brief, and a label listed twice', () => {
    const cases: readonly unknown[] = [[], [{ label: 'a' }], [{ label: 'a', as: 'Bob', more: 1 }], [{ label: 'a', brief: 'rel.txt' }], [{ label: 'a', as: 'Bob' }, { label: 'A', as: 'Carol' }], [{ as: 'Bob' }], 'a']
    for (const value of cases) {
      assert.equal(parseAreas(value), null)
      assert.equal(parseTicket({ ...raw, areas: value }), null)
    }
  })

  it('names the member of the first area whose label the ticket carries, without case, and the default otherwise', () => {
    assert.equal(memberOf(areas, ['bug', 'Area:Mobile', 'area:guarded'], 'Alice'), 'Bob')
    assert.equal(memberOf(areas, ['area:guarded', 'area:web'], 'Alice'), 'Dan')
    assert.equal(memberOf(areas, ['area:mobile'], 'Alice'), 'Carol')
    assert.equal(memberOf(areas, ['bug'], 'Alice'), 'Alice')
    assert.equal(memberOf(undefined, ['area:mobile'], 'Alice'), 'Alice')
  })

  it('reads the brief of the ticket\'s area, and names a brief that cannot be read or is empty', () => {
    assert.deepEqual(areaBriefsOf(areas, ['area:guarded']), [{ label: 'area:guarded', text: GUARDED }])
    assert.deepEqual(areaBriefsOf(areas, ['area:mobile']), [])
    assert.deepEqual(areaBriefsOf(areas, undefined), [])
    assert.match((areaBriefsOf([{ label: 'x', brief: '/nowhere/b.txt' }], ['x']) as { problem: string }).problem, /cannot be read: \/nowhere\/b.txt/)
    assert.match((areaBriefsOf([{ label: 'x', brief: '/b.txt' }], ['x'], () => '  \n') as { problem: string }).problem, /is empty/)
  })

  it('gives a ticket of several areas the brief of every one, in the order of the list, so that no brief is shadowed by another listed before it', () => {
    assert.deepEqual(areaBriefsOf(areas, ['area:guarded', 'area:web']), [{ label: 'area:web', text: WEB }, { label: 'area:guarded', text: GUARDED }])
    assert.match((areaBriefsOf([{ label: 'web', brief: webBrief }, { label: 'x', brief: '/nowhere/b.txt' }], ['web', 'x']) as { problem: string }).problem, /cannot be read: \/nowhere\/b.txt/)
  })

  it('puts the brief into the first message, before the ticket, as the team\'s own words', () => {
    const text = firstPrompt({ ticket: { ref: { repo: 'app', number: 5 }, title: 't', body: 'b', comments: [] }, branch: 'ticket/app-5', base: 'main', areas: [{ label: 'area:web', text: WEB }, { label: 'area:guarded', text: GUARDED }] })
    assert.match(text, /carries the label "area:web".*\nRun the browser tests/s)
    assert.match(text, /carries the label "area:guarded".*\nTouch only src\/auth\/\. No go before a red PASS at the head\. The pull request goes to the lead\./s)
    assert.ok(text.indexOf('Touch only') < text.indexOf('The ticket, as written'))
  })
})

describe('the dispatch with areas', () => {
  it('takes a ticket of an area for the member the area names, and gives its session the brief', () => {
    const w = world([ready(5, { labels: ['area:guarded'], priority: 'high' })], (number) => (number === 5 ? ['area:guarded'] : []))
    assert.match(dispatchTicket(configOf(), w.ports, w.deps, snapshot(w.items), () => true).join('\n'), /^app-5: started/)
    assert.deepEqual(w.written, ['assign 5 Bob'])
    assert.match(w.started[0]?.argv.join('\n') ?? '', /No go before a red PASS at the head/)
  })

  it('takes a ticket of two areas for the member of the first, and gives its session both briefs', () => {
    const labels = ['area:guarded', 'area:web']
    const w = world([ready(5, { labels })], () => labels)
    assert.match(dispatchTicket(configOf(), w.ports, w.deps, snapshot(w.items), () => true).join('\n'), /^app-5: started/)
    assert.deepEqual(w.written, ['assign 5 Dan'])
    const message = w.started[0]?.argv.join('\n') ?? ''
    assert.ok(message.includes(GUARDED) && message.includes(WEB))
  })

  it('reads the labels of the board\'s issues when the team has areas, which the take for a member needs', () => {
    const plain = configOf({ ticket: { areas: undefined } })
    assert.doesNotMatch(itemNodeSelection(plain), /labels\(first:20\)/)
    assert.match(itemNodeSelection(configOf()), /labels\(first:20\)/)
  })

  it('takes a ticket already assigned to its area\'s member, and leaves one assigned to another', () => {
    const w = world([ready(5, { labels: ['area:mobile'], assignee: 'Carol' }), ready(6, { labels: ['area:mobile'], assignee: 'Alice' })])
    dispatchTicket(configOf(), w.ports, w.deps, snapshot(w.items), () => true)
    assert.deepEqual(names(w.p), ['app-5'])
  })

  it('does not start a session of an area whose brief cannot be read', () => {
    const missing = configOf({ ticket: { areas: [{ label: 'area:guarded', as: 'Bob', brief: join(dir, 'nowhere.txt') }] } })
    const w = world([ready(5, { labels: ['area:guarded'] })], () => ['area:guarded'])
    assert.match(dispatchTicket(missing, w.ports, w.deps, snapshot(w.items), () => true).join('\n'), /not started: the brief of the area "area:guarded" cannot be read/)
    assert.deepEqual([names(w.p), w.started.length], [[], 0])
  })
})

describe('the dispatch and the In Progress limit', () => {
  it('starts nothing while In Progress is at wipLimit, refuses no ticket for it, and is not stalled', () => {
    const w = world([ready(5), doing(20), doing(21)])
    assert.deepEqual(dispatchTicket(configOf({ wipLimit: 2 }), w.ports, w.deps, snapshot(w.items), () => true), [])
    assert.deepEqual(names(w.p), [])
    const kept = readCapacity(w.p.ticketCapacity)
    assert.equal(kept?.since, null)
    assert.match(kept?.why ?? '', /2 items are In Progress, at the limit of 2 \(wipLimit\)/)
    assert.deepEqual(readTicketSessions(w.p.ticketSessions), [])
  })

  it('counts a running session whose item the board does not show In Progress (its take was not written), so the next refresh does not start past wipLimit', () => {
    const items = [ready(1), ready(5), doing(20)]
    const w = world(items)
    writeFileSync(w.p.ticketSessions, JSON.stringify([session('app-1')]))
    assert.deepEqual(dispatchTicket(configOf({ wipLimit: 2 }), w.ports, w.deps, snapshot(items), () => true), [])
    assert.deepEqual(names(w.p), ['app-1'])
    assert.match(readCapacity(w.p.ticketCapacity)?.why ?? '', /2 items are In Progress, at the limit of 2 \(wipLimit\)/)
  })
})

describe('the next ticket when a session hands over', () => {
  it('counts the sessions that went from going to handed over', () => {
    const before = [session('app-1'), session('app-2'), session('app-3', true)]
    const after = [session('app-1', true), session('app-2'), session('app-3', true), session('app-4', true)]
    assert.equal(newlyHandedOver(before, after), 1)
  })

  it('starts one ticket for each session handed over, in the order of priority, within the room under wipLimit', () => {
    const items = [ready(5), ready(6, { priority: 'high' }), ready(7, { priority: 'highest' }), ready(8)]
    const w = world(items)
    const lines = dispatchTicket(configOf(), w.ports, w.deps, snapshot(items), () => true, 3)
    assert.deepEqual(names(w.p), ['app-7', 'app-6', 'app-5'])
    assert.equal(lines.length, 3)
    const tight = world([...items, doing(20), doing(21)])
    dispatchTicket(configOf({ wipLimit: 4 }), tight.ports, tight.deps, snapshot(tight.items), () => true, 3)
    assert.deepEqual(names(tight.p), ['app-7', 'app-6'])
  })

  it('at a refresh, ends the sessions whose pull requests are handed over and starts as many next tickets by priority in their place', () => {
    const items = [ready(5), ready(6, { priority: 'high' }), ready(7)]
    const w = world(items)
    writeFileSync(w.p.ticketSessions, JSON.stringify([session('app-1'), session('app-2')]))
    const ports = { ...w.ports, members: { ...w.ports.members, windows: () => ['home', 'app-1', 'app-2', ...w.started.map((one) => one.name)] } }
    for (const name of ['app-1', 'app-2']) w.prs.set(`ticket/${name}`, { number: 11, state: 'open', labels: ['merge-ready'], checks: { 'pr-result': 'success' } })
    const lines = turnOverTickets(configOf(), ports, w.deps, snapshot(items), () => true)
    assert.match(lines.join('\n'), /^app-1: app#1 is over \(handed over\)/)
    assert.deepEqual(names(w.p), ['app-1', 'app-2', 'app-6', 'app-5'])
    assert.deepEqual(readTicketSessions(w.p.ticketSessions).map((one) => one.isHandedOver === true), [true, true, false, false])
  })
})
