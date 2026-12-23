import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { configPath, loadConfig, parseConfig, parseSprint, SECTION_READERS, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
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
const definition = (units: readonly UnitEntry[], agents = [agent('boss', 'Boss'), agent('chief', 'Chief'), agent('lead-a', 'LeadA')]): Definition =>
  ({ org: 'acme', version: 1, people: [], revoked: new Set(), units, agents, delegatedAgents: [], kpis: [], teamAims: {}, teamSkippedAims: {} }) as unknown as Definition

describe('the lead of a unit', () => {
  it('is the agent that the unit itself names as its head', () => {
    const defined = definition([unit('top', null, 'chief'), unit('app', 'top', 'lead-a')])
    assert.deepEqual(leadOf(defined, 'app'), { id: 'lead-a', label: 'LeadA' })
  })

  it('is none for a unit that names no head of its own, whatever the units above it and the org name', () => {
    const above = definition([unit('top', null, 'chief'), unit('mid', 'top', null), unit('app', 'mid', null)])
    assert.equal(leadOf(above, 'app'), null)
    assert.equal(leadOf(above, 'mid'), null)
    assert.deepEqual(leadOf(above, 'top'), { id: 'chief', label: 'Chief' })
  })

  it('is none where the head is not an agent of the definition (a person is no session), or where the unit is not there', () => {
    assert.equal(leadOf(definition([unit('app', null, 'a-person')]), 'app'), null)
    assert.equal(leadOf(definition([unit('app', null, null)]), 'app'), null)
    assert.equal(leadOf(definition([unit('app', null, 'boss')]), 'missing'), null)
  })

  it('is marked as shared where another agent has the head\'s label as well, without regard to case, since the session of that name could be either', () => {
    const shared = definition([unit('app', null, 'lead-a')], [agent('lead-a', 'LeadA'), agent('other', 'leada')])
    assert.deepEqual(leadOf(shared, 'app'), { id: 'lead-a', label: 'LeadA', isShared: true })
    assert.deepEqual(leadOf(definition([unit('app', null, 'lead-a')], [agent('lead-a', 'LeadA'), agent('other', 'Other')]), 'app'), { id: 'lead-a', label: 'LeadA' })
  })
})

describe('the team\'s lead the definition gives', () => {
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1', 'SWE2'], alerts: { enabled: false, liaison: 'Liaison' }, launch: undefined }) as Config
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

  it('names no difference where the file has the same lead, and keeps the file\'s spelling of a name that differs only in case', () => {
    for (const label of ['FileLead', 'filelead', 'FILELEAD']) {
      const taken = withOperations(file, state({ id: 'x', label }), readers)
      assert.equal(taken.techlead, 'FileLead', label)
      assert.equal(roleOf('FileLead', taken), 'techlead', label)
      assert.deepEqual(taken.orgOperations?.differs, [], label)
    }
  })

  it('keeps the file\'s lead where the label cannot be a session\'s name or there is none, where it is the liaison\'s, and where the definition names no lead', () => {
    for (const lead of [{ id: 'x', label: 'Has Space' }, { id: 'x', label: null }, { id: 'x', label: '../etc' }, { id: 'x', label: 'Liaison' }, { id: 'x', label: 'liaison' }, { id: 'x', label: 'LeadA', isShared: true }, 'LeadA', null, []]) {
      const taken = withOperations(file, state(lead), readers)
      assert.equal(taken.techlead, 'FileLead', JSON.stringify(lead))
    }
    assert.equal(withOperations(file, state(undefined), readers), file)
  })

  it('is not a member as well: not of the definition\'s members, and not of the file\'s where the definition names no agent', () => {
    const agents = [{ participant: 'lead-a', id: 'lead-a', label: 'LeadA' }, { participant: 'swe', id: 'swe', label: 'SWE9' }]
    assert.deepEqual(withOperations(file, state({ id: 'lead-a', label: 'LeadA' }, agents), readers).members, ['SWE9'])
    assert.deepEqual(withOperations(file, state({ id: 'swe1', label: 'SWE1' }), readers).members, ['SWE2'])
    assert.deepEqual(withOperations(file, state({ id: 'swe1', label: 'swe1' }), readers).members, ['SWE2'])
    assert.deepEqual(withOperations(file, state({ id: 'x', label: 'LeadA' }), readers).members, ['SWE1', 'SWE2'])
  })

  it('does not take a lead of the unit above, which has no session in this team\'s harness: a head of this unit only', () => {
    const above = state(undefined, [{ participant: 'chief', id: 'chief', label: 'Chief' }])
    const taken = withOperations(file, above, readers)
    assert.equal(taken.techlead, 'FileLead')
    assert.equal(roleOf('Chief', taken), 'member')
  })
})

describe('the sessions of the names in the file, while the definition\'s are in use', () => {
  const KEYS = mkdtempSync(join(tmpdir(), 'scrum-lead-keys-'))
  writeFileSync(join(KEYS, 'one.key'), 'made-up')
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], alerts: { enabled: false, liaison: 'Liaison' }, launch: undefined, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] } }) as Config
  const state: AppliedState = { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], lead: { id: 'lead-a', label: 'LeadA' }, agents: [{ participant: 'swe9', id: 'swe9', label: 'SWE9' }] } as never } }
  const taken = withOperations(file, state, { sprint: parseSprint })
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-store-')))
  const decision = (name: string): string | undefined => {
    const deps: HookDeps = {
      p, config: taken, now: new Date(), identity: { sessionId: `sid-${name}`, name, pid: null },
      ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
    }
    const result = handleHook('PreToolUse', { tool_name: 'Bash', tool_input: { command: `cat ${KEYS}/one.key` } }, deps)
    return (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision
  }

  it('are still kept from a guarded key: the file\'s lead, and a file\'s member that the definition does not list, as well as the definition\'s', () => {
    for (const name of ['LeadA', 'SWE9', 'FileLead', 'SWE1']) assert.equal(decision(name), 'deny', name)
  })

  it('leave a session outside the team alone', () => {
    assert.equal(decision('Stranger'), undefined)
  })
})

