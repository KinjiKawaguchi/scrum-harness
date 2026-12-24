import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { tellTicketLeads } from '../src/otherteams/ticket-leads.ts'
import type { AgentMessageSend } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world } from './talk-fixture.ts'

const w = world()
const configOf = (extra: object): Config => parseConfig({
  ...base, techlead: 'Lead', members: ['Alice'], orgUnit: 'app', boardTeamField: 'Team', otherTeams: { tell: true },
  runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
  launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: '/keys' } } } } },
  ...extra,
}) as Config

let previous: string | undefined
let shared: string
let own: Paths
let web: Paths
let epic: Paths
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const record = (over: object) => ({ key: 'k', name: 'x', at: NOW.toISOString(), field: null, value: null, adoptsUnassigned: false, teams: {}, ...over })
function seen(p: Paths, name: string): void {
  mkdirSync(dirname(p.memberStates), { recursive: true })
  writeFileSync(p.memberStates, `${JSON.stringify({ at: ago(10), sessionId: `s-${name}`, name, state: 'busy' })}\n`)
}
beforeEach(() => {
  previous = process.env.SCRUM_SHARED_DIR
  const root = mkdtempSync(join(tmpdir(), 'scrum-epic-unit-'))
  shared = join(root, 'shared')
  mkdirSync(shared, { recursive: true })
  process.env.SCRUM_SHARED_DIR = shared
  own = paths(join(root, 'own'))
  web = paths(join(root, 'web'))
  epic = paths(join(root, 'epic'))
  for (const p of [own, web, epic]) mkdirSync(join(p.dir, 'cache'), { recursive: true })
  const team = { team: { node: 'https://app.example.com' } }
  const definition = { ...w.definition, units: [{ id: 'app', label: 'app', ...team }, { id: 'web-unit', label: 'web', ...team }, { id: 'epic-100', label: 'Epic 100', ...team }], agents: [{ id: 'lead', label: 'Lead', unit: 'app' }, { id: 'alice', label: 'Alice', unit: 'app' }] }
  writeDefinition(own.talk, 3, w.signedDefinition(definition))
  // The team of the Epic has no value in the board's Team field, as the change says of such a team: its record has the unit alone.
  writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: {
    [own.dir]: record({ lead: 'Lead', unit: 'app' }),
    [web.dir]: record({ field: 'Team', value: 'web', lead: 'WebLead', unit: 'web-unit' }),
    [epic.dir]: record({ lead: 'EpicLead', unit: 'epic-100' }),
  } }))
  seen(web, 'WebLead')
  seen(epic, 'EpicLead')
  writeJson(own.ticketSessions, [{ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'b', base: 'main', worktree: '/w', startedAt: ago(300), deadSince: ago(20), deadReason: 'refused' }])
})
afterEach(() => {
  if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
  else process.env.SCRUM_SHARED_DIR = previous
})

function run(config: Config, epicTeam: string | null): { readonly teams: readonly (string | undefined)[]; readonly told: readonly string[] } {
  const items = [issue(100, { team: epicTeam, status: 'Next' }), issue(1, { team: null, epic: 'app#100', status: 'In Progress' })]
  saveSnapshot(own, { ...snapshot(items), fetchedAt: NOW.toISOString() })
  const sent: AgentMessageSend[] = []
  const ports = fakePorts({ agentMessages: { send: (message) => (sent.push(message), { kind: 'taken', id: 'm', state: 'delivered' }) } })
  const teams = lintAll(loadContext(own, config, NOW, ports.sessions)).active.filter((one) => one.rule === 'M-TICKET-DEAD').map((one) => one.team)
  tellTicketLeads(own, config, ports, NOW, 'box-1', shared)
  return { teams, told: sent.map((one) => `${one.toTeam} ${one.to}`) }
}

describe('who is told of a ticket under an Epic that a unit carries', () => {
  it('is the lead of the board value where no name is configured', () => {
    assert.deepEqual(run(configOf({}), 'web'), { teams: ['web'], told: ['web-unit WebLead'] })
  })
  it('is the lead of the unit where the name is configured and the Epic has no Team value', () => {
    assert.deepEqual(run(configOf({ epicTeamName: 'epic-{number}' }), null), { teams: ['epic-100'], told: ['epic-100 EpicLead'] })
  })
  it('is the lead of the unit where the name is configured and the Epic has the value of another team', () => {
    assert.deepEqual(run(configOf({ epicTeamName: 'epic-{number}' }), 'web'), { teams: ['epic-100'], told: ['epic-100 EpicLead'] })
  })
})
