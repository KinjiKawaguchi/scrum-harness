import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { TokenUsage } from '../src/agency-runtime/types.ts'
import type { Config } from '../src/config.ts'
import type { RemoteHost, TranscriptFile } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { parseRemoteReport, receiveRemoteReport, saveRemoteReport, type RemoteReport } from '../src/tickets/remote-report.ts'
import { sendRemoteReport, type ReportDeps } from '../src/tickets/remote-send.ts'
import { parseRemoteUsage, REMOTE_USAGE_DAYS, type RemoteUsage } from '../src/tickets/remote-usage.ts'
import { teamFiles } from '../src/usage/attribution.ts'
import { EMPTY_INDEX, type CompactRow, type UsageIndex } from '../src/usage/index-store.ts'
import { readIndex } from '../src/usage/index-store.ts'
import { runUsageIndex } from '../src/usage/run.ts'
import { isTicketSessionName, usageNamesOf } from '../src/usage/team-sessions.ts'
import { ticketUsageOfThisMachine } from '../src/usage/ticket-usage.ts'
import { config as runtimeConfig } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'
import { writeIndexForTest } from './usage-index-file.ts'
import { assistantLine, fileOf, SESSION_A, SESSION_B, SESSION_OTHER, sendMessageLine, sourceOf, writeTranscript } from './usage-fixtures.ts'
import { readEvents } from '../src/activity/log.ts'

const SESSION_TICKET = '44444444-4444-4444-8444-444444444444'
const NAMES = new Map([[SESSION_A, 'TechLead'], [SESSION_B, 'SWE1'], [SESSION_OTHER, 'Liaison'], [SESSION_TICKET, 'app-42']])
const transcripts = { files: () => [], names: () => NAMES, scan: () => { throw new Error('not used') } }

const MACHINES = { node: { ssh: 'node-host' }, lab: { hostname: 'lab-box', ssh: 'lab-host' } }
const ticket = parseTicket({ worktrees: '/w', repos: { app: '/r/app' }, agent: 'AppWorker', machines: MACHINES, nodeMachine: 'node' })!
const config = { ...runtimeConfig, launch: { ...(runtimeConfig.launch ?? { tmuxSession: 'team', members: [] }), ticket } } as Config

const minute = (iso: string) => Date.parse(iso) / 60_000
/** $4 of the default model */
const row = (session: number, iso: string): CompactRow => [session, minute(iso), 0, 0, 1_000_000, 0, 0, 0, 0]
const index = (rows: readonly CompactRow[], updatedAt: Date = NOW): UsageIndex => ({ ...EMPTY_INDEX, updatedAt: updatedAt.toISOString(), sessionIds: [SESSION_A, SESSION_B, SESSION_OTHER, SESSION_TICKET], models: ['claude-opus-5-5'], rows })
const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const day = (date: string, costUsd: number) => ({ date, costUsd, tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } })
const labUsage: RemoteUsage = { offsetMinutes: 0, days: [day('2026-10-01', 3), day('2026-10-07', 2), day('2026-10-08', 5)] }
const report = (extra: Partial<RemoteReport> = {}): RemoteReport => ({ machine: 'lab', sentAt: minutesAgo(2), sessions: [], usage: labUsage, ...extra })

let p: Paths
let spawns = 0
beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-ticket-usage-')))
  spawns = 0
})

const usageOf = (machine = 'node-box', days = 3): { status: number | undefined; result: TokenUsage | undefined; message: string | undefined } => {
  const deps: RuntimeDeps = { p, config, now: NOW, machine, ports: fakePorts({ transcripts }), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
  const response = JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'tokenUsage', days }), deps).stdout) as { result?: TokenUsage; error?: { status: number; message: string } }
  return { status: response.error?.status, result: response.result, message: response.error?.message }
}

describe('the name of a ticket session', () => {
  it('is that of a ticket of one of the team\'s repositories, with the hash that tells two repositories of one word apart', () => {
    for (const name of ['app-42', 'app-42-1a2b3c', 'app-mobile-7']) assert.equal(isTicketSessionName(['example-org/app', 'example-org/app-mobile'], name), true, name)
  })

  it('is not a member\'s name, a ticket of another repository, or a number that no ticket has', () => {
    for (const name of ['TechLead', 'AppWorker', 'other-42', 'app-0', 'app-x', 'app-42-zzzzzz', 'xapp-42', 'app-42 ']) assert.equal(isTicketSessionName(['example-org/app'], name), false, name)
  })
})

