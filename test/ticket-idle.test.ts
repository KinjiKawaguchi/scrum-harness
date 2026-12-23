import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import type { Run } from '../src/adapters/run.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { lintTicketIdle, noteCommit } from '../src/tickets/idle.ts'
import { livenessOf, parseLiveness } from '../src/tickets/liveness-config.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-idle-'))
const ticket = { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 2 }
const configOf = (liveness?: object): Config => parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: {}, members: { Lead: { dir }, Alice: { dir } }, ticket: { ...ticket, ...(liveness === undefined ? {} : { liveness }) } } }) as Config
const config = configOf()
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const session = (extra: Partial<TicketSession> = {}): TicketSession => ({ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'ticket/app-1', base: 'main', worktree: join(dir, 'tickets', 'app-1'), startedAt: ago(300), ...extra })
const board = (updatedMinutesAgo: number | undefined, extra: object = {}) => snapshot([issue(1, { status: 'In Progress', ...(updatedMinutesAgo === undefined ? {} : { updatedAt: ago(updatedMinutesAgo) }), ...extra })])
const found = (sessions: readonly TicketSession[], cfg: Config = config, shown = board(undefined)) => lintTicketIdle(sessions, shown, cfg, NOW).map((one) => `${one.rule} ${one.subject}`)

describe('a running ticket session that changed nothing for two hours', () => {
  it('is a finding, with the time of the last change in it, and is none before the two hours are over', () => {
    const [one] = lintTicketIdle([session({ startedAt: ago(200) })], board(undefined), config, NOW)
    assert.equal(one?.rule, 'M-TICKET-IDLE')
    assert.equal(one?.severity, 'medium')
    assert.ok(one?.message.includes(`app-1 for app#1 has changed nothing since ${ago(200)}`), one?.message)
    assert.equal(lintTicketIdle([session({ startedAt: ago(200) })], board(undefined), config, new Date(NOW.getTime() + 5 * 3_600_000))[0]?.message, one?.message, 'the words stay the same while nothing changes')
    assert.deepEqual(found([session({ startedAt: ago(119) })]), [])
    assert.deepEqual(found([session({ startedAt: ago(120) })]), ['M-TICKET-IDLE app-1'])
  })

  it('has its time from the newest of the start, a start again, the commit, the issue and a pull request that closes it', () => {
    const old = { startedAt: ago(500) }
    assert.deepEqual(found([session(old)]), ['M-TICKET-IDLE app-1'])
    assert.deepEqual(found([session({ ...old, restarts: [ago(600), ago(30)] })]), [])
    assert.deepEqual(found([session({ ...old, commitAt: ago(30) })]), [])
    assert.deepEqual(found([session(old)], config, board(30)), [])
    const closing = snapshot([issue(1, { status: 'In Progress', updatedAt: ago(500) }), pr(8, { state: 'OPEN', closes: 'app#1', updatedAt: ago(30) })])
    assert.deepEqual(found([session(old)], config, closing), [])
    const closed = snapshot([issue(1, { status: 'In Progress', updatedAt: ago(500) }), pr(8, { state: 'CLOSED', closes: 'app#1', updatedAt: ago(30) })])
    assert.deepEqual(found([session(old)], config, closed), ['M-TICKET-IDLE app-1'])
  })

  it('is judged by the minutes the team set', () => {
    const quick = configOf({ idleMinutes: 30 })
    assert.deepEqual(found([session({ startedAt: ago(45) })], quick), ['M-TICKET-IDLE app-1'])
    assert.deepEqual(found([session({ startedAt: ago(45) })], configOf({ idleMinutes: 90 })), [])
  })

  it('is none for a session that stopped, ended or was handed over, one whose window waits at a question (M-TICKET-PROMPT says it), or whose issue is closed', () => {
    const old = { startedAt: ago(500) }
    for (const extra of [{ deadSince: ago(10) }, { keptWorktreeSince: ago(10) }, { isHandedOver: true }, { waiting: { since: ago(40), fingerprint: 'x', isReported: true } }]) assert.deepEqual(found([session({ ...old, ...extra })]), [], JSON.stringify(extra))
    assert.deepEqual(found([session(old)], config, board(undefined, { state: 'CLOSED' })), [])
  })

  it('is judged on what is known where the issue is not on the board', () => {
    assert.deepEqual(found([session({ startedAt: ago(500) })], config, snapshot([])), ['M-TICKET-IDLE app-1'])
    assert.deepEqual(found([session({ startedAt: ago(500), commitAt: ago(5) })], config, snapshot([])), [])
  })

  it('sees an update of an issue that is in another part of the board, for a team that reads its own part', () => {
    const context = { ...loadContext(paths(mkdtempSync(join(tmpdir(), 'scrum-idle-whole-'))), config, NOW, fakePorts().sessions), ticketSessions: [session({ startedAt: ago(500) })], snapshot: snapshot([]) }
    const isIdle = (wholeBoard: ReturnType<typeof board> | null): boolean => lintAll({ ...context, wholeBoard }).active.some((one) => one.rule === 'M-TICKET-IDLE')
    assert.equal(isIdle(null), true)
    assert.equal(isIdle(board(30)), false)
  })

  it('is one finding for each session', () => {
    const two = [session({ startedAt: ago(500) }), session({ name: 'app-2', ticket: { repo: 'app', number: 2 }, startedAt: ago(500) })]
    assert.deepEqual(found(two, config, snapshot([issue(1, { status: 'In Progress' }), issue(2, { status: 'In Progress' })])), ['M-TICKET-IDLE app-1', 'M-TICKET-IDLE app-2'])
  })
})

