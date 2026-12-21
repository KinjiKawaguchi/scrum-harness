import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadContext, lintAll } from '../src/findings/lint.ts'
import type { RemoteHost } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { parseRemoteReport, receiveRemoteReport, remoteNotes, saveRemoteReport, type RemoteReport } from '../src/tickets/remote-report.ts'
import { noteOfThisMachine, reportOf, sendRemoteReport } from '../src/tickets/remote-send.ts'
import { readAuthRefusals } from '../src/team/auth-refusal.ts'
import { readShellRuns } from '../src/team/shell-wait.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const session = (number: number): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: `ticket/app-${number}`, base: 'main', worktree: `/w/app-${number}`, startedAt: iso(60) } as unknown as TicketSession)
const asUser = (number: number, user = 'team-app'): TicketSession => ({ ...session(number), user })
const signal = (name: string): SessionSignal => ({ sessionId: `id-${name}`, name, state: 'busy', since: iso(5), updatedAt: iso(5), isAlive: true } as unknown as SessionSignal)
const live = [signal('app-42'), signal('app-43')]
const wait = { name: 'app-42', since: iso(45), command: 'cargo' }
const refusal = { name: 'app-43', at: iso(20), login: '/home/acme/.claude-b' }
const sessions = [
  { name: 'app-42', ticket: 'app#42', state: 'busy', since: iso(5) },
  { name: 'app-43', ticket: 'app#43', state: 'busy', since: iso(5) },
] as const
const report = (extra: Partial<RemoteReport> = {}): RemoteReport => ({ machine: 'lab', sentAt: iso(2), sessions, shellWaits: [wait], authRefusals: [refusal], ...extra })
const shellNote = (name: string, command: string, since = iso(45), id = name) => ({ sessionId: id, name, pid: null, run: { since, command } })
const refusalNote = (name: string, login: string, at = iso(20), id = name) => ({ sessionId: id, name, pid: null, at, login })

describe('a report of a machine that carries what its sessions\' hooks noted', () => {
  it('is read with the two lists, and without them (a machine that sends neither)', () => {
    assert.deepEqual(parseRemoteReport(JSON.stringify(report())), report())
    const bare = { machine: 'lab', sentAt: iso(1), sessions: [] }
    assert.deepEqual(parseRemoteReport(JSON.stringify(bare)), bare)
  })

  it('is refused when a list is not a list or is too long, or holds a key it does not know; and keeps the report when only a note is bad', () => {
    const bad: readonly unknown[] = [{ ...report(), shellWaits: 'x' }, { ...report(), shellWaits: Array.from({ length: 51 }, () => wait) }, { ...report(), other: [] }]
    for (const one of bad) assert.equal(parseRemoteReport(JSON.stringify(one)), null, JSON.stringify(one).slice(0, 80))
    const notes: readonly unknown[] = [
      { ...wait, extra: 1 }, { ...wait, command: 'sleep 9999' }, { ...wait, command: 'cargo build --release' }, { ...wait, since: 'soon' }, { ...wait, since: '2026-12-19T13:00:00Z' + ' '.repeat(40) }, { ...wait, since: `${iso(45)} ` }, { ...wait, since: `2026-12-19T13:00:00.${'0'.repeat(30)}Z` }, { ...wait, name: '../x' }, 3, null,
    ]
    for (const one of notes) assert.deepEqual(parseRemoteReport(JSON.stringify({ ...report(), shellWaits: [one, wait] }))?.shellWaits, [wait], JSON.stringify(one))
    const logins: readonly unknown[] = [
      { ...refusal, login: '' }, { ...refusal, login: 'a\nb' }, { ...refusal, login: 'a\u009bb' }, { ...refusal, login: 'a\u202eb' }, { ...refusal, login: 'x'.repeat(101) }, { ...refusal, at: 'later' }, 3,
    ]
    for (const one of logins) assert.deepEqual(parseRemoteReport(JSON.stringify({ ...report(), authRefusals: [one, refusal] }))?.authRefusals, [refusal], JSON.stringify(one))
  })

  it('is kept by `ticket report` with the lists in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-remote-notes-'))
    assert.equal(receiveRemoteReport(dir, JSON.stringify(report())).isOk, true)
  })
})

