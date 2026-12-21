import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { memberWorkerOf } from '../src/agency-runtime/ticket-worker.ts'
import { peopleOf } from '../src/agency-runtime/people.ts'
import { ticketWorkerRows } from '../src/team/worker-rows.ts'
import { ackCommand } from '../src/cli-commands.ts'
import type { Config } from '../src/config.ts'
import { lintNoSession, NO_SESSION_HOURS } from '../src/team/no-session.ts'
import type { StateMark } from '../src/team/state-log.ts'
import type { MemberState, SessionSignal } from '../src/team/types.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { ticketWorkerNames } from '../src/tickets/worker-names.ts'
import { config as base, NOW } from './helpers.ts'

const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const withTicket = (ticket: Record<string, unknown>, members: readonly string[]): Config => ({ ...base, members, launch: { tmuxSession: 't', members: {}, defaults: {}, ticket: { worktrees: '/w', repos: {}, agent: 'Shared', ...ticket } } }) as unknown as Config
const unknown = (name: string): MemberState => ({ name, state: 'unknown', since: null })
const mark = (name: string, hours: number): StateMark => ({ at: hoursAgo(hours), sessionId: `id-${name}`, name, state: 'idle' })
const session = (name: string, repo: string, number: number, member?: string): TicketSession => ({ name, ticket: { repo, number }, branch: `ticket/${name}`, base: 'main', worktree: `/w/${name}`, startedAt: hoursAgo(1), ...(member === undefined ? {} : { member }) })
const signal = (name: string, state: SessionSignal['state']): SessionSignal => ({ sessionId: `id-${name}`, name, state, since: hoursAgo(0.1), updatedAt: hoursAgo(0.1), isAlive: true, nameSince: hoursAgo(1) })

describe('ticketWorkerNames', () => {
  it('names dispatch.as, the members of the areas, and the shared agent', () => {
    const config = withTicket({ dispatch: { machine: 'box', as: 'AppWorker' }, areas: [{ label: 'web', as: 'WebWorker' }, { label: 'none' }] }, ['A'])
    assert.deepEqual([...ticketWorkerNames(config)].sort(), ['AppWorker', 'Shared', 'WebWorker'])
  })

  it('is empty for a team with no ticket sessions', () => {
    assert.equal(ticketWorkerNames({ ...base, members: ['A'] }).size, 0)
  })
})

describe('lintNoSession', () => {
  const config = withTicket({ dispatch: { machine: 'box', as: 'AppWorker' } }, ['Resident', 'AppWorker'])

  it('raises a resident member that was never seen', () => {
    const found = lintNoSession([unknown('Resident')], [], config, NOW)
    assert.deepEqual(found.map((one) => [one.rule, one.subject, one.severity]), [['T-NO-SESSION', 'Resident', 'medium']])
    assert.match(found[0]!.message, /was ever seen/)
    assert.match(found[0]!.fix ?? '', /member start Resident/)
    assert.match(found[0]!.fix ?? '', /ack T-NO-SESSION Resident --for 24h --reason/)
  })

  it('raises a resident member whose last session is older than the limit, with how long ago', () => {
    const found = lintNoSession([unknown('Resident')], [mark('Resident', NO_SESSION_HOURS + 5)], config, NOW)
    assert.equal(found.length, 1)
    assert.match(found[0]!.message, /29 hours ago/)
  })

  it('does not raise a member seen within the limit', () => {
    assert.deepEqual(lintNoSession([unknown('Resident')], [mark('Resident', NO_SESSION_HOURS - 1)], config, NOW), [])
  })

  it('does not raise the lead, which the finding is told to', () => {
    assert.deepEqual(lintNoSession([unknown('Lead')], [], { ...config, techlead: 'Lead', members: ['Lead', 'Resident'] }, NOW), [])
  })

  it('does not raise a ticket Worker, a member with a state, or a name that is not on the list', () => {
    const running: MemberState = { name: 'Resident', state: 'idle', since: hoursAgo(1) }
    assert.deepEqual(lintNoSession([unknown('AppWorker'), running, unknown('Stranger')], [], config, NOW), [])
  })
})

describe('the acknowledgement of T-NO-SESSION', () => {
  const ack = (hours: string): string => ackCommand({ acks: '/var/tmp/kk-tmp/none-acks.json' } as never, ['T-NO-SESSION', 'Resident'], { for: hours, reason: 'away' }, null, NOW)

  it('is refused beyond 24 hours', () => {
    assert.match(ack('25h'), /lasts at most 24 hours/)
  })
})