describe('the minutes of the finding', () => {
  it('are 120 where the team set none, and 1 to 1440 where it did', () => {
    assert.equal(livenessOf(undefined).idleMinutes, 120)
    assert.equal(livenessOf({ idleMinutes: 45 }).idleMinutes, 45)
    assert.deepEqual(parseLiveness({ idleMinutes: 45 }), { idleMinutes: 45 })
    for (const bad of [0, 1441, 1.5, '30', null]) assert.equal(parseLiveness({ idleMinutes: bad }), null, String(bad))
  })
})

describe('the commit of the branch of a session', () => {
  const stateOf = () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-idle-state-')))
    mkdirSync(session().worktree, { recursive: true })
    saveTicketSessions(p.ticketSessions, [session()])
    return p
  }

  it('is kept in the record of the session, and the record is not written again for the same commit', () => {
    const p = stateOf()
    const ports = fakePorts({ worktrees: fakeWorktrees({ headCommittedAt: () => '2026-12-05T01:00:00.000Z' }) })
    noteCommit(ports, session(), p.ticketSessions)
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.commitAt, '2026-12-05T01:00:00.000Z')
    saveTicketSessions(p.ticketSessions, [{ ...session(), commitAt: '2026-12-05T01:00:00.000Z', member: 'Alice' }])
    noteCommit(ports, session({ commitAt: '2026-12-05T01:00:00.000Z' }), p.ticketSessions)
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.member, 'Alice')
  })

  it('is written into the record as it is now, not as it was when the refresh began', () => {
    const p = stateOf()
    saveTicketSessions(p.ticketSessions, [{ ...session(), member: 'Alice' }])
    noteCommit(fakePorts({ worktrees: fakeWorktrees({ headCommittedAt: () => '2026-12-05T01:00:00.000Z' }) }), session(), p.ticketSessions)
    assert.deepEqual(readTicketSessions(p.ticketSessions).map((one) => [one.member, one.commitAt]), [['Alice', '2026-12-05T01:00:00.000Z']])
  })

  it('is left as it was where it cannot be read', () => {
    const p = stateOf()
    saveTicketSessions(p.ticketSessions, [session({ commitAt: '2026-12-05T01:00:00.000Z' })])
    noteCommit(fakePorts({ worktrees: fakeWorktrees({ headCommittedAt: () => null }) }), session(), p.ticketSessions)
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.commitAt, '2026-12-05T01:00:00.000Z')
  })

  it('is read at a refresh of a session that runs, and so keeps the finding away while the session commits', () => {
    const p = stateOf()
    const ports = fakePorts({
      members: { windows: () => ['app-1'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
      tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => ({ title: 't', body: '', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => 'none' },
      worktrees: fakeWorktrees({ headCommittedAt: () => ago(10) }),
    })
    saveTicketSessions(p.ticketSessions, [session({ startedAt: ago(500) })])
    const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
    endTicketSessions(config, ports, deps)
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.commitAt, ago(10))
    saveSnapshot(p, { ...board(undefined), fetchedAt: NOW.toISOString() })
    const rules = (): string[] => lintAll(loadContext(p, config, NOW, fakePorts().sessions)).active.map((one) => one.rule)
    assert.equal(rules().includes('M-TICKET-IDLE'), false)
    saveTicketSessions(p.ticketSessions, [session({ startedAt: ago(500) })])
    assert.equal(rules().includes('M-TICKET-IDLE'), true)
  })
})

describe('the commit time the git adapter reads', () => {
  const worktreeAt = (answer: { status: number | null; stdout: string }) => {
    const seen: string[][] = []
    const run: Run = (command, args) => {
      seen.push([command, ...args])
      return args.includes('log') ? { ...answer, stderr: '' } : { status: 0, stdout: '', stderr: '' }
    }
    return { seen, worktrees: gitWorktrees(run) }
  }

  it('is the time of the commit the branch ends at, as an ISO time', () => {
    const { worktrees, seen } = worktreeAt({ status: 0, stdout: '2026-12-05T10:00:00+09:00\n' })
    assert.equal(worktrees.headCommittedAt('/w/app-1'), '2026-12-05T01:00:00.000Z')
    assert.ok(seen.some((words) => words.includes('log') && words.includes('-1') && words.includes('--no-show-signature') && words.includes('HEAD')))
  })

  it('is null where git does not answer or says no time', () => {
    assert.equal(worktreeAt({ status: 128, stdout: '2026-12-05T10:00:00+09:00\n' }).worktrees.headCommittedAt('/w/app-1'), null)
    assert.equal(worktreeAt({ status: 0, stdout: 'not a time' }).worktrees.headCommittedAt('/w/app-1'), null)
  })

  it('is null where the clone runs a program by its configuration, and git is not run over it', () => {
    const seen: string[][] = []
    const run: Run = (command, args) => {
      seen.push([command, ...args])
      return args.includes('--list') ? { status: 0, stdout: 'alias.st\nstatus\0', stderr: '' } : { status: 0, stdout: '2026-12-05T10:00:00+09:00\n', stderr: '' }
    }
    assert.equal(gitWorktrees(run).headCommittedAt('/w/app-1'), null)
    assert.equal(seen.some((words) => words.includes('log')), false)
  })
})