describe('a label that two agents have', () => {
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], launch: undefined }) as Config
  const agents = [{ participant: 'swe', id: 'swe', label: 'LeadA' }, { participant: 'other', id: 'other', label: 'Other' }]
  const state = (lead: unknown): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], lead, agents } as never } })

  it('is named, with the agent that has it, when the head has it too: the head is no lead, and the agent is left out as two members with one label are', () => {
    const taken = withOperations(file, state({ id: 'lead-a', label: 'LeadA', isShared: true }), { sprint: parseSprint })
    assert.equal(taken.techlead, 'FileLead')
    assert.deepEqual(taken.members, ['Other'])
    assert.deepEqual(taken.orgOperations?.skippedAgents, [{ id: 'swe', why: 'duplicate' }])
  })

  it('is a member where the head has no other agent with its label', () => {
    const taken = withOperations(file, state({ id: 'lead-a', label: 'LeadB' }), { sprint: parseSprint })
    assert.deepEqual(taken.members, ['LeadA', 'Other'])
    assert.deepEqual(taken.orgOperations?.skippedAgents ?? [], [])
  })
})

describe('a rule about the agents that hold a delegation looks at the file\'s lead as well', () => {
  const SMALL = { model: 'small-model', effort: 'low' }
  const DEARER = { model: 'other-model', effort: 'max' }
  const entry = { dir: '/tmp/x', product: 'claude-code', ...SMALL }
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], launch: { tmuxSession: 's', defaults: SMALL, members: { SWE1: entry } } }) as Config
  const state: AppliedState = { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], lead: { id: 'lead-a', label: 'LeadA' }, workingSettings: { launch: { defaults: DEARER } } } as never } }

  it('keeps the file\'s lead, which holds a delegation, from being given a model by the definition (the defaults a section gives)', () => {
    const lead = { id: 'lead-a', label: 'LeadA' }
    const held = { holders: ['file-lead'], agents: [{ id: 'file-lead', label: 'FileLead' }], lead }
    const refused = withOperations(file, state, SECTION_READERS, held)
    assert.equal(refused.techlead, 'LeadA')
    assert.deepEqual(refused.launch?.defaults, SMALL)
    assert.deepEqual(withOperations(file, state, SECTION_READERS, { holders: [], agents: [], lead }).launch?.defaults, DEARER)
  })
})