describe('the transcripts read for the usage', () => {
  it('are those of the folders of the members and of the team\'s ticket sessions, and no other work', () => {
    const file = (path: string, project: string, sessionId: string): TranscriptFile => ({ path, project, sessionId, isSubagent: false, size: 1 })
    const files = [file('/m/1', '/m', SESSION_A), file('/t/1', '/t', SESSION_TICKET), file('/o/1', '/o', SESSION_OTHER)]
    assert.deepEqual(teamFiles(files, NAMES, usageNamesOf(config)).map((one) => one.path), ['/m/1', '/t/1'])
  })

  it('take a ticket session\'s worktree folder into the index, and what it sent into no member\'s activity', () => {
    mkdirSync(join(p.dir, 'cache'), { recursive: true })
    const folder = mkdtempSync(join(tmpdir(), 'scrum-ticket-usage-worktree-'))
    const path = join(folder, `${SESSION_TICKET}.jsonl`)
    writeTranscript(path, [assistantLine(), sendMessageLine({ id: 't1' })])
    runUsageIndex(p, config, sourceOf([fileOf(path, SESSION_TICKET, statSync(path).size, 'worktree')], NAMES), new Date('2026-11-24T10:30:00.000Z'))
    assert.deepEqual(readIndex(p.usageIndex)?.sessionIds, [SESSION_TICKET])
    assert.deepEqual(readEvents(p.activityLog), [])
  })
})

describe('tokenUsage with the team\'s ticket sessions', () => {
  beforeEach(() => writeIndexForTest(p, index([row(0, '2026-10-08T05:00:00Z'), row(3, '2026-10-08T04:00:00Z'), row(3, '2026-10-07T04:00:00Z'), row(2, '2026-10-08T05:00:00Z')])))

  it('counts the ticket sessions of this machine under one person of the machine, beside the members', () => {
    const { result } = usageOf()
    assert.deepEqual(result?.byDay, [
      { date: '2026-10-06', costUsd: {} },
      { date: '2026-10-07', costUsd: { 'tickets@node-box': 4 } },
      { date: '2026-10-08', costUsd: { TechLead: 4, 'tickets@node-box': 4 } },
    ])
    assert.deepEqual(result?.byPerson.map((one) => [one.person, one.costUsd]), [['tickets@node-box', 8], ['TechLead', 4]])
  })

  it('names this machine as the team lists it, not by its hostname', () => {
    assert.deepEqual(usageOf('lab-box').result?.byPerson.map((one) => one.person), ['tickets@lab', 'TechLead'])
  })

  it('adds what the last report of another machine says its ticket sessions spent, on the days asked', () => {
    saveRemoteReport(p.remoteTicketSessions, report())
    const { result } = usageOf('node')
    assert.deepEqual(result?.byDay.map((one) => one.costUsd), [{}, { 'tickets@node': 4, 'tickets@lab': 2 }, { TechLead: 4, 'tickets@node': 4, 'tickets@lab': 5 }])
    assert.deepEqual(result?.byPerson.map((one) => [one.person, one.costUsd, one.tokens.input]), [['tickets@node', 8, 2_000_000], ['tickets@lab', 7, 2_000_000], ['TechLead', 4, 1_000_000]])
  })

  it('answers with the other machine\'s usage alone when no session of this machine has any', () => {
    writeIndexForTest(p, { ...index([]), sessionIds: [] })
    saveRemoteReport(p.remoteTicketSessions, report())
    assert.deepEqual(usageOf('node').result?.byPerson.map((one) => [one.person, one.costUsd]), [['tickets@lab', 7]])
  })

  const unknown: readonly (readonly [string, Partial<RemoteReport>, RegExp])[] = [
    ['a report too old to count', { sentAt: minutesAgo(11) }, /lab has not reported its ticket sessions since/],
    ['a report with no usage', { usage: undefined }, /lab did not report what its ticket sessions spent/],
    ['a report whose days are cut in another time zone', { usage: { ...labUsage, offsetMinutes: 540 } }, /lab cuts the days of its usage in another time zone/],
  ]
  for (const [name, extra, says] of unknown) {
    it(`is 503, never less than was spent, for ${name}`, () => {
      const { usage: _usage, ...without } = report()
      saveRemoteReport(p.remoteTicketSessions, 'usage' in extra && extra.usage === undefined ? { ...without, ...extra } as RemoteReport : report(extra))
      const { status, message } = usageOf('node')
      assert.equal(status, 503)
      assert.match(message ?? '', says)
    })
  }

  it('does not count a report of a machine the team no longer lists, nor one this machine sent itself', () => {
    saveRemoteReport(p.remoteTicketSessions, report({ machine: 'gone', sentAt: minutesAgo(600) }))
    saveRemoteReport(p.remoteTicketSessions, report({ machine: 'node', sentAt: minutesAgo(600) }))
    assert.deepEqual(usageOf('node').result?.byPerson.map((one) => one.person), ['tickets@node', 'TechLead'])
  })
})

