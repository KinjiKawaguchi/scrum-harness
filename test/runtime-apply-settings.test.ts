import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { Config } from '../src/config.ts'
import { readApplied } from '../src/settings/applied.ts'
import { paths, type Paths } from '../src/store.ts'
import { readHighestVersion } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { ed25519Signer, NOW, talkConfig, world, type World } from './talk-fixture.ts'

type Reply = { readonly result?: { readonly applied: number }; readonly error?: { readonly status: number; readonly message: string } }
type Obj = Record<string, unknown>

const RUNS_ON = { product: 'claude-code', model: 'claude-opus-5-5', effort: 'high' }
const LEAD = { name: 'lead', kind: 'agent', id: 'lead', job: 'Reviewer', brief: 'Review every pull request.', runsOn: RUNS_ON }
const GOOD: Obj = {
  owner: 'owner',
  participants: [
    { name: 'alice', kind: 'member', id: 'owner' },
    { name: 'bob', kind: 'member', id: 'bob' },
    LEAD,
    { name: 'worker', kind: 'agent', id: 'worker' },
  ],
  talkCustody: ['hardware'],
  practices: 'Take the top ticket.',
}

/** An org whose team `app` the definition describes: an owner, four participants (and one that is an account that only hosts teams, which is left out), practices. */
const definitionBody = (w: World, version: number, changes: Obj = {}): Obj => ({
  org: 'acme', label: 'Acme', version, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: w.root.publicKey }, revoked: [], at: '2026-11-24T12:00:00Z',
  people: [
    { id: 'owner', label: 'Alice', account: 'alice', devices: [] },
    { id: 'bob', label: 'Bob', account: 'bob', devices: [] },
    { id: 'host', label: 'Host', account: 'host', kind: 'node', devices: [] },
  ],
  units: [{ id: 'app', label: 'App', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner', bob: 'bob', lead: 'lead', worker: 'worker', ghost: 'host' }, practices: 'Take the top ticket.' } }],
  agents: [{ id: 'lead', label: 'Lead', unit: 'app', job: 'Reviewer', brief: 'Review every pull request.', runsOn: RUNS_ON }, { id: 'worker', label: 'Worker', unit: 'app' }],
  ...changes,
})

describe('the applySettings op', () => {
  let p: Paths
  let w: World
  let config: Config
  const deps = (on: Config = config): RuntimeDeps => ({ p, config: on, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const call = (request: Obj, on?: Config): Reply => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps(on)).stdout)
  const apply = (settings: Obj = GOOD, body: Obj = definitionBody(w, 5), request: Obj = {}): Reply => call({ op: 'applySettings', settings, definition: w.signedDefinition(body), ...request })
  const talkDir = (): string => join(p.dir, 'talk')
  const with_ = (changes: Obj): Obj => ({ ...GOOD, ...changes })
  const withLead = (changes: Obj): Obj => with_({ participants: (GOOD.participants as Obj[]).map((one) => (one.name === 'lead' ? { ...LEAD, ...changes } : one)) })
  const without = (name: string): Obj => with_({ participants: (GOOD.participants as Obj[]).filter((one) => one.name !== name) })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-apply-')))
    w = world()
    config = talkConfig(baseConfig, w)
  })

  it('is listed with the feature agentSettings only while messages are pinned, since the root key it checks under is the pin', () => {
    const described = call({ op: 'describe' }) as { result?: { ops: string[]; features: string[] } }
    assert.ok(described.result?.ops.includes('applySettings') && described.result.features.includes('agentSettings'))
    const off = call({ op: 'describe' }, { ...baseConfig, runtime: parseRuntime({}) } as Config) as { result?: { ops: string[]; features: string[] } }
    assert.equal(off.result?.ops.includes('applySettings'), false)
    assert.equal(off.result?.features.includes('agentSettings'), false)
  })

  it('applies settings equal to the definition, answers the version, and keeps the definition\'s own values', () => {
    assert.deepEqual(apply(), { result: { applied: 5 } })
    const kept = readApplied(talkDir())
    assert.equal(kept?.version, 5)
    assert.deepEqual(kept?.settings, { owner: 'owner', participants: GOOD.participants, talkCustody: ['hardware'], practices: 'Take the top ticket.' })
    assert.equal(readHighestVersion(talkDir()), 5)
  })

  it('refuses settings that differ from the definition in who owns the team or who takes part, and changes nothing', () => {
    const refused: readonly (readonly [string, Obj])[] = [
      ['another owner', with_({ owner: 'bob' })],
      ['an owner who is no one the org lists', with_({ owner: 'mallory' })],
      ['a participant the definition does not name', with_({ participants: [...(GOOD.participants as Obj[]), { name: 'eve', kind: 'member', id: 'owner' }] })],
      ['a participant left out', without('bob')],
      ['an agent handed as a member', with_({ participants: [...(without('worker').participants as Obj[]), { name: 'worker', kind: 'member', id: 'worker' }] })],
      ['a member handed as an agent', with_({ participants: [...(without('bob').participants as Obj[]), { name: 'bob', kind: 'agent', id: 'bob' }] })],
      ['an account that only hosts teams handed as a member', with_({ participants: [...(GOOD.participants as Obj[]), { name: 'ghost', kind: 'member', id: 'host' }] })],
      ['a participant under another id', with_({ participants: [...(without('bob').participants as Obj[]), { name: 'bob', kind: 'member', id: 'owner' }] })],
      ['a reserved name', with_({ participants: [...(GOOD.participants as Obj[]), { name: 'board', kind: 'member', id: 'bob' }] })],
      ['a name twice', with_({ participants: [...(GOOD.participants as Obj[]), { name: 'bob', kind: 'member', id: 'bob' }] })],
    ]
    for (const [label, settings] of refused) {
      assert.equal(apply(settings).error?.status, 400, label)
      assert.equal(readApplied(talkDir()), null, label)
    }
    assert.equal(readHighestVersion(talkDir()), 0)
  })

  it('refuses practices, an agent\'s job, brief or what it runs on that differ from the definition, whether changed, added or left out', () => {
    const refused: readonly (readonly [string, Obj])[] = [
      ['other practices', with_({ practices: 'Merge by hand.' })],
      ['practices left out', (({ practices: _practices, ...rest }) => rest)(GOOD)],
      ['another job', withLead({ job: 'Merger' })],
      ['another brief', withLead({ brief: 'Merge every pull request.' })],
      ['another model', withLead({ runsOn: { ...RUNS_ON, model: 'other-model' } })],
      ['another product', withLead({ runsOn: { ...RUNS_ON, product: 'codex' } })],
      ['an effort that is not in the definition', withLead({ runsOn: { ...RUNS_ON, effort: 'low' } })],
      ['a brief left out', (({ brief: _brief, ...rest }) => ({ ...GOOD, participants: (GOOD.participants as Obj[]).map((one) => (one.name === 'lead' ? rest : one)) }))(LEAD)],
      ['a job for an agent that has none', with_({ participants: (GOOD.participants as Obj[]).map((one) => (one.name === 'worker' ? { ...one, job: 'Boss' } : one)) })],
      ['settings on a member', with_({ participants: (GOOD.participants as Obj[]).map((one) => (one.name === 'bob' ? { ...one, brief: 'Do anything.' } : one)) })],
    ]
    for (const [label, settings] of refused) {
      assert.equal(apply(settings).error?.status, 400, label)
      assert.equal(readApplied(talkDir()), null, label)
    }
  })

  it('refuses a custody the definition does not give, and a field or shape it does not know', () => {
    const body = definitionBody(w, 5, { units: [{ id: 'app', label: 'App', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner', bob: 'bob', lead: 'lead', worker: 'worker' }, practices: 'Take the top ticket.', talk: { custody: ['hardware'] } } }] })
    assert.equal(apply(with_({ talkCustody: ['hardware', 'browser'] }), body).error?.status, 400)
    assert.equal(apply(with_({ talkCustody: ['browser'] }), body).error?.status, 400)
    assert.equal(apply(with_({ talkCustody: ['hardware', 'password'] })).error?.status, 400)
    assert.equal(apply(with_({ extra: 1 })).error?.status, 400)
    assert.equal(apply(with_({ owner: 5 })).error?.status, 400)
    assert.equal(apply(with_({ participants: 'all' })).error?.status, 400)
    assert.equal(readApplied(talkDir()), null)
    assert.deepEqual(apply(with_({ talkCustody: ['hardware', 'hardware'] }), body), { result: { applied: 5 } })
  })

  it('says which part differs, in one word and without the values', () => {
    const word = (settings: Obj): string => /\((\w+)\)$/.exec(apply(settings).error?.message ?? '')?.[1] ?? ''
    assert.equal(word(with_({ owner: 'bob' })), 'owner')
    assert.equal(word(with_({ participants: [...(without('bob').participants as Obj[]), { name: 'bob', kind: 'member', id: 'owner' }] })), 'participants')
    assert.equal(word(withLead({ brief: 'Merge every pull request.' })), 'agents')
    assert.equal(word(with_({ practices: 'Merge by hand.' })), 'practices')
    assert.equal(word(with_({ talkCustody: ['password'] })), 'custody')
    assert.equal(word(with_({ extra: 1 })), 'malformed')
    assert.doesNotMatch(apply(withLead({ brief: 'Merge every pull request.' })).error?.message ?? '', /Merge/)
  })

  it('takes the plan as it comes, since it decides no one\'s authority', () => {
    assert.deepEqual(apply(with_({ plan: { anything: true } })), { result: { applied: 5 } })
  })

  it('refuses a definition the pinned root key did not sign, one of another org, and one older than the highest it has verified', () => {
    const stranger = ed25519Signer()
    const forged = call({ op: 'applySettings', settings: GOOD, definition: w.signedDefinition(definitionBody(w, 5), stranger) })
    assert.equal(forged.error?.status, 400)
    assert.equal(apply(GOOD, definitionBody(w, 5, { org: 'other' })).error?.status, 400)
    assert.equal(apply(GOOD, definitionBody(w, 5), { definition: null }).error?.status, 400)
    assert.equal(readApplied(talkDir()), null)
    assert.deepEqual(apply(GOOD, definitionBody(w, 6)), { result: { applied: 6 } })
    assert.equal(apply(GOOD, definitionBody(w, 5)).error?.status, 400)
    assert.equal(readApplied(talkDir())?.version, 6)
    assert.deepEqual(apply(GOOD, definitionBody(w, 6)), { result: { applied: 6 } })
  })

  it('takes the owner and participants as handed for a team the definition does not describe, but only as what the definition says their ids are', () => {
    const undescribed = definitionBody(w, 5, { units: [{ id: 'app', label: 'App', team: { node: 'https://host.example', practices: 'Take the top ticket.' } }] })
    assert.deepEqual(apply(GOOD, undescribed), { result: { applied: 5 } })
    assert.deepEqual(apply(with_({ owner: 'bob' }), undescribed), { result: { applied: 5 } })
    assert.equal(readApplied(talkDir())?.settings.owner, 'bob')
    const refused: readonly (readonly [string, Obj])[] = [
      ['an owner that is an account that only hosts teams', with_({ owner: 'host' })],
      ['an owner the org does not list', with_({ owner: 'mallory' })],
      ['a participant that is no one the org lists', with_({ participants: [...(GOOD.participants as Obj[]), { name: 'eve', kind: 'member', id: 'mallory' }] })],
      ['an account that only hosts teams handed as a member', with_({ participants: [...(GOOD.participants as Obj[]), { name: 'ghost', kind: 'member', id: 'host' }] })],
      ['an agent handed as a member', with_({ participants: [...(without('worker').participants as Obj[]), { name: 'worker', kind: 'member', id: 'worker' }] })],
      ['an agent with another brief', withLead({ brief: 'Merge every pull request.' })],
      ['other practices', with_({ practices: 'Merge by hand.' })],
    ]
    for (const [label, settings] of refused) assert.equal(apply(settings, undescribed).error?.status, 400, label)
    assert.equal(readApplied(talkDir())?.settings.owner, 'bob')  })

  it('answers 404 for another org or team, and for a runtime with no pin; and 400 for settings that are no object', () => {
    assert.equal(call({ op: 'applySettings', org: 'other', settings: GOOD, definition: w.signedDefinition(definitionBody(w, 5)) }).error?.status, 404)
    assert.equal(call({ op: 'applySettings', team: 'other', settings: GOOD, definition: w.signedDefinition(definitionBody(w, 5)) }).error?.status, 404)
    const off = { ...baseConfig, runtime: parseRuntime({}) } as Config
    assert.equal(call({ op: 'applySettings', settings: GOOD, definition: w.signedDefinition(definitionBody(w, 5)) }, off).error?.status, 404)
    assert.equal(call({ op: 'applySettings', settings: 'all', definition: {} }).error?.status, 400)
  })
})