describe('memberWorkerOf', () => {
  const sessions = [session('app-1', 'app', 1, 'AppWorker'), session('web-2', 'web', 2, 'WebWorker')]

  it('is away, with no ticket session running, when none of its sessions is live', () => {
    const worker = memberWorkerOf('AppWorker', sessions, [])
    assert.deepEqual([worker.state, worker.status, worker.holding], ['away', 'No ticket session running', []])
  })

  it('shows the tickets of its own sessions only', () => {
    const worker = memberWorkerOf('AppWorker', sessions, [signal('app-1', 'busy'), signal('web-2', 'busy')])
    assert.deepEqual([worker.state, worker.status, worker.holding], ['working', 'Working on app#1', ['app#1']])
  })

  it('says that sessions run on another machine, without attributing them', () => {
    const report = { machine: 'far', sentAt: NOW.toISOString(), sessions: [{ name: 'x-9', ticket: 'app#9', state: 'busy' as const, since: null }] }
    const worker = memberWorkerOf('AppWorker', sessions, [], { reports: [report], now: NOW, staleMs: 600_000 })
    assert.deepEqual([worker.state, worker.status, worker.holding], ['away', 'Ticket sessions run on far', []])
  })

  it('does not count a report that is too old', () => {
    const report = { machine: 'far', sentAt: hoursAgo(2), sessions: [{ name: 'x-9', ticket: 'app#9', state: 'busy' as const, since: null }] }
    assert.equal(memberWorkerOf('AppWorker', sessions, [], { reports: [report], now: NOW, staleMs: 600_000 }).status, 'No ticket session running')
  })
})

describe('peopleOf with a Worker among the members', () => {
  it('shows the Worker in place of the member with no state, once', () => {
    const worker = memberWorkerOf('SWE2', [session('app-1', 'app', 1, 'SWE2')], [signal('app-1', 'busy')])
    const people = peopleOf([unknown('SWE2'), unknown('SWE3')], [], [], { ...base, members: ['SWE2', 'SWE3'] }, NOW, [worker])
    assert.equal(people.filter((person) => person.id === 'SWE2').length, 1)
    assert.deepEqual([people.find((person) => person.id === 'SWE2')?.state, people.find((person) => person.id === 'SWE2')?.status], ['working', 'Working on app#1'])
    assert.equal(people.find((person) => person.id === 'SWE3')?.state, 'away')
  })
})

describe('ticketWorkerRows', () => {
  const config = withTicket({ dispatch: { machine: 'box', as: 'AppWorker' } }, ['Resident', 'AppWorker'])
  const p = { ticketSessions: '/var/tmp/kk-tmp/none-sessions.json', remoteTicketSessions: '/var/tmp/kk-tmp/none-remote' } as never

  it('gives a row only to a Worker with no session of its own name', () => {
    const rows = ticketWorkerRows(p, config, [unknown('Resident'), unknown('AppWorker')], [], NOW)
    assert.deepEqual([...rows], [['AppWorker', 'away (no ticket session running)']])
  })

  it('gives none to a Worker that has a live session of its own name', () => {
    const running: MemberState = { name: 'AppWorker', state: 'busy', since: hoursAgo(1) }
    assert.equal(ticketWorkerRows(p, config, [running], [], NOW).size, 0)
  })

  it('gives none when the team runs no ticket sessions', () => {
    assert.equal(ticketWorkerRows(p, { ...base, members: ['A'] }, [unknown('A')], [], NOW).size, 0)
  })
})

describe('T-NO-SESSION in lintAll', () => {
  it('is raised with the findings of the team, and an acknowledgement holds it back', async () => {
    const { lintAll } = await import('../src/findings/lint.ts')
    const { snapshot } = await import('./helpers.ts')
    const config = withTicket({}, ['Resident'])
    const context = { members: [unknown('Resident')], acks: [], config, now: NOW, snapshot: { ...snapshot([]), fetchedAt: NOW.toISOString() } }
    assert.deepEqual(lintAll(context).active.map((one) => `${one.rule} ${one.subject}`), ['T-NO-SESSION Resident'])
    const acks = [{ rule: 'T-NO-SESSION', subject: 'Resident', until: hoursAgo(-1), reason: 'away', at: hoursAgo(0) }]
    assert.deepEqual(lintAll({ ...context, acks }).active, [])
  })
})
