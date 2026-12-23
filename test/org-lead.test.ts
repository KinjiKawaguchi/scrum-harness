import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { parseConfig, parseSprint, type Config } from '../src/config.ts'
import { withOperations } from '../src/config-operations.ts'
import { roleOf } from '../src/team/identity.ts'
import { leadOf } from '../src/settings/lead.ts'
import { readApplied, type AppliedState } from '../src/settings/applied.ts'
import type { Definition, UnitEntry } from '../src/talk/definition.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, talkConfig, world, type World } from './talk-fixture.ts'

type Obj = Record<string, unknown>

const unit = (id: string, parent: string | null, head: string | null): UnitEntry => ({ id, parent, head, hasTeam: false, talkCustody: null, team: null, targets: [], aims: [], skippedAims: 0 })
const agent = (id: string, label: string | null) => ({ id, label, unit: null, settings: { job: null, brief: null, runsOn: null } })
const definition = (units: readonly UnitEntry[], head: string | null, agents = [agent('boss', 'Boss'), agent('chief', 'Chief'), agent('lead-a', 'LeadA')]): Definition =>
  ({ org: 'acme', version: 1, people: [], revoked: new Set(), units, agents, head, delegatedAgents: [], kpis: [], teamAims: {}, teamSkippedAims: {} }) as unknown as Definition

describe('the lead of a unit', () => {
  it('is the agent that heads the unit', () => {
    const defined = definition([unit('top', null, 'chief'), unit('app', 'top', 'lead-a')], 'boss')
    assert.deepEqual(leadOf(defined, 'app'), { id: 'lead-a', label: 'LeadA' })
  })

  it('is the head of the unit above where the unit names none, and so on up to the org\'s head', () => {
    const defined = definition([unit('top', null, 'chief'), unit('mid', 'top', null), unit('app', 'mid', null)], 'boss')
    assert.deepEqual(leadOf(defined, 'app'), { id: 'chief', label: 'Chief' })
    const noneAbove = definition([unit('top', null, null), unit('app', 'top', null)], 'boss')
    assert.deepEqual(leadOf(noneAbove, 'app'), { id: 'boss', label: 'Boss' })
  })

  it('is none where the head is not an agent of the definition (a person is no session), where nothing names a head, or where the unit is not there', () => {
    assert.equal(leadOf(definition([unit('app', null, 'a-person')], 'boss'), 'app'), null)
    assert.equal(leadOf(definition([unit('app', null, null)], null), 'app'), null)
    assert.equal(leadOf(definition([unit('app', null, null)], 'a-person'), 'app'), null)
    assert.deepEqual(leadOf(definition([], 'boss'), 'missing'), { id: 'boss', label: 'Boss' })
  })

  it('does not loop where units name each other as the unit above', () => {
    const looped = definition([unit('a', 'b', null), unit('b', 'a', null)], 'boss')
    assert.deepEqual(leadOf(looped, 'a'), { id: 'boss', label: 'Boss' })
  })
})

describe('the team\'s lead the definition gives', () => {
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], alerts: { enabled: false, liaison: 'Liaison' }, launch: undefined }) as Config
  const state = (lead: unknown, agents: readonly unknown[] = []): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], ...(agents.length === 0 ? {} : { agents }), ...(lead === undefined ? {} : { lead }) } as never } })
  const readers = { sprint: parseSprint }

  it('takes the label of the agent as the lead of the team, and is the lead\'s role for a session of that name', () => {
    const taken = withOperations(file, state({ id: 'lead-a', label: 'LeadA' }), readers)
    assert.equal(taken.techlead, 'LeadA')
    assert.equal(roleOf('LeadA', taken), 'techlead')
    assert.equal(roleOf('FileLead', taken), null)
    assert.deepEqual(taken.orgOperations?.taken, ['techlead'])
    assert.deepEqual(taken.orgOperations?.differs, ['techlead'])
  })

  it('names no difference where the file has the same lead', () => {
    const taken = withOperations(file, state({ id: 'x', label: 'FileLead' }), readers)
    assert.equal(taken.techlead, 'FileLead')
    assert.deepEqual(taken.orgOperations?.differs, [])
  })

  it('keeps the file\'s lead where the label cannot be a session\'s name or there is none, and where the definition names no lead', () => {
    for (const lead of [{ id: 'x', label: 'Has Space' }, { id: 'x', label: null }, { id: 'x', label: '../etc' }, 'LeadA', null, []]) {
      const taken = withOperations(file, state(lead), readers)
      assert.equal(taken.techlead, 'FileLead', JSON.stringify(lead))
    }
    assert.equal(withOperations(file, state(undefined), readers), file)
  })

  it('is not a member as well, so a team\'s lead is not handed a member\'s work', () => {
    const agents = [{ participant: 'lead-a', id: 'lead-a', label: 'LeadA' }, { participant: 'swe', id: 'swe', label: 'SWE9' }]
    const taken = withOperations(file, state({ id: 'lead-a', label: 'LeadA' }, agents), readers)
    assert.deepEqual(taken.members, ['SWE9'])
  })
})

describe('the lead kept with the applied settings', () => {
  let p: Paths
  let w: World
  let config: Config
  const SETTINGS: Obj = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }], talkCustody: ['hardware'] }
  const body = (version: number, units: readonly Obj[], agents: readonly Obj[], head?: string): Obj => ({
    org: 'acme', label: 'Acme', version, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: w.root.publicKey }, revoked: [], at: '2026-11-24T12:00:00Z',
    people: [{ id: 'owner', label: 'Alice', account: 'alice', devices: [] }], units, agents, ...(head === undefined ? {} : { head }),
  })
  const app = { id: 'app', label: 'App', parent: 'top', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner' } } }
  const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const apply = (definitionBody: Obj): number | undefined =>
    (JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'applySettings', settings: SETTINGS, definition: w.signedDefinition(definitionBody) }), deps()).stdout) as { result?: { applied: number } }).result?.applied

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-')))
    w = world()
    config = talkConfig(baseConfig, w)
  })

  it('keeps the agent that heads the unit above, and the one that heads the unit itself once it does', () => {
    const agents = [{ id: 'chief', label: 'Chief', unit: 'top' }, { id: 'lead-a', label: 'LeadA', unit: 'app' }]
    assert.equal(apply(body(5, [{ id: 'top', label: 'Top', head: 'chief' }, app], agents)), 5)
    assert.deepEqual(readApplied(join(p.dir, 'talk'))?.settings.lead, { id: 'chief', label: 'Chief' })
    assert.equal(apply(body(6, [{ id: 'top', label: 'Top', head: 'chief' }, { ...app, head: 'lead-a' }], agents)), 6)
    assert.deepEqual(readApplied(join(p.dir, 'talk'))?.settings.lead, { id: 'lead-a', label: 'LeadA' })
  })

  it('keeps the org\'s head where no unit names one', () => {
    const agents = [{ id: 'chief', label: 'Chief', unit: 'top' }]
    assert.equal(apply(body(5, [{ id: 'top', label: 'Top' }, app], agents, 'chief')), 5)
    assert.deepEqual(readApplied(join(p.dir, 'talk'))?.settings.lead, { id: 'chief', label: 'Chief' })
  })

  it('keeps none where the definition names no head that is an agent', () => {
    assert.equal(apply(body(5, [{ id: 'top', label: 'Top' }, app], [])), 5)
    assert.equal(readApplied(join(p.dir, 'talk'))?.settings.lead, undefined)
  })
})
