import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readLaunch } from '../src/members/config.ts'
import { DEFAULT_MAX_TICKET_SESSIONS, parseTicket } from '../src/tickets/config.ts'
import { withoutSession, withSession, type TicketSession } from '../src/tickets/sessions.ts'
import { ticketLines } from '../src/tickets/team-lines.ts'

const valid = { worktrees: '/work/tickets', repos: { app: '/work/app', 'acme/web': '~/code/web' }, agent: 'AppWorker' }

describe('the launch.ticket section', () => {
  it('takes the paths and the worker identity, with 6 sessions at most and no handoff unless it says so', () => {
    assert.deepEqual(parseTicket(valid), { ...valid, branchPrefix: 'ticket/', daemonLogins: [], maxSessions: DEFAULT_MAX_TICKET_SESSIONS, requiredChecks: [] })
    assert.equal(DEFAULT_MAX_TICKET_SESSIONS, 6)
    assert.deepEqual(parseTicket({ ...valid, maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }), { ...valid, branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] })
  })

  it('takes a branch prefix of folders ending in a slash, or none, and refuses one git would not take', () => {
    assert.equal(parseTicket({ ...valid, branchPrefix: 'work/ticket/' })?.branchPrefix, 'work/ticket/')
    assert.equal(parseTicket({ ...valid, branchPrefix: '' })?.branchPrefix, '')
    for (const bad of ['ticket', '/ticket/', 'a//b/', '../x/', 'a b/', '-x/', 1, null]) assert.equal(parseTicket({ ...valid, branchPrefix: bad }), null, JSON.stringify(bad))
  })

  it('takes the logins of the merge daemon, and refuses what is not a login', () => {
    assert.deepEqual(parseTicket({ ...valid, daemonLogins: ['merge-daemon', 'Ci-Bot[bot]'] })?.daemonLogins, ['merge-daemon', 'Ci-Bot[bot]'])
    for (const bad of ['merge-daemon', [''], ['-x'], ['a b'], ['a/b'], [1], ['x'.repeat(41)], [null]]) assert.equal(parseTicket({ ...valid, daemonLogins: bad }), null, JSON.stringify(bad))
  })

  it('refuses a key it does not know, a path that is not absolute, and a value of the wrong shape', () => {
    const bad: readonly unknown[] = [
      null, [], { ...valid, extra: 1 }, { ...valid, worktrees: 'tickets' }, { ...valid, repos: {} }, { ...valid, repos: { app: 'relative' } }, { ...valid, repos: { '../x': '/a' } },
      { ...valid, agent: '' }, { ...valid, agent: 'a b' }, { ...valid, maxSessions: 0 }, { ...valid, maxSessions: 51 }, { ...valid, maxSessions: 1.5 },
      { ...valid, handoffLabel: '' }, { ...valid, requiredChecks: 'pr-result' }, { ...valid, requiredChecks: [1] }, { worktrees: valid.worktrees, repos: valid.repos },
    ]
    for (const one of bad) assert.equal(parseTicket(one), null, JSON.stringify(one))
  })

  it('is read with the launch section, and a wrong one turns the feature off with a sentence that names the key', () => {
    const base = { tmuxSession: 'team', members: {}, defaults: {} }
    assert.equal(readLaunch({ ...base, ticket: valid }).launch?.ticket?.agent, 'AppWorker')
    const wrong = readLaunch({ ...base, ticket: { ...valid, agent: '' } })
    assert.equal(wrong.launch?.ticket, undefined)
    assert.match(wrong.problems.map((problem) => problem.text).join('\n'), /launch\.ticket is not valid.*it takes worktrees/)
    assert.equal(readLaunch(base).launch?.ticket, undefined)
  })
})

describe('the record of the ticket sessions', () => {
  const one = (name: string): TicketSession => ({ name, ticket: { repo: 'app', number: 1 }, branch: name, base: 'main', worktree: `/w/${name}`, startedAt: '2026-12-05T00:00:00.000Z' })

  it('adds a session, replaces one of the same name, and takes one out, without changing the record it was given', () => {
    const first = [one('app-1')]
    const added = withSession(first, one('app-2'))
    assert.deepEqual(added.map((session) => session.name), ['app-1', 'app-2'])
    assert.deepEqual(withSession(added, { ...one('app-1'), base: 'dev' }).map((session) => `${session.name}:${session.base}`), ['app-2:main', 'app-1:dev'])
    assert.deepEqual(withoutSession(added, 'app-1').map((session) => session.name), ['app-2'])
    assert.equal(first.length, 1)
  })
})

describe('scrum team and the ticket sessions', () => {
  const now = new Date('2026-12-05T01:00:00.000Z')
  const session = (name: string, startedAt: string): TicketSession => ({ name, ticket: { owner: 'acme', repo: 'app', number: 42 }, branch: `feat/${name}`, base: 'main', worktree: `/w/${name}`, startedAt })

  it('lists them under the standing members, with the ticket, the branch and how long each has run, and says nothing when there are none', () => {
    assert.deepEqual(ticketLines([], now), [])
    assert.deepEqual(ticketLines([session('app-42', '2026-12-05T00:10:00.000Z'), session('app-43', '2026-12-05T01:05:00.000Z')], now), [
      '',
      'Ticket sessions:',
      'app-42\tticket acme/app#42\tfeat/app-42\t50 min',
      'app-43\tticket acme/app#42\tfeat/app-43\t0 min',
    ])
  })

  it('says of a session that was handed over to the merge daemon that it is, in place of the time it has run', () => {
    assert.deepEqual(ticketLines([{ ...session('app-42', '2026-12-05T00:10:00.000Z'), isHandedOver: true }], now).slice(2), ['app-42\tticket acme/app#42\tfeat/app-42\thanded over to the merge daemon'])
  })
})

describe('the daemonStart key', () => {
  const valid = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker' }

  it('takes the start of the daemon\'s comment, without the white space around it, and refuses one that is empty or has a line break', () => {
    assert.equal(parseTicket({ ...valid, daemonStart: ' The merge daemon ' })?.daemonStart, 'The merge daemon')
    assert.equal(parseTicket(valid)?.daemonStart, undefined)
    for (const bad of ['', '  ', 'a\nb', 1, null, 'x'.repeat(81)]) assert.equal(parseTicket({ ...valid, daemonStart: bad }), null, JSON.stringify(bad))
  })
})
