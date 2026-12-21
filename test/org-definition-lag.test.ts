import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { configPath, parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { lintOrg, readOrg } from '../src/members/org-check.ts'
import { lintRemovedAgents } from '../src/requests/removed-agents.ts'
import { parseNewRequest } from '../src/requests/model.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { paths } from '../src/store.ts'
import { readDefinitionConfirmedAt, writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'
import { talkConfig, world } from './talk-fixture.ts'

const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice', 'Bob'] }) as Config
const HANDED = new Date('2026-12-01T10:00:00.000Z')
const minutes = (from: Date, count: number): Date => new Date(from.getTime() + count * 60_000)

/** A state directory that holds the definition of the unit `app` with the given agents, handed over at `HANDED`. */
function kept(agents: readonly string[], handedAt: Date | null = HANDED) {
  const w = world()
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lag-state-')))
  const body = { ...w.definition, units: [{ id: 'app', label: 'app' }], agents: agents.map((id) => ({ id, label: id, unit: 'app' })) }
  writeDefinition(p.talk, 3, w.signedDefinition(body), handedAt ?? HANDED)
  if (handedAt === null) rmSync(join(p.talk, 'definitions', 'confirmed-at'))
  return { w, p, config: talkConfig(parsed, w) as Config }
}

const requestAt = (from: string, createdAt: Date): OwnerRequest => {
  const result = parseNewRequest({ title: 'Which way?', context: 'We need to pick.', kind: 'question' }, from, createdAt, `r-20261201-100000-abcd`)
  if (!result.ok) throw new Error(result.message)
  return result.value
}

describe('the time the node last handed the definition over', () => {
  it('is noted with every hand-over, the same version again included, and is none before any', () => {
    const state = kept(['lead', 'alice', 'bob'])
    assert.equal(readDefinitionConfirmedAt(state.p.talk)?.toISOString(), HANDED.toISOString())
    writeDefinition(state.p.talk, 3, state.w.signedDefinition({ ...state.w.definition, units: [{ id: 'app', label: 'app' }], agents: ['lead', 'alice', 'bob'].map((id) => ({ id, label: id, unit: 'app' })) }), minutes(HANDED, 45))
    assert.equal(readDefinitionConfirmedAt(state.p.talk)?.toISOString(), minutes(HANDED, 45).toISOString())
    assert.equal(readDefinitionConfirmedAt(mkdtempSync(join(tmpdir(), 'scrum-lag-none-'))), null)
  })

  it('is noted by a view call that hands a definition over, even when the version is the one kept', () => {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lag-view-')))
    const config = talkConfig(parsed, w) as Config
    const view = (now: Date) => runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', definition: w.signedDefinition() }), { p, config, now, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    view(HANDED)
    assert.equal(readDefinitionConfirmedAt(p.talk)?.toISOString(), HANDED.toISOString())
    view(minutes(HANDED, 50))
    assert.equal(readDefinitionConfirmedAt(p.talk)?.toISOString(), minutes(HANDED, 50).toISOString())
  })
})

describe('a request of an agent the definition lacks, judged by a definition that was handed over before the request', () => {
  const judged = (requests: readonly OwnerRequest[], state = kept(['lead', 'alice', 'bob'])) => lintRemovedAgents(requests, readOrg(state.p.talk, state.config))

  it('is not reported when the request was filed after the hand-over: a newer version may have added the agent', () => {
    assert.deepEqual(judged([requestAt('Carol', minutes(HANDED, 1))]), [])
  })

  it('is reported when it was filed before the hand-over, and at the moment of it', () => {
    assert.equal(judged([requestAt('Carol', minutes(HANDED, -5))]).length, 1)
    assert.equal(judged([requestAt('Carol', HANDED)]).length, 1)
  })

  it('is not reported while no hand-over is noted, since nothing says what the definition covers', () => {
    assert.deepEqual(judged([requestAt('Carol', minutes(HANDED, -5))], kept(['lead', 'alice', 'bob'], null)), [])
  })

  it('is judged request by request: an older request is reported and a newer one of the same agent is not', () => {
    const found = judged([requestAt('Carol', minutes(HANDED, -5)), { ...requestAt('Carol', minutes(HANDED, 20)), id: 'r-20261201-102000-abcd' }])
    assert.deepEqual(found.map((finding) => finding.subject), ['r-20261201-100000-abcd'])
  })
})

describe('a member the configuration gained after the definition was handed over', () => {
  const missing = (state: ReturnType<typeof kept>, configChangedAt: Date | null): readonly string[] =>
    lintOrg(readOrg(state.p.talk, state.config, configChangedAt), state.config).map((finding) => `${finding.rule} ${finding.subject}`)

  it('is not called missing while the configuration is newer than the hand-over', () => {
    assert.deepEqual(missing(kept(['lead', 'alice']), minutes(HANDED, 5)), [])
  })

  it('is called missing when the configuration was written before the hand-over, at the moment of it, or its time is not known', () => {
    assert.deepEqual(missing(kept(['lead', 'alice']), minutes(HANDED, -5)), ['M-ORG-MEMBER-MISSING Bob'])
    assert.deepEqual(missing(kept(['lead', 'alice']), HANDED), ['M-ORG-MEMBER-MISSING Bob'])
    assert.deepEqual(missing(kept(['lead', 'alice']), null), ['M-ORG-MEMBER-MISSING Bob'])
  })

  it('is not called missing while no hand-over is noted', () => {
    assert.deepEqual(missing(kept(['lead', 'alice'], null), null), [])
  })

  it('is not called missing while the noted time cannot be read', () => {
    const state = kept(['lead', 'alice'])
    writeFileSync(join(state.p.talk, 'definitions', 'confirmed-at'), 'not a time\n')
    assert.equal(readDefinitionConfirmedAt(state.p.talk), null)
    assert.deepEqual(missing(state, null), [])
  })

  it('does not hide an agent the harness does not run, which a stale definition does not cause', () => {
    assert.deepEqual(missing(kept(['lead', 'alice', 'bob', 'dave']), minutes(HANDED, 5)), ['M-ORG-AGENT-UNRUN dave'])
  })
})

describe('the lint reads the time the configuration was written from the file', () => {
  const lintOf = (state: ReturnType<typeof kept>, writtenAt: Date) => {
    writeFileSync(configPath(state.p.dir), '{}\n')
    utimesSync(configPath(state.p.dir), writtenAt, writtenAt)
    return lintAll(loadContext(state.p, state.config, minutes(HANDED, 120), fakePorts().sessions)).active.filter((finding) => finding.rule === 'M-ORG-MEMBER-MISSING').map((finding) => finding.subject)
  }

  it('says nothing about a member added to the configuration after the hand-over, and names it once the configuration is older', () => {
    assert.deepEqual(lintOf(kept(['lead', 'alice']), minutes(HANDED, 30)), [])
    assert.deepEqual(lintOf(kept(['lead', 'alice']), minutes(HANDED, -30)), ['Bob'])
  })
})
