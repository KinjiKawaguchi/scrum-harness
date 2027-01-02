import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { updateDoneTimes } from '../src/agency-runtime/done-at.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { recordAck } from '../src/findings/record-ack.ts'
import { handleHook } from '../src/hooks/handlers.ts'
import { forgetMemberSource, recordMemberSource } from '../src/members/funding.ts'
import { standbyCommand } from '../src/members/standby.ts'
import { forgetMemberUser, recordMemberUser } from '../src/members/user-members.ts'
import { paths, readRecords, UnreadableState, type Paths } from '../src/store.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config, issue, NOW, pr, snapshot } from './helpers.ts'

const state = (): Paths => paths(mkdtempSync(join(tmpdir(), 'scrum-records-')))
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const AT = NOW.toISOString()
/** Each record that cannot be made again: where it is, and what writes it. */
const KEPT: Readonly<Record<string, { readonly path: (p: Paths) => string; readonly write: (p: Paths) => unknown }>> = {
  'acknowledgements': { path: (p) => p.acks, write: (p) => recordAck(p, { rule: 'T-IDLE', subject: 'SWE1', until: AT, reason: 'r', at: AT }, NOW) },
  'ticket sessions': { path: (p) => p.ticketSessions, write: (p) => saveTicketSessions(p.ticketSessions, []) },
  'standby': { path: (p) => p.memberStandby, write: (p) => standbyCommand(p.memberStandby, config, { name: 'SWE1', off: false, reason: 'r', until: undefined, caller: 'TechLead' }, NOW) },
  'member sources': { path: (p) => p.memberSources, write: (p) => recordMemberSource(p.memberSources, { name: 'SWE1', source: 'one', state: 'ok', at: AT }) },
  'member users': { path: (p) => p.memberUsers, write: (p) => recordMemberUser(p.memberUsers, { name: 'SWE1', user: 'team', at: AT }) },
  'done times': { path: (p) => p.doneTimes, write: (p) => updateDoneTimes(p.doneTimes, (prior) => ({ ...prior })) },
}

describe('a record that is written back', () => {
  for (const [what, record] of Object.entries(KEPT)) {
    it(`${what}: is written when it is not there, and left as it is when it cannot be read`, () => {
      const absent = state()
      record.write(absent)
      assert.doesNotThrow(() => readFileSync(record.path(absent)))
      for (const text of ['', '[{"secret-looking":', '"a text"', 'null']) {
        const p = state()
        put(record.path(p), text)
        assert.throws(() => record.write(p), (error: Error) => error instanceof UnreadableState && error.message.startsWith(`${record.path(p)} cannot be read`) && !error.message.includes('secret-looking'), text)
        assert.equal(readFileSync(record.path(p), 'utf8'), text)
      }
    })
  }

  it('is not taken as empty when something else than a missing file keeps it from being read', () => {
    const p = state()
    mkdirSync(p.acks, { recursive: true })
    assert.throws(() => readRecords(p.acks), UnreadableState)
  })

  it('member users: is left as it is when it is a link, has a second name, is too long or is of another owner', () => {
    const entry = { name: 'SWE2', user: 'team', at: AT }
    const held = JSON.stringify([{ name: 'SWE1', user: 'team', at: AT }])
    const cases: Readonly<Record<string, (p: Paths) => number | undefined>> = {
      'a link': (p) => (put(`${p.memberUsers}.kept`, held), symlinkSync(`${p.memberUsers}.kept`, p.memberUsers), undefined),
      'a link to nothing': (p) => (put(`${p.memberUsers}.kept`, held), symlinkSync(`${p.memberUsers}.gone`, p.memberUsers), undefined),
      'a second name': (p) => (put(p.memberUsers, held), linkSync(p.memberUsers, `${p.memberUsers}.more`), undefined),
      'too long': (p) => (put(p.memberUsers, `${held}${' '.repeat(64 * 1024)}`), undefined),
      'another owner': (p) => (put(p.memberUsers, held), (process.getuid?.() ?? 0) + 1),
    }
    for (const [what, make] of Object.entries(cases)) {
      const p = state()
      mkdirSync(dirname(p.memberUsers), { recursive: true })
      const owner = make(p)
      const before = lstatSync(p.memberUsers)
      assert.throws(() => recordMemberUser(p.memberUsers, entry, owner), UnreadableState, what)
      assert.deepEqual([lstatSync(p.memberUsers).ino, lstatSync(p.memberUsers).size], [before.ino, before.size], what)
    }
  })

  it('is not written by what takes a name out of it, when it cannot be read', () => {
    const p = state()
    put(p.memberSources, '[')
    put(p.memberUsers, '[')
    assert.throws(() => forgetMemberSource(p.memberSources, 'SWE1'), UnreadableState)
    forgetMemberUser(p.memberUsers, 'SWE1')
    assert.deepEqual([readFileSync(p.memberSources, 'utf8'), readFileSync(p.memberUsers, 'utf8')], ['[', '['])
  })
})

