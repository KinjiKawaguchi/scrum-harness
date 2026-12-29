import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { tellTicketLeads } from '../src/otherteams/ticket-leads.ts'
import type { AgentMessageSend } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world } from './talk-fixture.ts'

const w = world()
const config = parseConfig({
  ...base, techlead: 'Lead', members: ['Alice'], orgUnit: 'app', boardTeamField: 'Team', otherTeams: { tell: true },
  runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
  launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: '/keys' } } } } },
}) as Config

let previous: string | undefined
let shared: string
let own: Paths
let web: Paths
let other: Paths
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const record = (over: object) => ({ key: 'k', name: 'x', at: NOW.toISOString(), field: null, value: null, adoptsUnassigned: false, teams: {}, ...over })
function seen(p: Paths, name: string): void {
  mkdirSync(dirname(p.memberStates), { recursive: true })
  writeFileSync(p.memberStates, `${JSON.stringify({ at: ago(10), sessionId: `s-${name}`, name, state: 'busy' })}\n`)
}
beforeEach(() => {
  previous = process.env.SCRUM_SHARED_DIR
  const root = mkdtempSync(join(tmpdir(), 'scrum-lead-by-unit-'))
  shared = join(root, 'shared')
  mkdirSync(shared, { recursive: true })
  process.env.SCRUM_SHARED_DIR = shared
  own = paths(join(root, 'own'))
  web = paths(join(root, 'web'))
  other = paths(join(root, 'other'))
  for (const p of [own, web, other]) mkdirSync(join(p.dir, 'cache'), { recursive: true })
  const team = { team: { node: 'https://app.example.com' } }
  const definition = { ...w.definition, units: [{ id: 'app', label: 'app', ...team }, { id: 'web', label: 'web', ...team }, { id: 'web-unit', label: 'web unit', ...team }], agents: [{ id: 'lead', label: 'Lead', unit: 'app' }, { id: 'alice', label: 'Alice', unit: 'app' }] }
  writeDefinition(own.talk, 3, w.signedDefinition(definition))
  writeJson(own.ticketSessions, [{ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'b', base: 'main', worktree: '/w', startedAt: ago(300), deadSince: ago(20), deadReason: 'refused' }])
})
afterEach(() => {
  if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
  else process.env.SCRUM_SHARED_DIR = previous
})

/** What the lead of this team tells of a ticket under an Epic that has the Team value `epicTeam`, with the teams of the machine as the given records say. */
function told(records: Record<string, object>, epicTeam: string): readonly string[] {
  const items = [issue(100, { team: epicTeam, status: 'Next' }), issue(1, { team: null, epic: 'app#100', status: 'In Progress' })]
  saveSnapshot(own, { ...snapshot(items), fetchedAt: NOW.toISOString() })
  writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records }))
  const sent: AgentMessageSend[] = []
  const ports = fakePorts({ agentMessages: { send: (message) => (sent.push(message), { kind: 'taken', id: 'm', state: 'delivered' }) } })
  tellTicketLeads(own, config, ports, NOW, 'box-1', shared)
  return sent.map((one) => `${one.toTeam} ${one.to}`)
}

describe('the lead that is told of tickets for a Team value', () => {
  it('is the lead of the team that has the value, and none where that lead is not running even if another running team has a unit named alike', () => {
    seen(other, 'OtherLead')
    const records = (isWebRunning: boolean) => {
      if (isWebRunning) seen(web, 'WebLead')
      return { [own.dir]: record({ lead: 'Lead', unit: 'app' }), [web.dir]: record({ field: 'Team', value: 'web', lead: 'WebLead', unit: 'web-unit' }), [other.dir]: record({ lead: 'OtherLead', unit: 'web' }) }
    }
    assert.deepEqual(told(records(false), 'web'), [])
    assert.deepEqual(told(records(true), 'web'), ['web-unit WebLead'])
  })

  it('is the lead of the team that has the unit where no team of the board has the value', () => {
    seen(other, 'OtherLead')
    const records = { [own.dir]: record({ lead: 'Lead', unit: 'app' }), [other.dir]: record({ lead: 'OtherLead', unit: 'web' }) }
    assert.deepEqual(told(records, 'web'), ['web OtherLead'])
  })

  it('is found by the unit whatever the case of its letters is', () => {
    seen(other, 'OtherLead')
    const records = { [own.dir]: record({ lead: 'Lead', unit: 'app' }), [other.dir]: record({ lead: 'OtherLead', unit: 'Web' }) }
    assert.deepEqual(told(records, 'web'), ['Web OtherLead'])
  })

  it('is found by the unit whatever the case of the letters of the value is', () => {
    seen(other, 'OtherLead')
    const records = { [own.dir]: record({ lead: 'Lead', unit: 'app' }), [other.dir]: record({ lead: 'OtherLead', unit: 'web' }) }
    assert.deepEqual(told(records, 'WEB'), ['web OtherLead'])
  })

  it('is not found by the value of a team on another board, which does not make the value known to this one', () => {
    seen(other, 'OtherLead')
    const records = { [own.dir]: record({ lead: 'Lead', unit: 'app' }), [web.dir]: record({ key: 'elsewhere', field: 'Team', value: 'web', lead: 'WebLead', unit: 'web-unit' }), [other.dir]: record({ lead: 'OtherLead', unit: 'web' }) }
    assert.deepEqual(told(records, 'web'), ['web OtherLead'])
  })

  it('is never this team itself, though a unit of its own record is named for the value and its lead is running', () => {
    seen(own, 'Lead')
    const records = { [own.dir]: record({ lead: 'Lead', unit: 'web' }) }
    assert.deepEqual(told(records, 'web'), [])
  })
})