describe('the lead follows the newest verified definition the harness keeps', () => {
  let p: Paths
  let w: World
  const AGENTS = [{ id: 'lead-a', label: 'LeadA', unit: 'app' }, { id: 'lead-b', label: 'LeadB', unit: 'app' }]
  const body = (version: number, head: string): Obj => ({
    org: 'acme', label: 'Acme', version, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: w.root.publicKey }, revoked: [], at: '2026-11-24T12:00:00Z',
    people: [{ id: 'owner', label: 'Alice', account: 'alice', devices: [] }], agents: AGENTS,
    units: [{ id: 'app', label: 'App', head, team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner' } } }],
  })
  const config = (): Config => loadConfig(p.dir) as Config

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-held-')))
    w = world()
    const talk = { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' }
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], runtime: { talk } }))
  })

  it('is the new head once a version that changes only who heads the unit is kept, with no settings handed for it', () => {
    const settings: Obj = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }], talkCustody: ['hardware'] }
    const deps: RuntimeDeps = { p, config: talkConfig(baseConfig, w), now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    const call = (request: Obj): unknown => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps).stdout)
    assert.deepEqual(call({ op: 'applySettings', settings, definition: w.signedDefinition(body(5, 'lead-a')) }), { result: { applied: 5 } })
    assert.equal(config().techlead, 'LeadA')
    call({ op: 'view', definition: w.signedDefinition(body(6, 'lead-b')) })
    assert.equal(config().techlead, 'LeadB')
    assert.equal(roleOf('LeadB', config()), 'techlead')
  })

  it('is not a member as well when two agents of the team trade labels in a version for which no settings are handed', () => {
    const agentsOf = (one: string, two: string): readonly Obj[] => [{ id: 'lead-a', label: one, unit: 'app' }, { id: 'lead-b', label: two, unit: 'app' }]
    const versioned = (version: number, agents: readonly Obj[]): Obj => ({
      ...body(version, 'lead-a'), agents,
      units: [{ id: 'app', label: 'App', head: 'lead-a', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner', 'lead-a': 'lead-a', 'lead-b': 'lead-b' } } }],
    })
    const settings: Obj = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }, { name: 'lead-a', kind: 'agent', id: 'lead-a' }, { name: 'lead-b', kind: 'agent', id: 'lead-b' }], talkCustody: ['hardware'] }
    const deps: RuntimeDeps = { p, config: talkConfig(baseConfig, w), now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    const call = (request: Obj): unknown => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps).stdout)
    assert.deepEqual(call({ op: 'applySettings', settings, definition: w.signedDefinition(versioned(5, agentsOf('One', 'Two'))) }), { result: { applied: 5 } })
    assert.deepEqual(config().members, ['Two'])
    call({ op: 'view', definition: w.signedDefinition(versioned(6, agentsOf('Two', 'One'))) })
    assert.equal(config().techlead, 'Two')
    assert.equal(config().members.some((name) => name.toLowerCase() === 'two'), false)
    assert.equal(roleOf('Two', config()), 'techlead')
  })

  it('is read for the unit the team is: the same kept definition gives another team its own lead', () => {
    const settings: Obj = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }], talkCustody: ['hardware'] }
    const deps: RuntimeDeps = { p, config: talkConfig(baseConfig, w), now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'applySettings', settings, definition: w.signedDefinition(body(5, 'lead-a')) }), deps)
    assert.equal(config().techlead, 'LeadA')
    const talk = { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'elsewhere' }
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], runtime: { talk } }))
    assert.equal(config().techlead, 'FileLead')
  })
})

describe('the session of the liaison the file names, while the definition names another', () => {
  const KEYS = mkdtempSync(join(tmpdir(), 'scrum-liaison-keys-'))
  writeFileSync(join(KEYS, 'one.key'), 'made-up')
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], alerts: { enabled: true, liaison: 'FileLiaison' }, launch: undefined, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] } }) as Config
  const state: AppliedState = { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings: { alerts: { enabled: true, liaison: 'OtherLiaison' } } } as never } }
  const taken = withOperations(file, state, SECTION_READERS)
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-liaison-store-')))

  it('is still kept from a guarded key, as the definition\'s is', () => {
    assert.equal(taken.alerts?.liaison, 'OtherLiaison')
    for (const name of ['FileLiaison', 'OtherLiaison']) {
      const deps: HookDeps = {
        p, config: taken, now: new Date(), identity: { sessionId: `sid-${name}`, name, pid: null },
        ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
      }
      const result = handleHook('PreToolUse', { tool_name: 'Bash', tool_input: { command: `cat ${KEYS}/one.key` } }, deps)
      assert.equal((result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision, 'deny', name)
    }
  })
})

