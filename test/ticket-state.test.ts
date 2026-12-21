import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { lintTicketState } from '../src/tickets/rules.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { config, issue, snapshot } from './helpers.ts'

const session = (number: number, extra: Partial<TicketSession> = {}): TicketSession => ({
  name: `app-${number}`,
  ticket: { repo: 'app', number },
  branch: `ticket/app-${number}`,
  base: 'main',
  worktree: `/wt/app-${number}`,
  startedAt: '2026-10-08T05:00:00.000Z',
  ...extra,
})
const lint = (sessions: readonly TicketSession[], items: Parameters<typeof snapshot>[0]) => lintTicketState(sessions, snapshot(items), config)
const member = config.members[0] ?? 'SWE1'

describe('M-TICKET-STATE', () => {
  it('is silent for a running session whose item is In Progress and held by a member', () => {
    assert.deepEqual(lint([session(42)], [issue(42, { status: 'In Progress', assignee: member })]), [])
  })

  it('names a running session whose item is not In Progress, with the command that takes it', () => {
    const found = lint([session(42)], [issue(42, { status: 'Next', assignee: member })])
    assert.equal(found.length, 1)
    assert.equal(found[0]?.subject, 'app-42')
    assert.match(found[0]?.message ?? '', /The session app-42 is running for app#42, but its item is Next, not In Progress/)
    assert.match(found[0]?.fix ?? '', /board take app#42 --as <the member who works on it> --status-only/)
    assert.match(lint([session(42, { member: 'AppWorker' })], [issue(42, { status: 'Backlog' })])[0]?.fix ?? '', /board take app#42 --as AppWorker --status-only/)
    assert.match(lint([session(42)], [issue(42, { status: null })])[0]?.message ?? '', /its item is without a Status/)
  })

  it('names a running session whose item is held by someone who is no member, or by nobody', () => {
    assert.match(lint([session(42)], [issue(42, { status: 'In Progress', assignee: 'someone-login' })])[0]?.message ?? '', /assigned to someone-login, who is no member of the team/)
    assert.match(lint([session(42)], [issue(42, { status: 'In Progress', assignee: null })])[0]?.message ?? '', /has no assignee on the board/)
    const noOption = lint([session(42, { member: 'AppWorker' })], [issue(42, { status: 'In Progress', assignee: null })])[0]?.fix ?? ''
    assert.doesNotMatch(noOption, /--status-only/)
    assert.match(noOption, /add the option for AppWorker to the board's Assigned to field.*, then .*board take app#42 --as AppWorker/)
  })

  it('leaves alone a session that has stopped, ended or been handed over, an item that is closed, and an item that is not on the board', () => {
    const wrong = [issue(42, { status: 'Next', assignee: null })]
    assert.deepEqual(lint([session(42, { deadSince: '2026-10-08T06:00:00.000Z' })], wrong), [])
    assert.deepEqual(lint([session(42, { keptWorktreeSince: '2026-10-08T06:00:00.000Z' })], wrong), [])
    assert.deepEqual(lint([session(42, { isHandedOver: true })], wrong), [])
    assert.deepEqual(lint([session(42)], [issue(42, { status: 'Next', state: 'CLOSED' })]), [])
    assert.deepEqual(lint([session(42)], [issue(7, { status: 'Next' })]), [])
  })

  it('matches the item by repository and number, and by owner when the ticket names one', () => {
    const wrong = [issue(42, { status: 'Next' })]
    assert.equal(lint([session(42, { ticket: { repo: 'app', number: 42, owner: 'example-org' } })], wrong).length, 1)
    assert.deepEqual(lint([session(42, { ticket: { repo: 'app', number: 42, owner: 'other-org' } })], wrong), [])
    assert.deepEqual(lint([session(42, { ticket: { repo: 'tools', number: 42 } })], wrong), [])
  })

  it('is silent with no board copy', () => {
    assert.deepEqual(lintTicketState([session(42)], null, config), [])
  })
})