describe('reportOf with what the hooks noted', () => {
  const noted = {
    shellRuns: [shellNote('app-42', 'cargo'), shellNote('other-9', 'make')],
    authRefusals: [refusalNote('app-43', '/home/acme/.claude-b'), refusalNote('other-9', '/home/acme/.claude-c')],
  }

  it('carries the waits and the refusals of the sessions it reports, with nothing else of the notes, and leaves a list out when it is empty', () => {
    const sent = reportOf('lab', [session(42), session(43)], live, NOW, noted)
    assert.deepEqual(sent.shellWaits, [wait])
    assert.deepEqual(sent.authRefusals, [refusal])
    assert.deepEqual(reportOf('lab', [session(42)], [], NOW, { shellRuns: [], authRefusals: [] }), { machine: 'lab', sentAt: NOW.toISOString(), sessions: [] })
    assert.equal('shellWaits' in reportOf('lab', [session(42)], [], NOW), false)
  })

  it('leaves out a note that is not of the harness\'s shape, so that one note cannot cost the machine its report', () => {
    const odd = {
      shellRuns: [shellNote('app-42', 'sleep 9999'), shellNote('app-43', 'make')],
      authRefusals: [refusalNote('app-43', 'a\u009b[2Jb'), refusalNote('app-42', 'a\u202eb'), refusalNote('app-42', '/home/acme/.claude-b')],
    }
    const sent = reportOf('lab', [session(42), session(43)], live, NOW, odd)
    assert.deepEqual(sent.shellWaits, [{ name: 'app-43', since: iso(45), command: 'make' }])
    assert.deepEqual(sent.authRefusals, [{ name: 'app-42', at: iso(20), login: '/home/acme/.claude-b' }])
    assert.notEqual(parseRemoteReport(JSON.stringify(sent)), null)
    assert.equal(parseRemoteReport(JSON.stringify(sent))?.sessions.length, 2, 'the sessions are still reported')
  })

  it('says nothing of a ticket session it does not report (one that is not live)', () => {
    const sent = reportOf('lab', [session(42), session(43), session(44)], live, NOW, { shellRuns: [shellNote('app-44', 'make')], authRefusals: [refusalNote('app-44', '/home/acme/.claude')] })
    assert.equal('shellWaits' in sent, false)
    assert.equal('authRefusals' in sent, false)
  })

  it('keeps one note for each session before it cuts, so that a session that writes many notes does not push out the others', () => {
    const many = Array.from({ length: 60 }, (_, index) => shellNote('app-42', 'cargo', iso(100 - index), `s${index}`))
    const sent = reportOf('lab', [session(42), session(43)], live, NOW, { shellRuns: [...many, shellNote('app-43', 'make')], authRefusals: [] })
    assert.deepEqual(sent.shellWaits?.map((one) => one.name).sort(), ['app-42', 'app-43'])
    assert.equal(sent.shellWaits?.find((one) => one.name === 'app-42')?.since, iso(41), 'the latest of that session')
  })

  it('is what the machine sends to the node', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-notes-send-')))
    saveTicketSessions(p.ticketSessions, [session(42), session(43)])
    const calls: (string | undefined)[] = []
    const remote: RemoteHost = { run: (_to, _command, input) => (calls.push(input), { isOk: true, output: '' }) }
    const machines = { node: { ssh: 'node-host' }, lab: { hostname: 'lab-box', ssh: 'lab-host' } }
    const ticket = parseTicket({ worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker', machines, nodeMachine: 'node' })!
    const config = { ...base, launch: { ...(base.launch ?? { tmuxSession: 'team', members: [] }), ticket } } as typeof base
    assert.equal(sendRemoteReport(config, { ...fakePorts(), remote }, { machine: 'lab-box', now: () => NOW, signals: () => live, ticketSessionsPath: p.ticketSessions, noted: () => noted }), null)
    assert.deepEqual(parseRemoteReport(calls[0] ?? '')?.shellWaits, [wait])
  })
})

describe('the notes of this machine\'s own team user', () => {
  it('never stand in for a note of the harness\'s own session, and are not read at all without the names they may be of', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-drop-own-')))
    saveTicketSessions(p.ticketSessions, [session(50), asUser(42)])
    mkdirSync(p.shellRuns, { recursive: true })
    mkdirSync(p.dropShellRuns, { recursive: true })
    mkdirSync(p.dropAuthRefusals, { recursive: true })
    writeFileSync(join(p.shellRuns, 'own.json'), JSON.stringify({ ...shellNote('app-50', 'cargo', iso(40)), pid: process.pid }))
    writeFileSync(join(p.dropShellRuns, 'fake.json'), JSON.stringify(shellNote('app-50', 'ls', iso(1))))
    writeFileSync(join(p.dropShellRuns, 'real.json'), JSON.stringify(shellNote('app-42', 'make', iso(1))))
    writeFileSync(join(p.dropAuthRefusals, 'real.json'), JSON.stringify(refusalNote('app-42', '/home/acme/.claude')))
    const noted = noteOfThisMachine(p, NOW, -2)
    assert.deepEqual(noted.shellRuns.map((one) => `${one.name} ${one.run.command}`).sort(), ['app-42 make', 'app-50 cargo'])
    assert.deepEqual(readShellRuns(p.dropShellRuns, NOW, true, null, -2), [])
    assert.deepEqual(readAuthRefusals(p.dropAuthRefusals, NOW, true, null, undefined, -2), [])
  })

  it('count only when the account the setup wrote wrote them, in the report of this machine and in the findings', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-drop-uid-')))
    saveTicketSessions(p.ticketSessions, [asUser(42), session(50)])
    mkdirSync(p.dropShellRuns, { recursive: true })
    mkdirSync(p.dropAuthRefusals, { recursive: true })
    writeFileSync(join(p.dropShellRuns, 'a.json'), JSON.stringify(shellNote('app-42', 'cargo')))
    writeFileSync(join(p.dropAuthRefusals, 'a.json'), JSON.stringify(refusalNote('app-42', '/home/acme/.claude')))
    const mine = process.getuid?.() as number
    const count = (): number => noteOfThisMachine(p, NOW, -2).shellRuns.length + noteOfThisMachine(p, NOW, -2).authRefusals.length
    assert.equal(count(), 2, 'no user written: as before')
    writeFileSync(p.dropTeamUid, `${mine}\n`)
    assert.equal(count(), 2, 'the user that wrote the files')
    writeFileSync(p.dropTeamUid, `${mine + 1}\n`)
    assert.equal(count(), 0, 'a user that did not')
    const leave = (): void => {
      writeFileSync(join(p.dropShellRuns, 'a.json'), JSON.stringify(shellNote('app-42', 'cargo')))
      writeFileSync(join(p.dropAuthRefusals, 'a.json'), JSON.stringify(refusalNote('app-42', '/home/acme/.claude')))
    }
    leave()
    const findings = (): string[] => lintAll(loadContext(p, base, NOW, fakePorts().sessions, undefined, -2)).active.filter((one) => /^M-(SHELL-WAIT|AUTH-REFUSED)/.test(one.rule)).map((one) => `${one.rule} ${one.subject}`).sort()
    assert.deepEqual(findings(), [], 'nor in the findings')
    leave()
    writeFileSync(p.dropTeamUid, `${mine}\n`)
    assert.deepEqual(findings(), ['M-AUTH-REFUSED app-42', 'M-SHELL-WAIT app-42'])
  })

  it('count for the ticket sessions that run as the user only (never one of the harness\'s own user), in the harness\'s shape, and are thrown away otherwise', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-drop-notes-')))
    saveTicketSessions(p.ticketSessions, [asUser(42), session(50)])
    mkdirSync(p.dropShellRuns, { recursive: true })
    mkdirSync(p.dropAuthRefusals, { recursive: true })
    const put = (dir: string, name: string, value: unknown): void => writeFileSync(join(dir, `${name}.json`), JSON.stringify(value))
    put(p.dropShellRuns, 'ok', shellNote('app-42', 'cargo'))
    put(p.dropShellRuns, 'lead', shellNote('AgencyLead', 'cargo'))
    put(p.dropShellRuns, 'swe', shellNote('app-77', 'cargo'))
    put(p.dropShellRuns, 'long', shellNote('app-42', 'sleep 9999'))
    put(p.dropShellRuns, 'esc', shellNote('app-42', 'x\u001b[2J'))
    put(p.dropShellRuns, 'time', shellNote('app-42', 'cargo', 'sometime'))
    put(p.dropShellRuns, 'mine', shellNote('app-50', 'cargo'))
    put(p.dropShellRuns, 'old', shellNote('app-42', 'cargo', iso(45) + ' '.repeat(40)))
    put(p.dropShellRuns, 'pid', { ...shellNote('app-42', 'cargo'), pid: 'x' })
    put(p.dropShellRuns, 'neg', { ...shellNote('app-42', 'cargo'), pid: -3 })
    put(p.dropAuthRefusals, 'ok', refusalNote('app-42', '/home/acme/.claude'))
    put(p.dropAuthRefusals, 'lead', refusalNote('AgencyLead', '/home/acme/.claude'))
    put(p.dropAuthRefusals, 'mine', refusalNote('app-50', '/home/acme/.claude'))
    put(p.dropAuthRefusals, 'esc', refusalNote('app-42', 'a\u001b[2Jb'))
    put(p.dropAuthRefusals, 'c1', refusalNote('app-42', 'a\u009bb'))
    put(p.dropAuthRefusals, 'bidi', refusalNote('app-42', 'a\u202eb'))
    put(p.dropAuthRefusals, 'big', refusalNote('app-42', 'x'.repeat(65_000)))
    const noted = noteOfThisMachine(p, NOW, -2)
    assert.deepEqual(noted.shellRuns.map((one) => one.name), ['app-42'])
    assert.equal(noted.shellRuns[0]?.run.command, 'cargo')
    assert.deepEqual(noted.authRefusals.map((one) => `${one.name} ${one.login}`), ['app-42 /home/acme/.claude'])
  })
})

