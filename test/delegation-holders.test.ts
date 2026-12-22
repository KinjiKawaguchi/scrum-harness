import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { configPath, loadConfig, type Config } from '../src/config.ts'
import { specOf, ticketSpecOf } from '../src/members/plan.ts'
import { namesOfHolders } from '../src/settings/holders.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, talkConfig, world } from './talk-fixture.ts'

type Obj = Record<string, unknown>
type Agent = { readonly participant: string; readonly id: string; readonly label: string }

const SMALL = { model: 'small-model', effort: 'low' }
const DEARER = { model: 'other-model', effort: 'max' }
const entry = (dir: string) => ({ dir, product: 'claude-code', ...SMALL })
const FILE_LAUNCH = {
  tmuxSession: 's',
  defaults: SMALL,
  members: { Scout: entry('/tmp/x'), Bob: entry('/tmp/y') },
  ticket: { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'Worker', maxSessions: 2, branchPrefix: 'ticket/', handoffLabel: 'merge-ready' },
}
const runsOn = (spec: { model?: string; effort?: string }) => [spec.model, spec.effort]

/** A team in a state folder: the file, the settings applied for version 5, and then, when `grantedLater` holds, a version 6 that only adds the delegations, handed with the op named. */
function team(options: { readonly agents: readonly Agent[]; readonly holders: readonly string[]; readonly workingSettings: Obj; readonly grantedLater?: 'view' | 'applySettings'; readonly fileOrg?: string; readonly launchMembers?: readonly string[]; readonly thenKept?: (talkDir: string) => void }): Config {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-holders-')))
  const w = world()
  const talk = { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: options.fileOrg ?? 'acme', team: 'app' }
  writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, members: ['Scout', 'Bob'], launch: { ...FILE_LAUNCH, members: { ...FILE_LAUNCH.members, ...Object.fromEntries((options.launchMembers ?? []).map((name) => [name, entry('/tmp/z')])) } }, runtime: { talk } }))
  const participants = { alice: 'owner', ...Object.fromEntries(options.agents.map((one) => [one.participant, one.id])) }
  const body = (version: number, holders: readonly string[]): Obj => ({
    org: 'acme', label: 'Acme', version, prev: 'a'.repeat(64),
    root: { account: 'alice', publicKey: w.root.publicKey, sequencer: w.root.publicKey, agentDelegations: holders.map((agent) => ({ unit: 'app', agent, publicKey: w.root.publicKey, wholeSubtree: true, units: [], agents: [], externals: [], weeklyBudgetCeilingUsd: 0 })) },
    revoked: [], at: '2026-11-24T12:00:00Z', people: [{ id: 'owner', label: 'Alice', account: 'alice', devices: [] }],
    units: [{ id: 'app', label: 'App', team: { node: 'https://host.example', owner: 'owner', participants, workingSettings: options.workingSettings } }],
    agents: options.agents.map((one) => ({ id: one.id, label: one.label, unit: 'app' })),
  })
  const settings = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }, ...options.agents.map((one) => ({ name: one.participant, kind: 'agent', id: one.id }))], talkCustody: ['hardware'], workingSettings: options.workingSettings }
  const deps = { p, config: talkConfig(baseConfig, w), now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
  const call = (request: Obj): Obj => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps as never).stdout)
  const first = options.grantedLater === undefined ? options.holders : []
  assert.deepEqual(call({ op: 'applySettings', settings, definition: w.signedDefinition(body(5, first)) }), { result: { applied: 5 } })
  if (options.grantedLater !== undefined) {
    const request = { definition: w.signedDefinition(body(6, options.holders)) }
    call(options.grantedLater === 'view' ? { op: 'view', ...request } : { op: 'applySettings', settings, ...request })
  }
  options.thenKept?.(p.talk)
  return loadConfig(p.dir) as Config
}

const scout: Agent = { participant: 'scout', id: 'scout', label: 'Scout' }
const bob: Agent = { participant: 'bob', id: 'bob', label: 'Bob' }
const worker: Agent = { participant: 'worker', id: 'worker', label: 'Worker' }

describe('an agent that holds a delegation is known by every name it goes by', () => {
  it('a label that cannot be a member\'s name does not let its entry through', () => {
    const config = team({ agents: [{ ...scout, label: 'Scout (lead)' }], holders: ['scout'], workingSettings: { launch: { members: { Scout: DEARER } } } })
    assert.deepEqual(config.members, ['Scout', 'Bob'])
    assert.deepEqual(runsOn(specOf(config, 'Scout')), ['small-model', 'low'])
  })

  it('the names are the delegation\'s, the definition\'s id and label, and the participant\'s', () => {
    const applied = [{ participant: 'scout-name', id: 'scout', label: 'Scout (lead)' }, { participant: 'bob', id: 'bob', label: 'Bob' }]
    const held = { holders: ['scout'], agents: [{ id: 'scout', label: 'Scout (lead)' }, { id: 'bob', label: 'Bob' }] }
    assert.deepEqual([...namesOfHolders(held, applied, [])].sort(), ['Scout (lead)', 'scout', 'scout-name'])
    assert.deepEqual([...namesOfHolders(null, [{ ...applied[0] as Agent, holdsDelegation: true }, ...applied.slice(1)], [])].sort(), ['Scout (lead)', 'scout', 'scout-name'])
    assert.deepEqual(namesOfHolders(null, applied, []), [])
    assert.deepEqual([...namesOfHolders({ ...held, holders: ['Scout (lead)'] }, applied, [])].sort(), ['Scout (lead)', 'scout', 'scout-name'])
    assert.deepEqual([...namesOfHolders({ ...held, holders: ['Scout (lead)'] }, [], ['Scout'])].sort(), ['scout'])
  })

  it('only the team\'s own count: an agent of another team, or the ticket agent and the members the file names, do', () => {
    const foreign = { holders: ['zed'], agents: [{ id: 'zed', label: 'Zed' }] }
    assert.deepEqual(namesOfHolders(foreign, [{ participant: 'scout', id: 'scout', label: 'Scout' }], ['Scout', 'Worker']), [])
    assert.deepEqual(namesOfHolders({ holders: ['worker'], agents: [] }, [], ['Scout', 'Worker']), ['worker'])
    assert.deepEqual(namesOfHolders({ holders: ['bob'], agents: [] }, [], ['Bob']), ['bob'])
  })
})

