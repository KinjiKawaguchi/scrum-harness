import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import { lintAll } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { claimItem } from '../src/tickets/claim.ts'
import { readyTickets } from '../src/tickets/dispatch-ready.ts'
import { parseTicket } from '../src/tickets/config.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { readyUnassigned } from '../src/team/staffing.ts'
import { EVERY_ISSUE } from '../src/tickets/scope.ts'
import { fakePorts } from './fake-ports.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

// The board's Assigned to field has no option for this Worker, so the script that writes it fails.
const WORKER = 'Epic1538Worker'
const NO_OPTION = `no such option: ${WORKER}`
const next = (number: number): BoardItem => issue(number, { status: 'Next', priority: 'high' })

function world(writer: { assignFails: boolean; statusFails?: boolean }) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-worker-option-')))
  saveSnapshot(p, snapshot([next(42)]))
  const written: string[] = []
  const base = fakePorts()
  const ports = {
    ...base,
    writer: {
      ...base.writer,
      canSetStatus: true,
      assign: (it: BoardItem, who: string) => {
        if (writer.assignFails) throw new Error(NO_OPTION)
        written.push(`assign ${it.number} ${who}`)
      },
      setStatus: (it: BoardItem, status: string) => {
        if (writer.statusFails === true) throw new Error('status failed')
        written.push(`status ${it.number} ${status}`)
      },
    },
  }
  const deps = { paths: p, starter: WORKER, now: () => NOW } as unknown as TicketDeps
  return { p, written, ports, deps }
}

const ref = { repo: 'app', number: 42 }
const session = (extra: Partial<TicketSession> = {}): TicketSession => ({
  name: 'app-42',
  ticket: ref,
  branch: 'ticket/app-42',
  base: 'main',
  worktree: '/wt/app-42',
  startedAt: '2026-10-08T05:00:00.000Z',
  member: WORKER,
  ...extra,
})

describe('a ticket whose Worker has no option in the board\'s Assigned to field', () => {
  it('is not taken, and writes nothing, not even the Status: an item In Progress that the board does not show assigned is taken up by another member', () => {
    const w = world({ assignFails: true })
    const problem = claimItem(config, w.ports, w.deps, 'example-org/app', ref).problem
    assert.match(problem ?? '', new RegExp(`the board was not written: ${NO_OPTION}`))
    assert.deepEqual(w.written, [])
    assert.equal(loadSnapshot(w.p)?.items.find((item) => item.number === 42)?.status, 'Next')
  })

  it('is not taken either when the board accepts the write and does not keep the assignee', () => {
    const w = world({ assignFails: false })
    const dropping = { ...w.ports, board: { ...w.ports.board, fetchSnapshot: () => snapshot([next(42)]) } }
    const problem = claimItem(config, dropping, w.deps, 'example-org/app', ref).problem
    assert.match(problem ?? '', /still has no assignee on the board after the write: the Assigned to field probably has no option named/)
    assert.deepEqual(w.written, [`assign 42 ${WORKER}`])
    assert.equal(loadSnapshot(w.p)?.items.find((item) => item.number === 42)?.status, 'Next')
    const keeping = { ...w.ports, board: { ...w.ports.board, fetchSnapshot: () => snapshot([issue(42, { status: 'Next', assignee: WORKER })]) } }
    assert.equal(claimItem(config, keeping, w.deps, 'example-org/app', ref).problem, null)
  })

  it('writes both before the session starts when the board has the option', () => {
    const w = world({ assignFails: false })
    assert.equal(claimItem(config, w.ports, w.deps, 'example-org/app', ref).problem, null)
    assert.deepEqual(w.written, [`assign 42 ${WORKER}`, 'status 42 In Progress'])
  })

  it('is not ready work: not for the ticket start, not for the count of work that waits for members', () => {
    const items = [issue(42, { status: 'In Progress', priority: 'high', assignee: null })]
    const ticket = parseTicket({ worktrees: '/t', repos: { 'example-org/app': '/app' }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: [], dispatch: { machine: 'box', as: WORKER } })
    assert.deepEqual(readyTickets(snapshot(items), config, ticket as NonNullable<typeof ticket>, () => WORKER, [], []), [])
    assert.deepEqual(readyUnassigned(snapshot(items), config, EVERY_ISSUE), [])
  })

  it('is said once by M-TICKET-STATE, with the cause and what to do, and not again by B-DOING-NO-ASSIGNEE', () => {
    const inProgress = snapshot([issue(42, { status: 'In Progress', assignee: null }), issue(43, { status: 'In Progress', assignee: null })])
    const rules = (sessions: readonly TicketSession[]) => lintAll({ snapshot: inProgress, members: [], acks: [], config, now: NOW, ticketSessions: sessions }).active.map((one) => `${one.rule} ${one.subject}`)
    assert.deepEqual(rules([session()]).filter((one) => /DOING-NO-ASSIGNEE|TICKET-STATE/.test(one)).toSorted(), ['B-DOING-NO-ASSIGNEE app#43', 'M-TICKET-STATE app-42'])
    const finding = lintAll({ snapshot: inProgress, members: [], acks: [], config, now: NOW, ticketSessions: [session()] }).active.find((one) => one.rule === 'M-TICKET-STATE')
    assert.match(finding?.message ?? '', new RegExp(`its item has no assignee on the board: the Assigned to field probably has no option named ${WORKER}`))
    assert.match(finding?.fix ?? '', /add the option/)
    assert.ok(rules([]).includes('B-DOING-NO-ASSIGNEE app#42'), 'with no session on it, the item is still In Progress with no assignee')
    assert.ok(!rules([session({ deadSince: NOW.toISOString() })]).includes('M-TICKET-STATE app-42'))
    assert.ok(rules([session({ deadSince: NOW.toISOString() })]).includes('B-DOING-NO-ASSIGNEE app#42'), 'a session that is not running holds nothing')
  })
})