describe('the notes of the team user on the node\'s own machine', () => {
  it('make findings only of the ticket sessions that run as that user, in the harness\'s shape, and the finding names the user the session was started as', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-drop-lint-')))
    saveTicketSessions(p.ticketSessions, [asUser(42), session(50)])
    mkdirSync(p.dropShellRuns, { recursive: true })
    mkdirSync(p.dropAuthRefusals, { recursive: true })
    const put = (dir: string, name: string, value: unknown): void => writeFileSync(join(dir, `${name}.json`), JSON.stringify(value))
    put(p.dropShellRuns, 'ok', shellNote('app-42', 'cargo'))
    put(p.dropShellRuns, 'lead', shellNote('AgencyLead', 'cargo'))
    put(p.dropShellRuns, 'swe', shellNote('SWE1', 'cargo'))
    put(p.dropShellRuns, 'long', shellNote('app-42', 'sleep 9999', iso(46)))
    put(p.dropShellRuns, 'mine', shellNote('app-50', 'cargo'))
    put(p.dropAuthRefusals, 'ok', refusalNote('app-42', '/home/app-user/.claude-evil'))
    put(p.dropAuthRefusals, 'lead', refusalNote('AgencyLead', '/home/app-user/.claude'))
    put(p.dropAuthRefusals, 'mine', refusalNote('app-50', '/home/app-user/.claude'))
    put(p.dropAuthRefusals, 'esc', refusalNote('app-42', 'a\u001b[2Jb', iso(19)))
    const found = lintAll(loadContext(p, base, NOW, fakePorts().sessions, undefined, -2)).active.filter((one) => /^M-(SHELL-WAIT|AUTH-REFUSED)/.test(one.rule))
    assert.deepEqual(found.map((one) => `${one.rule} ${one.subject}`).sort(), ['M-AUTH-REFUSED app-42', 'M-SHELL-WAIT app-42'])
    const refused = found.find((one) => one.rule === 'M-AUTH-REFUSED')
    assert.match(refused?.fix ?? '', /sudo -u team-app -H claude/)
    assert.doesNotMatch(`${refused?.message} ${refused?.fix}`, /app-user|claude-evil/)
  })
})

