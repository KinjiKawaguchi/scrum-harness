import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { loadConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { readApplied } from '../src/settings/applied.ts'
import { raiseHighestVersion, writeDefinition } from '../src/talk/store.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, world, type World } from './talk-fixture.ts'

type Obj = Record<string, unknown>

const KEYS = mkdtempSync(join(tmpdir(), 'zz-red-749-keys-'))
writeFileSync(join(KEYS, 'one.pem'), 'made up')

/** A team whose file names FileLead, with the definition's root key pinned; its folder holds a config.json that loadConfig reads. */
function team(w: World): { p: Paths; config: () => Config } {
  const p = paths(mkdtempSync(join(tmpdir(), 'zz-red-749-')))
  mkdirSync(join(p.dir, 'talk'), { recursive: true })
  const file = { ...baseConfig, techlead: 'FileLead', members: ['SWE1'], mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] }, runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' } } }
  writeFileSync(join(p.dir, 'config.json'), JSON.stringify(file))
  return { p, config: () => loadConfig(p.dir) as Config }
}

const AGENTS = [{ id: 'chief', label: 'Chief', unit: 'top' }, { id: 'lead-a', label: 'LeadA', unit: 'app' }, { id: 'lead-b', label: 'LeadB', unit: 'app' }, { id: 'swe', label: 'SWE1', unit: 'app' }]
const body = (w: World, version: number, appHead: string | null, over: Obj = {}, working: Obj = {}): Obj => ({
  org: 'acme', label: 'Acme', version, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: w.root.publicKey }, revoked: [], at: '2026-11-24T12:00:00Z',
  people: [{ id: 'owner', label: 'Alice', account: 'alice', devices: [] }],
  units: [{ id: 'top', label: 'Top', head: 'chief' }, { id: 'app', label: 'App', parent: 'top', ...(appHead === null ? {} : { head: appHead }), team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner', swe: 'swe' }, ...working } }],
  agents: AGENTS, ...over,
})
const SETTINGS: Obj = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }, { name: 'swe', kind: 'agent', id: 'swe' }], talkCustody: ['hardware'] }

function apply(p: Paths, config: Config, w: World, definition: Obj, settings: Obj = SETTINGS): unknown {
  const deps: RuntimeDeps = { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
  return JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'applySettings', settings, definition: w.signedDefinition(definition) }), deps).stdout)
}

const hook = (p: Paths, config: Config, name: string, command: string): string => {
  const deps: HookDeps = {
    p, config, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
    spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
  }
  return /"permissionDecision":"deny"/.test(JSON.stringify(handleHook('PreToolUse', { session_id: 's', cwd: p.dir, tool_name: 'Bash', tool_input: { command } }, deps).stdout ?? '')) ? 'refused' : 'let through'
}

/** An agent of the team, in the definition and as a participant, that the file does not name. */
const settingsWith = (id: string, name = id): Obj => ({ ...SETTINGS, participants: [{ name: 'alice', kind: 'member', id: 'owner' }, { name, kind: 'agent', id }] })
function guarded(agent: { id: string; label: string; participant?: string }, head: { id: string; label: string }): { said: string; members: readonly string[]; lead: string; skipped: unknown } {
  const w = world(); const { p, config } = team(w)
  const definition = body(w, 5, head.id, { agents: [{ ...head, unit: 'app' }, { id: agent.id, label: agent.label, unit: 'app' }] })
  const app = (definition.units as Obj[])[1] as Obj
  const participant = agent.participant ?? agent.id
  app.team = { ...(app.team as Obj), participants: { alice: 'owner', [participant]: agent.id } }
  assert.deepEqual(apply(p, config(), w, definition, settingsWith(agent.id, participant)), { result: { applied: 5 } })
  const now = config()
  return { said: hook(p, now, agent.label, `cat ${KEYS}/one.pem`), members: now.members, lead: now.techlead, skipped: now.orgOperations?.skippedAgents ?? [] }
}

describe('an agent that the definition lists for the team and the file does not name', () => {
  it('is kept from the key folder', () => {
    assert.equal(guarded({ id: 'dev', label: 'Dev9' }, { id: 'lead-a', label: 'LeadA' }).said, 'refused')
  })

  it('is kept from it when the head is called as this agent\'s id is spelled', () => {
    assert.equal(guarded({ id: 'dev', label: 'Dev9' }, { id: 'lead-a', label: 'Dev' }).said, 'refused')
  })

  it('is kept from it when the head is called as this agent\'s participant name is spelled', () => {
    assert.equal(guarded({ id: 'agent-9', label: 'Dev9', participant: 'dev' }, { id: 'lead-a', label: 'Dev' }).said, 'refused')
  })

  it('is kept from it when the head has its label in another case', () => {
    assert.equal(guarded({ id: 'dev', label: 'Dev9' }, { id: 'lead-a', label: 'dev9' }).said, 'refused')
  })

  it('is a member of the team, or is named as left out', () => {
    const found = guarded({ id: 'dev', label: 'Dev9' }, { id: 'lead-a', label: 'Dev' })
    assert.ok(found.members.includes('Dev9') || JSON.stringify(found.skipped).includes('"dev"'), JSON.stringify(found))
  })
})
