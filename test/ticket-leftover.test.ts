import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { WorktreeState } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions, isBelow } from '../src/tickets/refresh.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { realRun } from '../src/adapters/run.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-leftover-'))
const ticket = { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: [] }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: {}, members: { Lead: { dir }, Alice: { dir } }, ticket } }) as Config
const record: TicketSession = { name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'app-1', base: 'main', worktree: join(dir, 'tickets', 'app-1'), startedAt: '2026-12-05T00:00:00.000Z' }

type Leftover = (dir: string) => boolean

/** A refresh of a session whose ticket is closed, with the worktree in `state` and `removeLeftover` as given. */
function refresh(session: TicketSession, state: WorktreeState | null, removeLeftover: Leftover) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-leftover-state-')))
  saveTicketSessions(p.ticketSessions, [session])
  const asked: string[] = []
  const ports = fakePorts({
    members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { read: () => ({ title: 't', body: '', isOpen: false, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => 'none' },
    worktrees: { add: () => undefined, remove: () => undefined, state: () => state, removeLeftover: (d: string) => { asked.push(d); return removeLeftover(d) } },
  })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
  return { lines: endTicketSessions(config, ports, deps), asked, records: () => readTicketSessions(p.ticketSessions) }
}

describe('what a removed worktree left behind', () => {
  it('is removed at the refresh that ends the session, and the line says so', () => {
    const found = refresh(record, null, () => true)
    assert.deepEqual(found.asked, [record.worktree])
    assert.match(found.lines[0] ?? '', /what its worktree left behind is removed/)
    assert.deepEqual(found.records(), [])
  })

  it('is not told when there was nothing left', () => {
    const found = refresh(record, null, () => false)
    assert.match(found.lines[0] ?? '', /its worktree is already gone/)
    assert.deepEqual(found.records(), [])
  })

  it('keeps the record, and tells, when it cannot be removed, so the next refresh tries again', () => {
    const found = refresh(record, null, () => { throw new Error('Device or resource busy') })
    assert.match(found.lines[0] ?? '', /could not be removed: Device or resource busy/)
    assert.equal(found.records().length, 1)
  })

  it('is left alone when the session names a folder that is not below the worktrees folder', () => {
    for (const worktree of [join(dir, 'app'), ticket.worktrees, join(ticket.worktrees, '..', 'app-1'), '/']) {
      const found = refresh({ ...record, worktree }, null, () => true)
      assert.deepEqual(found.asked, [], worktree)
    }
  })

  it('is not asked for while the worktree holds unfinished work', () => {
    const found = refresh(record, 'unfinished', () => true)
    assert.deepEqual(found.asked, [])
  })

  it('is judged by where the folder is, as a path is written', () => {
    assert.equal(isBelow('/w/tickets', '/w/tickets/app-1'), true)
    assert.equal(isBelow('/w/tickets', '/w/tickets'), false)
    assert.equal(isBelow('/w/tickets', '/w/tickets-other/app-1'), false)
    assert.equal(isBelow('/w/tickets', '/w/tickets/../app-1'), false)
    assert.equal(isBelow('', '/w/tickets/app-1'), false)
  })
})

describe('the folder of a removed worktree, through the file system', () => {
  const worktrees = gitWorktrees(realRun)

  it('removes a folder that holds no .git, whatever it holds', () => {
    const shell = join(mkdtempSync(join(tmpdir(), 'scrum-shell-')), 'app-1')
    mkdirSync(join(shell, 'target', 'debug'), { recursive: true })
    writeFileSync(join(shell, 'target', 'debug', 'a.bin'), 'x')
    assert.equal(worktrees.removeLeftover(shell), true)
    assert.equal(existsSync(shell), false)
  })

  it('leaves a folder that holds a .git, and one that is not there', () => {
    const live = join(mkdtempSync(join(tmpdir(), 'scrum-shell-')), 'app-1')
    mkdirSync(live, { recursive: true })
    writeFileSync(join(live, '.git'), 'gitdir: elsewhere')
    assert.equal(worktrees.removeLeftover(live), false)
    assert.equal(existsSync(live), true)
    assert.equal(worktrees.removeLeftover(join(live, 'none')), false)
  })
})
