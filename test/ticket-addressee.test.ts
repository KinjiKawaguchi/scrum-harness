import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { BoardItem, Snapshot } from '../src/board/types.ts'
import { makeFinding, type Finding } from '../src/findings/types.ts'
import { addressTickets, ticketTeam } from '../src/tickets/addressee.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { issue, snapshot } from './helpers.ts'

const items: readonly BoardItem[] = [
  issue(100, { team: 'web', status: 'Next' }),
  issue(101, { team: null, status: 'Next' }),
  issue(1, { team: 'api', epic: 'app#100', status: 'In Progress' }),
  issue(2, { team: null, epic: 'app#100', status: 'In Progress' }),
  issue(3, { team: 'api', epic: 'app#101', status: 'In Progress' }),
  issue(4, { team: null, epic: 'app#101', status: 'In Progress' }),
  issue(5, { team: null, status: 'In Progress' }),
]
const board = snapshot(items) as Snapshot
const session = (number: number): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: 'b', base: 'main', worktree: '/w', startedAt: '2026-10-08T05:00:00.000Z' })
const sessions = [1, 2, 3, 4, 5].map(session)
const dead = (number: number): Finding => makeFinding({ rule: 'M-TICKET-DEAD', subject: `app-${number}`, severity: 'high', message: `The session for app#${number} has stopped` })
const subjectsFor = (found: readonly Finding[]): Record<string, string | undefined> => Object.fromEntries(found.map((one) => [one.subject, one.team]))

describe('the team a ticket is for', () => {
  const at = (number: number): BoardItem => items.find((item) => item.number === number) as BoardItem
  it('is the team value of its Epic, before its own', () => {
    assert.equal(ticketTeam(at(1), items), 'web')
    assert.equal(ticketTeam(at(2), items), 'web')
  })

  it('is its own team value where its Epic has none', () => {
    assert.equal(ticketTeam(at(3), items), 'api')
  })

  it('is none where neither has one: the team that started the session', () => {
    assert.equal(ticketTeam(at(4), items), null)
    assert.equal(ticketTeam(at(5), items), null)
  })
})

describe('the findings of the tickets of a team', () => {
  it('carry the team a ticket is for, and say so in their words, where it is another team than the one that raises them', () => {
    const found = addressTickets([1, 2, 3, 4, 5].map(dead), sessions, board, null)
    assert.deepEqual(subjectsFor(found), { 'app-1': 'web', 'app-2': 'web', 'app-3': 'api', 'app-4': undefined, 'app-5': undefined })
    assert.match(found[0]?.message ?? '', /\(for team web\)$/)
    assert.equal(found[3]?.message, 'The session for app#4 has stopped')
  })

  it('are the team\'s own where the ticket is for the team that raises them', () => {
    const found = addressTickets([1, 2, 3].map(dead), sessions, board, 'web')
    assert.deepEqual(subjectsFor(found), { 'app-1': undefined, 'app-2': undefined, 'app-3': 'api' })
  })

  it('are found by the label of a ticket that no session works on, and by it only for the rules about tickets', () => {
    const orphan = makeFinding({ rule: 'M-TICKET-ORPHAN', subject: 'app#1', severity: 'medium', message: 'no session' })
    const other = makeFinding({ rule: 'B-DOING-NO-ASSIGNEE', subject: 'app#1', severity: 'medium', message: 'no assignee' })
    const found = addressTickets([orphan, other], [], board, null)
    assert.equal(found[0]?.team, 'web')
    assert.equal(found[1]?.team, undefined)
  })

  it('stay as they are where the board is not known', () => {
    const found = [dead(1)]
    assert.deepEqual(addressTickets(found, sessions, null, null), found)
  })
})