describe('the tool-call check with records that cannot be read', () => {
  it('answers every call as it does without them', () => {
    const withLaunch = { ...config, guardedNames: ['SWE1'] }
    const answers = (p: Paths) => ['pnpm test', 'git status', 'cat README.md', 'set-status 102 "In Progress"', 'set-status 2 "Next"'].map((command) => {
      const deps = { p, config: withLaunch, now: NOW, identity: { sessionId: 'sid', name: 'SWE1', pid: null }, ports: { actions: bashActionReader(withLaunch), code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined }
      return handleHook('PreToolUse', { tool_name: 'Bash', tool_input: { command } }, deps).stdout === undefined
    })
    const [sound, broken] = [state(), state()]
    for (const p of [sound, broken]) saveSnapshot(p, snapshot([issue(2), pr(102, { state: 'OPEN' })]))
    for (const record of Object.values(KEPT)) put(record.path(broken), '[{')
    assert.deepEqual(answers(broken), answers(sound))
    assert.ok(answers(sound).includes(true) && answers(sound).includes(false), 'the calls hold one that passes and one that does not')
  })
})

/**
 * Every place that writes a state file with `writeJson`, by whether what it writes is a record that is written back. A new one fails the test until it is put in
 * one of the two lists; a record that is written back and cannot be made again is read with `readRecords`, or checked with `checkState`, before it is written.
 */
const KEPT_WRITERS = [
  'agency-runtime/done-at.ts path', 'dispatch/ci-wait-drop.ts p.acks', 'findings/record-ack.ts p.acks', 'members/funding.ts path', 'members/standby.ts path',
  'members/user-members.ts path', 'tickets/sessions.ts path', 'view/starting.ts p.ticketStarting',
]
/**
 * What is made again by the harness, is set as a whole and not from what was there, or is one file for one entry. A file of these that cannot be read is taken as
 * empty, and with some of them something is lost while the harness goes on: the events of a timeline that were not sent yet (timeline/queue), which answers were
 * told (requests/wake), which members were continued (members/continue), since when items have been ready (p.readySince), and since when an item has had no
 * session (tickets/orphans).
 */
const OTHER_WRITERS = [
  'agency-runtime/change-store.ts begunOf(stateDir, id)', 'agency-runtime/change-store.ts fileOf(stateDir, id)',
  'agency-runtime/figures.ts p.kpiFigures', 'agency-runtime/needs-members.ts deps.p.needsBelow', 'agency-runtime/node-proof.ts p.nodeProofUnsigned',
  'agency-runtime/tickets-elsewhere.ts deps.p.ticketsElsewhere', 'alerts/state.ts p.alertsState', 'board/refresh-failure.ts path',
  'board/shared.ts path', 'board/snapshot.ts p.blockedByUnread', 'board/snapshot.ts p.fetchedSnapshot', 'board/snapshot.ts p.readySince',
  'board/snapshot.ts p.refreshAttempt', 'board/snapshot.ts p.snapshot', 'budget/ask.ts p.budgetAsked', 'budget/record.ts path',
  'dispatch/progress.ts p.dispatchSeen', 'dispatch/run.ts p.dispatchFailure', 'freeze/freeze.ts path', 'hooks/techlead.ts deps.p.blocked',
  'hooks/techlead.ts deps.p.notified', 'init/command.ts configFile', 'install.ts path', 'links/run.ts p.linksState', 'mainwatch/refresh.ts path',
  'members/continue.ts deps.paths.memberContinued', 'members/funding-dirs.ts path', 'members/move.ts path', 'members/over-threshold.ts path',
  'members/start-failures.ts path', 'members/stuck.ts p.memberStuck', 'members/stuck.ts path', 'notices/mailbox.ts fileOf(dir, notice)',
  'notices/mailbox.ts fileOf(dir, record.notice)', 'notices/run.ts p.noticeState', 'notices/task-taken.ts fileOf(dir, id)',
  'notices/task-taken.ts fileOf(dir, notice.id)', 'otherteams/board-told.ts path', 'otherteams/read.ts p.otherTeams', 'otherteams/tell.ts p.otherTold',
  'otherteams/ticket-leads.ts p.ticketTold', 'otherteams/wake.ts p.notified', 'readergate/record.ts path',
  "requests/store.ts join(requestsDir(p), `${request.id}.json`)", 'requests/wake.ts p.requestsTold', 'sprint/written-once.ts path',
  'talk/drop-serve.ts join(folder, name)', "talk/drop-session.ts join(p.dropReplies, `${sessionId}.json`)",
  "talk/drop-session.ts join(p.dropSessions, `${targetOf(member)}.json`)", 'team/auth-refusal.ts path', 'team/heartbeat.ts path',
  'team/identity.ts cachePath', 'team/identity.ts path', 'team/lead-wait.ts path', 'tickets/capacity.ts path', 'tickets/dispatch-refused.ts path',
  'tickets/grants.ts path', 'tickets/orphans.ts path', 'timeline/queue.ts path', 'view/health.ts p.viewFailed', 'view/health.ts p.viewWritten',
  'watch.ts p.metricsState', 'watch.ts p.notified', 'watch.ts p.pending',
]

describe('the writers of state files', () => {
  it('are each in one of the two lists', () => {
    const source = join(import.meta.dirname, '..', 'src')
    const written = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts') && name !== 'store.ts').flatMap((name) =>
      [...readFileSync(join(source, name), 'utf8').matchAll(/\bwriteJson\(((?:[^(),]|\((?:[^()]|\([^()]*\))*\))+),/g)].map(([, path]) => `${name} ${path}`))
    assert.deepEqual([...new Set(written)].toSorted(), [...KEPT_WRITERS, ...OTHER_WRITERS].toSorted())
  })
})
