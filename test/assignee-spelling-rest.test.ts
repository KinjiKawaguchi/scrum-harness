import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { peopleOf } from '../src/agency-runtime/people.ts'
import { epicViews } from '../src/alerts/epic.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { continueIdle } from '../src/members/continue.ts'
import type { WatchdogDeps } from '../src/members/lifecycle.ts'
import { parseLaunch } from '../src/members/config.ts'
import { leftOutOfCount, viewStandby, waitedByMember, type Standby } from '../src/members/standby.ts'
import { paths } from '../src/store.ts'
import { readyTickets } from '../src/tickets/dispatch-ready.ts'
import { lintTicketState } from '../src/tickets/rules.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { busy, child, enabled, epic } from './alerts-fixtures.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-spelling-ticket-'))
const ticketTeam = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket: { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'], dispatch: { machine: 'box', as: 'Alice' } } } }) as Config
const ticket = ticketTeam.launch?.ticket as NonNullable<NonNullable<Config['launch']>['ticket']>
const ready = (number: number, assignee: string) => issue(number, { status: 'Next', assignee })
const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()

describe('an assignee the board spells in another case is the same person, in the places that read who holds what', () => {
  it('shows the member as working on the item the board holds for them under that spelling', () => {
    const items = [issue(7, { status: 'In Progress', assignee: 'swe1' })]
    const people = peopleOf([{ name: 'SWE1', state: 'busy', since: minutesAgo(5) }], items, [], base, NOW)
    assert.match(JSON.stringify(people.find((one) => one.kind === 'agent' && one.id.endsWith('SWE1')) ?? people), /Working on app#7/)
  })

  it('takes a busy member as the one moving an Epic whose child the board holds under that spelling', () => {
    const items = [epic(), child(101, { status: 'In Progress', assignee: 'swe1' })]
    assert.deepEqual(epicViews(snapshot(items), [busy('SWE1')], enabled).map((view) => view.movers), [['SWE1']])
    assert.deepEqual(epicViews(snapshot([epic(), child(101, { status: 'In Progress', assignee: 'swe2' })]), [busy('SWE1')], enabled).map((view) => view.movers), [[]])
  })

  it('takes a member as the holder of a running session\'s item, and a login as no member', () => {
    const session = { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: '/wt/app-42', startedAt: '2026-10-08T05:00:00.000Z' }
    assert.deepEqual(lintTicketState([session], snapshot([issue(42, { status: 'In Progress', assignee: 'swe1' })]), base), [])
    assert.equal(lintTicketState([session], snapshot([issue(42, { status: 'In Progress', assignee: 'swe9' })]), base).length, 1)
  })

  it('hands a ticket Worker an item the board assigns to it under that spelling, and not an item of another person', () => {
    const items = [ready(5, 'ALICE'), ready(6, 'Bob')]
    assert.deepEqual(readyTickets(snapshot(items), ticketTeam, ticket, () => 'Alice', [], []).map((one) => one.item.number), [5])
  })

  it('ends a plain standby when the member holds an item under that spelling, and leaves out the one issue it waits for', () => {
    const mark: Standby = { name: 'SWE1', reason: 'idle', since: minutesAgo(30), by: 'TechLead' }
    assert.deepEqual(viewStandby([mark], snapshot([issue(1, { status: 'Next', assignee: 'swe1' })]), base, NOW).ended.map((one) => one.why), ['item'])
    const waits: Standby = { ...mark, reason: 'waits for app#5', waitsFor: 'app#5' }
    assert.deepEqual([...leftOutOfCount([waits], snapshot([issue(5, { status: 'In Progress', assignee: 'swe1' })]), base, NOW)], ['app#5'])
    const requestWait: Standby = { ...mark, reason: 'waits for r-20261008-060000-aaaa', waitsFor: 'r-20261008-060000-aaaa' }
    assert.deepEqual([...waitedByMember([requestWait], snapshot([issue(5, { status: 'In Progress', assignee: 'swe1' })]), base, 'SWE1', NOW)], ['app#5'])
  })

  it('names the issues a Codex member holds under that spelling when it is told to go on', () => {
    const config: Config = { ...base, techlead: 'TechLead', members: ['CodexA'], launch: parseLaunch({ tmuxSession: 'team', members: { CodexA: { dir: tmpdir(), product: 'codex', continuation: { text: 'Continue.', afterMinutes: 10 } } } }) }
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-spelling-rest-')))
    saveSnapshot(p, snapshot([issue(7, { status: 'In Progress', assignee: 'codexa' })]))
    const signal: SessionSignal = { sessionId: 's-CodexA', name: 'CodexA', state: 'idle', since: minutesAgo(15), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null }
    const deps: WatchdogDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [signal] }
    const ports = fakePorts({ members: { windows: () => ['CodexA'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined } })
    assert.match(continueIdle(config, ports, deps, true).join(' '), /app#7 In Progress/)
  })
})
