import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadContext, lintAll } from '../src/findings/lint.ts'
import type { RemoteHost } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { parseRemoteReport, receiveRemoteReport, remoteNotes, saveRemoteReport, type RemoteReport } from '../src/tickets/remote-report.ts'
import { reportOf, sendRemoteReport } from '../src/tickets/remote-send.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const session = (number: number): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: `ticket/app-${number}`, base: 'main', worktree: `/w/app-${number}`, startedAt: iso(60) } as unknown as TicketSession)
const wait = { name: 'app-42', since: iso(45), command: 'cargo' }
const refusal = { name: 'app-43', at: iso(20), login: '/home/acme/.claude-b' }
const report = (extra: Partial<RemoteReport> = {}): RemoteReport => ({ machine: 'lab', sentAt: iso(2), sessions: [], shellWaits: [wait], authRefusals: [refusal], ...extra })

describe('a report of a machine that carries what its sessions\' hooks noted', () => {
  it('is read with the two lists, and without them (a machine that sends neither)', () => {
    assert.deepEqual(parseRemoteReport(JSON.stringify(report())), report())
    const bare = { machine: 'lab', sentAt: iso(1), sessions: [] }
    assert.deepEqual(parseRemoteReport(JSON.stringify(bare)), bare)
  })

  it('is refused when a list is not a list, holds a key it does not know, an argument in place of a program name, a time that is none, or too many', () => {
    const bad: readonly unknown[] = [
      { ...report(), shellWaits: 'x' },
      { ...report(), shellWaits: [{ ...wait, extra: 1 }] },
      { ...report(), shellWaits: [{ ...wait, command: 'cargo build --release' }] },
      { ...report(), shellWaits: [{ ...wait, since: 'soon' }] },
      { ...report(), shellWaits: [{ ...wait, name: '../x' }] },
      { ...report(), authRefusals: [{ ...refusal, login: '' }] },
      { ...report(), authRefusals: [{ ...refusal, login: 'a\nb' }] },
      { ...report(), authRefusals: [{ ...refusal, at: 'later' }] },
      { ...report(), authRefusals: [refusal, 3] },
      { ...report(), shellWaits: Array.from({ length: 51 }, () => wait) },
      { ...report(), other: [] },
    ]
    for (const one of bad) assert.equal(parseRemoteReport(JSON.stringify(one)), null, JSON.stringify(one).slice(0, 80))
  })

  it('is kept by `ticket report` with the lists in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-remote-notes-'))
    assert.equal(receiveRemoteReport(dir, JSON.stringify(report())).isOk, true)
  })
})

describe('reportOf with what the hooks noted', () => {
  const noted = {
    shellRuns: [{ sessionId: 'a', name: 'app-42', pid: 1, run: { since: iso(45), command: 'cargo' } }, { sessionId: 'b', name: 'other-9', pid: 2, run: { since: iso(45), command: 'make' } }],
    authRefusals: [{ sessionId: 'c', name: 'app-43', pid: 3, at: iso(20), login: '/home/acme/.claude-b' }, { sessionId: 'd', name: 'other-9', pid: 4, at: iso(20), login: '/home/acme/.claude-c' }],
  }

  it('carries the waits and the refusals of the sessions it knows, with nothing else of the notes, and leaves a list out when it is empty', () => {
    const sent = reportOf('lab', [session(42), session(43)], [], NOW, noted)
    assert.deepEqual(sent.shellWaits, [wait])
    assert.deepEqual(sent.authRefusals, [refusal])
    assert.deepEqual(reportOf('lab', [session(42)], [], NOW, { shellRuns: [], authRefusals: [] }), { machine: 'lab', sentAt: NOW.toISOString(), sessions: [] })
    assert.equal('shellWaits' in reportOf('lab', [session(42)], [], NOW), false)
  })

  it('is what the machine sends to the node', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-notes-send-')))
    saveTicketSessions(p.ticketSessions, [session(42), session(43)])
    const calls: (string | undefined)[] = []
    const remote: RemoteHost = { run: (_to, _command, input) => (calls.push(input), { isOk: true, output: '' }) }
    const machines = { node: { ssh: 'node-host' }, lab: { hostname: 'lab-box', ssh: 'lab-host' } }
    const ticket = parseTicket({ worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker', machines, nodeMachine: 'node' })!
    const config = { ...base, launch: { ...(base.launch ?? { tmuxSession: 'team', members: [] }), ticket } } as typeof base
    assert.equal(sendRemoteReport(config, { ...fakePorts(), remote }, { machine: 'lab-box', now: () => NOW, signals: () => [], ticketSessionsPath: p.ticketSessions, noted: () => noted }), null)
    assert.deepEqual(parseRemoteReport(calls[0] ?? '')?.shellWaits, [wait])
  })
})

describe('the node and the notes of another machine', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-remote-notes-node-')))
  })
  const rules = (): readonly string[] => lintAll(loadContext(p, base, NOW, fakePorts().sessions)).active.map((one) => `${one.rule} ${one.subject}`)

  it('makes M-SHELL-WAIT and M-AUTH-REFUSED of the notes in a fresh report, as it does of its own sessions\' notes', () => {
    saveRemoteReport(p.remoteTicketSessions, report())
    assert.deepEqual(rules().filter((one) => /^M-(SHELL-WAIT|AUTH-REFUSED)/.test(one)).sort(), ['M-AUTH-REFUSED app-43', 'M-SHELL-WAIT app-42'])
  })

  it('makes nothing of the notes in a report that is too old, nor of a wait that is not long yet', () => {
    saveRemoteReport(p.remoteTicketSessions, report({ sentAt: iso(30) }))
    assert.deepEqual(rules().filter((one) => /^M-(SHELL-WAIT|AUTH-REFUSED)/.test(one)), [])
    saveRemoteReport(p.remoteTicketSessions, report({ shellWaits: [{ ...wait, since: iso(5) }], authRefusals: [] }))
    assert.deepEqual(rules().filter((one) => /^M-(SHELL-WAIT|AUTH-REFUSED)/.test(one)), [])
  })

  it('turns the notes into the shape of the node\'s own, naming the machine in the session id, and drops them when the report is stale', () => {
    const notes = remoteNotes([report()], NOW, 10 * 60_000)
    assert.deepEqual(notes.shellRuns, [{ sessionId: 'lab:app-42', name: 'app-42', pid: null, run: { since: wait.since, command: 'cargo' } }])
    assert.deepEqual(notes.authRefusals, [{ sessionId: 'lab:app-43', name: 'app-43', pid: null, at: refusal.at, login: refusal.login }])
    assert.deepEqual(remoteNotes([report({ sentAt: iso(11) })], NOW, 10 * 60_000), { shellRuns: [], authRefusals: [] })
    assert.deepEqual(remoteNotes([{ machine: 'lab', sentAt: iso(1), sessions: [] }], NOW, 600_000), { shellRuns: [], authRefusals: [] })
  })
})
