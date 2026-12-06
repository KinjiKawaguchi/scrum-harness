import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import type { WorktreeState } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { lintTicketWorktrees } from '../src/tickets/rules.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-kept-work-'))
const ticket = { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: [] }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: {}, members: { Lead: { dir }, Alice: { dir } }, ticket } }) as Config
const record: TicketSession = { name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'app-1', base: 'main', worktree: join(dir, 'tickets', 'app-1'), startedAt: '2026-12-05T00:00:00.000Z' }

function refresh(p: ReturnType<typeof paths>, worktree: WorktreeState | null) {
  const removed: string[] = []
  const ports = fakePorts({
    members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { read: () => ({ title: 't', body: '', isOpen: false, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => ({ number: 9, state: 'merged', labels: [], checks: {} }) },
    worktrees: { add: () => undefined, remove: (_r: string, d: string) => void removed.push(d), state: () => worktree, removeLeftover: () => false, stopProcessesIn: () => [], removeMergedBranch: () => 'none' },
  })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
  return { lines: endTicketSessions(config, ports, deps), removed }
}

describe('M-TICKET-WORKTREE', () => {
  it('stands for a session that has ended with unfinished work in its worktree, and is told once, at the refresh that finds it', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-kept-state-')))
    saveTicketSessions(p.ticketSessions, [record])
    assert.match(refresh(p, 'unfinished').lines[0] ?? '', /holds work that is not committed and pushed: it is kept/)
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.keptWorktreeSince, NOW.toISOString())
    assert.deepEqual(refresh(p, 'unfinished').lines, [])
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.keptWorktreeSince, NOW.toISOString())
  })

  it('is a medium finding that names the ticket, the worktree and what to do, and reaches the lead through lint', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-kept-state-')))
    saveTicketSessions(p.ticketSessions, [record, { ...record, name: 'app-2', branch: 'app-2', worktree: join(dir, 'tickets', 'app-2'), ticket: { repo: 'app', number: 2 }, keptWorktreeSince: NOW.toISOString() }])
    const [finding, ...rest] = lintTicketWorktrees(readTicketSessions(p.ticketSessions))
    assert.equal(rest.length, 0)
    assert.deepEqual([finding?.rule, finding?.severity, finding?.subject], ['M-TICKET-WORKTREE', 'medium', 'app-2'])
    assert.match(finding?.message ?? '', /app#2 has ended, and its worktree .*app-2 \(branch app-2\) holds work that is not committed and pushed/)
    assert.match(finding?.fix ?? '', /git -C .*app-2 status/)
    const result = lintAll(loadContext(p, config, NOW, fakePorts().sessions, null))
    assert.deepEqual(result.active.filter((one) => one.rule === 'M-TICKET-WORKTREE').map((one) => one.subject), ['app-2'])
  })

  it('goes away when the work is committed and pushed: the next refresh removes the worktree and the record', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-kept-state-')))
    saveTicketSessions(p.ticketSessions, [{ ...record, keptWorktreeSince: NOW.toISOString() }])
    const found = refresh(p, 'clean')
    assert.deepEqual(found.removed, [record.worktree])
    assert.deepEqual(readTicketSessions(p.ticketSessions), [])
    assert.deepEqual(lintTicketWorktrees(readTicketSessions(p.ticketSessions)), [])
  })

  it('also goes away for a session that was handed over, whose record stays: the mark is cleared when its worktree is clean', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-kept-state-')))
    saveTicketSessions(p.ticketSessions, [{ ...record, isHandedOver: true, keptWorktreeSince: NOW.toISOString() }])
    const ports = fakePorts({
      members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
      tickets: { read: () => ({ title: 't', body: '', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => ({ number: 9, state: 'open', labels: ['merge-ready'], checks: {} }) },
      worktrees: { add: () => undefined, remove: () => undefined, state: () => 'clean', removeLeftover: () => false, stopProcessesIn: () => [], removeMergedBranch: () => 'none' },
    })
    const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
    assert.deepEqual(endTicketSessions(config, ports, deps), [])
    const [kept] = readTicketSessions(p.ticketSessions)
    assert.deepEqual([kept?.isHandedOver, kept?.keptWorktreeSince], [true, undefined])
  })

  it('takes a worktree that is not there for gone: the record goes, and nothing is kept', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-kept-state-')))
    saveTicketSessions(p.ticketSessions, [record])
    refresh(p, null)
    assert.equal(readTicketSessions(p.ticketSessions).length, 0)
  })
})