describe('an agent of another team that holds a delegation does not stop this team\'s sections', () => {
  it('the defaults of a section are taken when no agent of the team holds one', () => {
    const config = team({ agents: [scout], holders: ['zed'], workingSettings: { launch: { defaults: DEARER } } })
    assert.deepEqual(config.orgOperations?.unread, [])
    assert.deepEqual(runsOn(config.launch?.defaults ?? {}), ['other-model', 'max'])
  })
})

describe('a delegation granted later is seen without the settings being handed again', () => {
  const workingSettings = { launch: { members: { Scout: DEARER } } }

  it('before the grant the entry is taken, and after a version that only grants it, handed with `view` alone, it is refused', () => {
    assert.deepEqual(runsOn(specOf(team({ agents: [scout], holders: [], workingSettings }), 'Scout')), ['other-model', 'max'])
    for (const grantedLater of ['view', 'applySettings'] as const) {
      const config = team({ agents: [scout], holders: ['scout'], workingSettings, grantedLater })
      assert.deepEqual(runsOn(specOf(config, 'Scout')), ['small-model', 'low'], grantedLater)
    }
  })
})

describe('a definition of another org is not read for who holds a delegation', () => {
  it('it is not trusted, so a section gives no product, model or effort to anyone', () => {
    const config = team({ agents: [scout], holders: ['scout'], workingSettings: { launch: { members: { Scout: DEARER } } }, grantedLater: 'view', fileOrg: 'other-org' })
    assert.deepEqual(runsOn(specOf(config, 'Scout')), ['small-model', 'low'])
  })
})

describe('the agent the ticket sessions run as holds a delegation', () => {
  it('no member\'s entry is taken from a section, since a ticket session runs on the entry of the member it works for', () => {
    const config = team({ agents: [worker, bob], holders: ['worker'], workingSettings: { launch: { members: { Bob: DEARER } } } })
    assert.deepEqual(runsOn(ticketSpecOf(config, 'app-7', 'Bob')), ['small-model', 'low'])
    assert.deepEqual(runsOn(specOf(config, 'Bob')), ['small-model', 'low'])
  })

  it('holds when the agent is none of the definition\'s participants: the ticket agent and the members the file names count', () => {
    const ticketAgentOnly = team({ agents: [bob], holders: ['worker'], workingSettings: { launch: { members: { Bob: DEARER } } } })
    assert.deepEqual(runsOn(specOf(ticketAgentOnly, 'Bob')), ['small-model', 'low'])
    const memberOnly = team({ agents: [scout], holders: ['bob'], workingSettings: { launch: { members: { Bob: DEARER } } } })
    assert.deepEqual(runsOn(specOf(memberOnly, 'Bob')), ['small-model', 'low'])
  })

  it('the lead, and a member only `launch.members` names, count too', () => {
    const lead = team({ agents: [scout], holders: [baseConfig.techlead], workingSettings: { launch: { defaults: DEARER } } })
    assert.deepEqual(lead.orgOperations?.unread, ['launch'])
    const launchOnly = team({ agents: [scout], holders: ['carol'], workingSettings: { launch: { defaults: DEARER } }, launchMembers: ['Carol'] })
    assert.deepEqual(launchOnly.orgOperations?.unread, ['launch'])
  })

  it('a section may still give the other keys, and the entries when the ticket agent holds none', () => {
    const startup = team({ agents: [worker, bob], holders: ['worker'], workingSettings: { launch: { members: { Bob: { startupSeconds: 30 } } } } })
    assert.equal(specOf(startup, 'Bob').startupSeconds, 30)
    const other = team({ agents: [scout, bob], holders: ['scout'], workingSettings: { launch: { members: { Bob: DEARER } } } })
    assert.deepEqual(runsOn(specOf(other, 'Bob')), ['other-model', 'max'])
  })
})

describe('definitions are kept and none verifies: who holds a delegation cannot be told', () => {
  /** A newer version that another root key signed is kept beside the definitions: the newest one does not follow from the pinned root. */
  const foreignNewest = (talkDir: string): void => {
    const other = world()
    writeDefinition(talkDir, 6, other.signedDefinition({ org: 'acme', label: 'Acme', version: 6, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: other.root.publicKey, sequencer: other.root.publicKey }, revoked: [], at: '2026-11-24T12:00:00Z', people: [], units: [], agents: [] }))
  }

  it('a section gives no product, model or effort to anyone, and the other keys are still taken', () => {
    for (const launch of [{ defaults: DEARER }, { members: { Bob: DEARER } }, { members: { Bob: { product: 'codex' } } }]) {
      const config = team({ agents: [scout, bob], holders: [], workingSettings: { launch }, thenKept: foreignNewest })
      assert.deepEqual(config.orgOperations?.unread, ['launch'], JSON.stringify(launch))
      assert.deepEqual(runsOn(specOf(config, 'Bob')), ['small-model', 'low'])
    }
    const startup = team({ agents: [scout, bob], holders: [], workingSettings: { launch: { members: { Bob: { startupSeconds: 30 } } } }, thenKept: foreignNewest })
    assert.equal(specOf(startup, 'Bob').startupSeconds, 30)
  })
})