describe('the usage a machine reports', () => {
  it('is what its ticket sessions spent by day, summed, and none of the members\'', () => {
    writeIndexForTest(p, index([row(0, '2026-10-08T05:00:00Z'), row(3, '2026-10-08T04:00:00Z'), row(3, '2026-10-08T04:30:00Z'), row(3, '2026-07-01T04:00:00Z')]))
    const usage = ticketUsageOfThisMachine(p, config, transcripts, NOW, () => (spawns += 1))
    assert.deepEqual(usage, { offsetMinutes: 0, days: [{ date: '2026-10-08', costUsd: 8, tokens: { input: 2_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } }] })
    assert.equal(spawns, 0)
  })

  it('is none, and the read is started, before the transcripts were ever read', () => {
    assert.equal(ticketUsageOfThisMachine(p, config, transcripts, NOW, () => (spawns += 1)), undefined)
    assert.equal(spawns, 1)
  })

  it('is sent with the report, and kept by the node\'s machine', () => {
    const node = paths(mkdtempSync(join(tmpdir(), 'scrum-ticket-usage-node-')))
    const remote: RemoteHost = { run: (_destination, _command, input) => ({ isOk: receiveRemoteReport(node.remoteTicketSessions, input ?? '').isOk, output: '' }) }
    const deps: ReportDeps = { machine: 'lab-box', now: () => NOW, signals: () => [], ticketSessionsPath: p.ticketSessions, usage: () => labUsage }
    assert.equal(sendRemoteReport(config, { ...fakePorts(), remote }, deps), null)
    p = node
    writeIndexForTest(p, { ...index([]), sessionIds: [] })
    assert.deepEqual(usageOf('node').result?.byPerson.map((one) => [one.person, one.costUsd]), [['tickets@lab', 7]])
  })
})

describe('the usage in a report', () => {
  it('is read back as it was written', () => {
    assert.deepEqual(parseRemoteReport(JSON.stringify(report()))?.usage, labUsage)
  })

  const bad: readonly (readonly [string, unknown])[] = [
    ['days out of order', { ...labUsage, days: [day('2026-10-08', 1), day('2026-10-07', 1)] }],
    ['a day twice', { ...labUsage, days: [day('2026-10-08', 1), day('2026-10-08', 1)] }],
    ['a date that is not one', { ...labUsage, days: [day('2026-13-45', 1)] }],
    ['a negative cost', { ...labUsage, days: [day('2026-10-08', -1)] }],
    ['a cost that is not a number', { ...labUsage, days: [{ ...day('2026-10-08', 1), costUsd: '1' }] }],
    ['a fractional token count', { ...labUsage, days: [{ ...day('2026-10-08', 1), tokens: { input: 1.5, output: 0, cacheRead: 0, cacheWrite: 0 } }] }],
    ['a key it does not know', { ...labUsage, more: 1 }],
    ['a time zone that is none', { ...labUsage, offsetMinutes: 24 * 60 }],
    ['more days than are ever asked for', { ...labUsage, days: Array.from({ length: REMOTE_USAGE_DAYS + 1 }, (_, i) => day(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), 1)) }],
  ]
  for (const [name, usage] of bad) {
    it(`makes the report none when it has ${name}`, () => {
      assert.equal(parseRemoteUsage(usage), null)
      assert.equal(parseRemoteReport(JSON.stringify({ ...report(), usage })), null)
    })
  }
})
