import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { saveRemoteReport } from '../src/tickets/remote-report.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

const session = (number: number): TicketSession => ({
  name: `app-${number}`,
  ticket: { repo: 'app', number },
  branch: `ticket/app-${number}`,
  base: 'main',
  worktree: `/wt/app-${number}`,
  startedAt: '2026-10-08T05:00:00.000Z',
})

/** Two teams of a machine side by side that read the same board copy: `mine`, and `epic-9` that runs a session for app#42. */
function machine(items: Parameters<typeof snapshot>[0], otherRefreshedMinutesAgo = 1) {
  const root = mkdtempSync(join(tmpdir(), 'scrum-held-other-'))
  const mine = paths(join(root, 'mine'))
  const other = paths(join(root, 'epic-9'))
  for (const p of [mine, other]) {
    mkdirSync(join(p.dir, 'cache'), { recursive: true })
    writeFileSync(join(p.dir, 'config.json'), '{}')
    saveSnapshot(p, snapshot(items))
  }
  saveTicketSessions(other.ticketSessions, [session(42)])
  const refreshedAt = new Date(NOW.getTime() - otherRefreshedMinutesAgo * 60_000)
  utimesSync(other.snapshot, refreshedAt, refreshedAt)
  const found = (rule: string) => () => lintAll(loadContext(mine, config, NOW, fakePorts().sessions)).active.filter((one) => one.rule === rule).map((one) => one.subject)
  return { root, rules: found('B-DOING-NO-ASSIGNEE'), many: found('B-DOING-MANY') }
}

describe('the assignee rules of the board and the ticket sessions of the other teams of the machine', () => {
  it('is not said for an item a running session of another team works on: that team says its state (M-TICKET-STATE)', () => {
    assert.deepEqual(machine([issue(42, { status: 'In Progress', assignee: null })]).rules(), [])
  })

  it('is still said for an item that no session of any team works on', () => {
    assert.deepEqual(machine([issue(42, { status: 'In Progress', assignee: null }), issue(43, { status: 'In Progress', assignee: null })]).rules(), ['app#43'])
  })

  it('does not trust the records of a team whose refresh has not written its board copy for an hour: a session that ended there may still be in them', () => {
    assert.deepEqual(machine([issue(42, { status: 'In Progress', assignee: null })], 61).rules(), ['app#42'])
    assert.deepEqual(machine([issue(42, { status: 'In Progress', assignee: null })], 59).rules(), [])
  })

  it('does not count an item a session of another team works on in what a person holds (B-DOING-MANY), and counts the others', () => {
    const doing = (number: number, assignee: string) => issue(number, { status: 'In Progress', assignee })
    assert.deepEqual(machine([doing(42, config.techlead), doing(43, config.techlead)]).many(), [], 'one item of the two is held by a session: the lead holds one')
    assert.deepEqual(machine([doing(42, config.techlead), doing(43, config.techlead), doing(44, config.techlead)]).many(), [config.techlead])
  })

  describe('and the reports of other machines', () => {
    const report = (minutesAgo: number, ticket = 'app#44') => ({ machine: 'far', sentAt: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(), sessions: [{ name: 'app-44', ticket, state: 'busy' as const, since: null }] })
    const world = () => machine([issue(44, { status: 'In Progress', assignee: null })])

    it('are not said for an item a fresh report names, for this team or a team beside it', () => {
      for (const where of ['mine', 'epic-9'] as const) {
        const w = world()
        saveRemoteReport(join(w.root, where, 'cache', 'remote-ticket-sessions'), report(1))
        assert.deepEqual(w.rules(), [], where)
        assert.deepEqual(w.many(), [], where)
      }
    })

    it('say nothing of an item once the report is old (the team\'s own limit, and an hour at most), or names another ticket', () => {
      const old = world()
      saveRemoteReport(join(old.root, 'mine', 'cache', 'remote-ticket-sessions'), report(11))
      assert.deepEqual(old.rules(), ['app#44'])
      const other = world()
      saveRemoteReport(join(other.root, 'mine', 'cache', 'remote-ticket-sessions'), report(1, 'app#45'))
      assert.deepEqual(other.rules(), ['app#44'])
    })
  })
})