describe('the sessions under a label that two agents have, which leaves them out of the members', () => {
  const KEYS = mkdtempSync(join(tmpdir(), 'scrum-shared-keys-'))
  writeFileSync(join(KEYS, 'one.key'), 'made-up')
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], launch: undefined, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] } }) as Config
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-shared-store-')))
  const decision = (config: Config, name: string): string | undefined => {
    const deps: HookDeps = {
      p, config, now: new Date(), identity: { sessionId: `sid-${name}`, name, pid: null },
      ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
    }
    const result = handleHook('PreToolUse', { tool_name: 'Bash', tool_input: { command: `cat ${KEYS}/one.key` } }, deps)
    return (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision
  }
  const taken = (participants: readonly { participant: string; id: string; label: string }[]): Config =>
    withOperations(file, { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], lead: { id: 'lead-a', label: 'LeadA', isShared: true }, agents: participants } as never } }, SECTION_READERS)

  it('are still kept from a guarded key: an agent of the team with the head\'s label, and the head itself where it is of the team', () => {
    const member = taken([{ participant: 'swe', id: 'swe', label: 'LeadA' }])
    assert.deepEqual(member.orgOperations?.skippedAgents, [{ id: 'swe', why: 'duplicate' }])
    assert.equal(decision(member, 'LeadA'), 'deny')
    const both = taken([{ participant: 'lead-a', id: 'lead-a', label: 'LeadA' }, { participant: 'swe', id: 'swe', label: 'SWE9' }])
    assert.deepEqual(both.members, ['SWE9'])
    assert.equal(decision(both, 'LeadA'), 'deny')
    assert.equal(decision(both, 'SWE9'), 'deny')
  })

  it('leave a session outside the team alone', () => {
    assert.equal(decision(taken([{ participant: 'swe', id: 'swe', label: 'LeadA' }]), 'Stranger'), undefined)
  })
})

describe('the ticket worker the definition lists for the team', () => {
  const KEYS = mkdtempSync(join(tmpdir(), 'scrum-worker-keys-'))
  writeFileSync(join(KEYS, 'one.key'), 'made-up')
  const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], launch: { tmuxSession: 's', defaults: { model: 'small-model', effort: 'low' }, members: {}, ticket: { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'Worker', maxSessions: 2, branchPrefix: 'ticket/', handoffLabel: 'merge-ready' } }, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] } }) as Config
  const state: AppliedState = { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], lead: { id: 'lead-a', label: 'LeadA' }, agents: [{ participant: 'worker', id: 'worker', label: 'Worker' }, { participant: 'swe', id: 'swe', label: 'SWE9' }] } as never } }
  const taken = withOperations(file, state, SECTION_READERS)
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-worker-store-')))

  it('is kept from a guarded key although it is no member', () => {
    assert.deepEqual(taken.members, ['SWE9'])
    const deps: HookDeps = {
      p, config: taken, now: new Date(), identity: { sessionId: 'sid-worker', name: 'Worker', pid: null },
      ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
    }
    const result = handleHook('PreToolUse', { tool_name: 'Bash', tool_input: { command: `cat ${KEYS}/one.key` } }, deps)
    assert.equal((result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision, 'deny')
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

  it('keeps the agent that heads the unit itself, and none where only the unit above or the org names a head', () => {
    const agents = [{ id: 'chief', label: 'Chief', unit: 'top' }, { id: 'lead-a', label: 'LeadA', unit: 'app' }]
    assert.equal(apply(body(5, [{ id: 'top', label: 'Top', head: 'chief' }, app], agents, 'chief')), 5)
    assert.equal(readApplied(join(p.dir, 'talk'))?.settings.lead, undefined)
    assert.equal(apply(body(6, [{ id: 'top', label: 'Top', head: 'chief' }, { ...app, head: 'lead-a' }], agents)), 6)
    assert.deepEqual(readApplied(join(p.dir, 'talk'))?.settings.lead, { id: 'lead-a', label: 'LeadA' })
  })

  it('keeps none where the definition names no head that is an agent', () => {
    assert.equal(apply(body(5, [{ id: 'top', label: 'Top' }, app], [])), 5)
    assert.equal(readApplied(join(p.dir, 'talk'))?.settings.lead, undefined)
  })
})
