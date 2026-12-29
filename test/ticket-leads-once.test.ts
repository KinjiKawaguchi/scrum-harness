import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { tellLeadOfFindings } from '../src/otherteams/tell.ts'
import { tellTicketLeads } from '../src/otherteams/ticket-leads.ts'
import type { AgentMessageOutcome, AgentMessageSend } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const raw = (unit: string, over: object = {}): object => ({
  ...base, techlead: 'Lead', members: ['Alice'], orgUnit: unit, otherTeams: { tell: true },
  runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: unit } },
  launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: '/keys' } } } } },
  ...over,
})
const items = [issue(100, { team: 'web', status: 'Next' }), issue(1, { team: null, epic: 'app#100', status: 'In Progress' })]
const session = (number: number, over: Partial<TicketSession> = {}): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: 'b', base: 'main', worktree: '/w', startedAt: ago(300), deadSince: ago(20), deadReason: 'refused', ...over })
const record = (over: object): object => ({ key: 'k', name: 'x', at: NOW.toISOString(), field: null, value: null, adoptsUnassigned: false, teams: {}, ...over })

let previous: string | undefined
let shared: string
let epic: Paths
let reader: Paths
let web: Paths
const taken = (): AgentMessageOutcome => ({ kind: 'taken', id: 'm', state: 'delivered' })
const portsInto = (sent: AgentMessageSend[], answer: () => AgentMessageOutcome = taken) => fakePorts({ agentMessages: { send: (message) => (sent.push(message), answer()) } })
const write = (p: Paths, config: object): Config => {
  writeJson(join(p.dir, 'config.json'), config)
  return parseConfig(config) as Config
}

describe('the lead of the team a ticket is for', () => {
  beforeEach(() => {
    previous = process.env.SCRUM_SHARED_DIR
    const root = mkdtempSync(join(tmpdir(), 'scrum-red-756-'))
    shared = join(root, 'shared')
    process.env.SCRUM_SHARED_DIR = shared
    const teams = join(root, 'teams')
    epic = paths(join(teams, 'epic'))
    reader = paths(join(teams, 'reader'))
    web = paths(join(teams, 'web'))
    mkdirSync(shared, { recursive: true })
    for (const p of [epic, reader, web]) {
      mkdirSync(join(p.dir, 'cache'), { recursive: true })
      saveSnapshot(p, { ...snapshot(items), fetchedAt: NOW.toISOString() })
    }
    writeJson(epic.ticketSessions, [session(1)])
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [epic.dir]: record({ lead: 'Lead', unit: 'epic-unit' }), [reader.dir]: record({ lead: 'Lead', unit: 'reader-unit' }), [web.dir]: record({ field: 'Team', value: 'web', lead: 'WebLead', unit: 'web-unit' }) } }))
    mkdirSync(dirname(web.memberStates), { recursive: true })
    writeFileSync(web.memberStates, `${JSON.stringify({ at: ago(30), sessionId: 's', name: 'WebLead', state: 'busy' })}\n`)
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
    else process.env.SCRUM_SHARED_DIR = previous
  })

  it('is told once by the team that started the session', () => {
    const sent: AgentMessageSend[] = []
    tellTicketLeads(epic, write(epic, raw('epic-unit')), portsInto(sent), NOW, 'box-1', shared)
    assert.deepEqual(sent.map((one) => `${one.toTeam} ${one.to}`), ['web-unit WebLead'])
  })

  it('is not told again by a team that only reads the findings of the team that started the session', () => {
    const sent: AgentMessageSend[] = []
    const ports = portsInto(sent)
    const epicConfig = write(epic, raw('epic-unit'))
    const readerConfig = write(reader, raw('reader-unit', { otherTeams: { enabled: true, tell: true } }))
    tellTicketLeads(epic, epicConfig, ports, NOW, 'box-1', shared)
    // The reader takes a team whose tickets the node does not serve as not read, so the folder it reads names no ticket section here; its records are the same.
    write(epic, raw('epic-unit', { launch: undefined }))
    const read = lintAll(loadContext(reader, readerConfig, NOW, ports.sessions)).active.map((finding) => `${finding.subject} ${finding.team}`)
    assert.ok(read.includes('epic/app-1 web'), `the reader has the finding: ${read.join(', ')}`)
    tellTicketLeads(reader, readerConfig, ports, NOW, 'box-1', shared)
    assert.equal(sent.length, 1, sent.map((one) => one.text).join('\n---\n'))
  })

  it('is told once when it is also the lead above the team that started the session', () => {
    const sent: AgentMessageSend[] = []
    const ports = portsInto(sent)
    const config = write(epic, raw('epic-unit', { upperLead: { team: 'web-unit', name: 'WebLead' } }))
    tellLeadOfFindings(epic, config, ports, NOW, 'box-1')
    tellTicketLeads(epic, config, ports, NOW, 'box-1', shared)
    const about = sent.filter((one) => one.text.includes('M-TICKET-DEAD app-1'))
    assert.equal(about.length, 1, about.map((one) => `${one.to}: ${one.text}`).join('\n---\n'))
  })

  it('is told where the lead above is another agent of the same unit', () => {
    const sent: AgentMessageSend[] = []
    const config = write(epic, raw('epic-unit', { upperLead: { team: 'web-unit', name: 'OtherLead' } }))
    tellTicketLeads(epic, config, portsInto(sent), NOW, 'box-1', shared)
    assert.deepEqual(sent.map((one) => one.to), ['WebLead'])
  })

  it('is told where the lead above has the same name in another unit', () => {
    const sent: AgentMessageSend[] = []
    const config = write(epic, raw('epic-unit', { upperLead: { team: 'other-unit', name: 'WebLead' } }))
    tellTicketLeads(epic, config, portsInto(sent), NOW, 'box-1', shared)
    assert.deepEqual(sent.map((one) => one.toTeam), ['web-unit'])
  })
})