describe('the node and the notes of another machine', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-notes-node-')))
  })
  const withUser = (user: string | undefined) => ({ ...base, launch: { ...(base.launch ?? { tmuxSession: 'team', members: [] }), ticket: parseTicket({ worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker', machines: { lab: { ssh: 'lab-host', ...(user === undefined ? {} : { user }) } } })! } }) as typeof base
  const found = (config = base) => lintAll(loadContext(p, config, NOW, fakePorts().sessions)).active.filter((one) => /^M-(SHELL-WAIT|AUTH-REFUSED)/.test(one.rule))

  it('makes M-SHELL-WAIT and M-AUTH-REFUSED of the notes in a fresh report, as it does of its own sessions\' notes', () => {
    saveRemoteReport(p.remoteTicketSessions, report())
    assert.deepEqual(found().map((one) => `${one.rule} ${one.subject}`).sort(), ['M-AUTH-REFUSED app-43', 'M-SHELL-WAIT app-42'])
  })

  it('makes nothing of the notes in a report that is too old, nor of a wait that is not long yet, nor of a note of a session the report does not name', () => {
    saveRemoteReport(p.remoteTicketSessions, report({ sentAt: iso(30) }))
    assert.deepEqual(found(), [])
    saveRemoteReport(p.remoteTicketSessions, report({ shellWaits: [{ ...wait, since: iso(5) }], authRefusals: [] }))
    assert.deepEqual(found(), [])
    saveRemoteReport(p.remoteTicketSessions, report({ shellWaits: [{ ...wait, name: 'AgencyLead' }], authRefusals: [{ ...refusal, name: 'AgencyLead' }] }))
    assert.deepEqual(found(), [])
  })

  it('names the login only when the node knows it, and sends whoever follows the advice to the user of the session, never to a directory a note named', () => {
    saveRemoteReport(p.remoteTicketSessions, report({ authRefusals: [{ ...refusal, login: '/home/team-app/.claude' }] }))
    const [plain] = found()
    assert.doesNotMatch(`${plain?.message} ${plain?.fix}`, /team-app\/\.claude/)
    const [asUser] = found(withUser('team-app'))
    assert.match(asUser?.fix ?? '', /sudo -u team-app -H claude/)
    assert.doesNotMatch(`${asUser?.message} ${asUser?.fix}`, /\/home\/team-app/)
  })

  it('turns the notes into the shape of the node\'s own, naming the machine in the session id, one for each session, and drops them when the report is stale', () => {
    const notes = remoteNotes([report()], NOW, 10 * 60_000, () => 'team-app')
    assert.deepEqual(notes.shellRuns, [{ sessionId: 'lab:app-42', name: 'app-42', pid: null, run: { since: wait.since, command: 'cargo' } }])
    assert.deepEqual(notes.authRefusals, [{ sessionId: 'lab:app-43', name: 'app-43', pid: null, at: refusal.at, login: refusal.login, user: 'team-app' }])
    assert.deepEqual(remoteNotes([report({ sentAt: iso(11) })], NOW, 10 * 60_000), { shellRuns: [], authRefusals: [] })
    assert.deepEqual(remoteNotes([{ machine: 'lab', sentAt: iso(1), sessions: [] }], NOW, 600_000), { shellRuns: [], authRefusals: [] })
    const twice = remoteNotes([report({ shellWaits: [wait, { ...wait, since: iso(50) }] })], NOW, 600_000)
    assert.equal(twice.shellRuns.length, 1)
  })
})
