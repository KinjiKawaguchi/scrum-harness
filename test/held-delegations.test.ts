import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readHeldDelegations } from '../src/settings/holders.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { config as baseConfig } from './helpers.ts'
import { talkConfig, world, type World } from './talk-fixture.ts'

type Obj = Record<string, unknown>

/** Definitions are kept and none verifies: it cannot be told who holds a delegation. */
const UNVERIFIED = { holders: [], agents: [], lead: null, isUnverified: true }

const body = (w: World, version: number, holders: readonly string[], org = 'acme'): Obj => ({
  org, label: 'Acme', version, prev: 'a'.repeat(64),
  root: { account: 'alice', publicKey: w.root.publicKey, sequencer: w.root.publicKey, agentDelegations: holders.map((agent) => ({ unit: 'app', agent, publicKey: w.root.publicKey, wholeSubtree: true, units: [], agents: [], externals: [], weeklyBudgetCeilingUsd: 0 })) },
  revoked: [], at: '2026-11-24T12:00:00Z', people: [{ id: 'owner', label: 'Alice', account: 'alice', devices: [] }],
  units: [{ id: 'app', label: 'App', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner', scout: 'scout' } } }],
  agents: [{ id: 'scout', label: 'Scout', unit: 'app' }],
})
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-held-'))
  mkdirSync(dir, { recursive: true })
  return dir
}

describe('who holds a delegation is read from a definition the pinned root key signed', () => {
  it('reads the holders of a definition that key signed', () => {
    const w = world()
    const dir = folder()
    writeDefinition(dir, 5, w.signedDefinition(body(w, 5, ['scout'])))
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, w)), { holders: ['scout'], agents: [{ id: 'scout', label: 'Scout' }], lead: null })
  })

  it('reads nothing from a definition another root key signed, though its body names that key as its root', () => {
    const pinned = world()
    const other = world()
    const dir = folder()
    writeDefinition(dir, 5, other.signedDefinition(body(other, 5, ['scout'])))
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, pinned)), UNVERIFIED)
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, other))?.holders, ['scout'])
  })

  it('reads nothing from a definition of another org, or when messages are off, or when none is kept', () => {
    const w = world()
    const dir = folder()
    assert.equal(readHeldDelegations(dir, talkConfig(baseConfig, w)), null)
    writeDefinition(dir, 5, w.signedDefinition(body(w, 5, ['scout'], 'other-org')))
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, w)), UNVERIFIED)
    writeDefinition(dir, 6, w.signedDefinition(body(w, 6, ['scout'])))
    assert.equal(readHeldDelegations(dir, baseConfig), null)
  })
})

describe('what the last check found is remembered while nothing is written', () => {
  const remembered = (dir: string): Obj => JSON.parse(readFileSync(join(dir, 'held-delegations.json'), 'utf8')) as Obj

  it('is used again for the same kept definitions, and is not used once a version is written', () => {
    const w = world()
    const config = talkConfig(baseConfig, w)
    const dir = folder()
    writeDefinition(dir, 5, w.signedDefinition(body(w, 5, ['scout'])))
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scout'])
    const record = remembered(dir)
    writeFileSync(join(dir, 'held-delegations.json'), JSON.stringify({ ...record, held: { holders: ['kept-text'], agents: [] } }))
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['kept-text'])
    writeDefinition(dir, 6, w.signedDefinition(body(w, 6, ['scout', 'bob'])))
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scout', 'bob'])
  })

  it('is read again when a kept file is rewritten under the same name, whether its size or its time of change differs', () => {
    const w = world()
    const config = talkConfig(baseConfig, w)
    const dir = folder()
    const path = join(dir, 'definitions', '5.json')
    writeDefinition(dir, 5, w.signedDefinition(body(w, 5, ['scout'])))
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scout'])
    const written = statSync(path).mtime
    const rewrite = (holders: readonly string[], at: Date): void => {
      writeFileSync(path, `${JSON.stringify(w.signedDefinition(body(w, 5, holders)))}\n`)
      utimesSync(path, at, at)
    }
    rewrite(['scoup'], new Date(written.getTime() + 5000))
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scoup'])
    const same = statSync(path)
    rewrite(['scoup', 'bob'], same.mtime)
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scoup', 'bob'])
  })

  it('is not used for another pinned key or org, and a record that is not shaped as one is read again', () => {
    const w = world()
    const config = talkConfig(baseConfig, w)
    const dir = folder()
    writeDefinition(dir, 5, w.signedDefinition(body(w, 5, ['scout'])))
    readHeldDelegations(dir, config)
    const record = remembered(dir)
    writeFileSync(join(dir, 'held-delegations.json'), JSON.stringify({ ...record, held: { holders: ['kept-text'], agents: [] } }))
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, world())), UNVERIFIED)
    const sameKey = talkConfig(baseConfig, w)
    const otherOrg = { ...sameKey, runtime: { ...sameKey.runtime, talk: { ...sameKey.runtime?.talk, org: 'other-org' } } } as typeof sameKey
    writeFileSync(join(dir, 'held-delegations.json'), JSON.stringify({ ...record, held: { holders: ['kept-text'], agents: [] } }))
    assert.deepEqual(readHeldDelegations(dir, otherOrg), UNVERIFIED)
    for (const held of [{ holders: [1], agents: [] }, { holders: [], agents: [{ id: 3 }] }, 'text', 7]) {
      writeFileSync(join(dir, 'held-delegations.json'), JSON.stringify({ ...record, held }))
      assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scout'], JSON.stringify(held))
    }
    writeFileSync(join(dir, 'held-delegations.json'), '{')
    assert.deepEqual(readHeldDelegations(dir, config)?.holders, ['scout'])
  })

  it('remembers that nothing verified is kept, so that it is not checked again either', () => {
    const pinned = world()
    const other = world()
    const dir = folder()
    writeDefinition(dir, 5, other.signedDefinition(body(other, 5, ['scout'])))
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, pinned)), UNVERIFIED)
    assert.deepEqual(remembered(dir).held, UNVERIFIED)
    writeDefinition(dir, 6, pinned.signedDefinition(body(pinned, 6, ['scout'])))
    assert.deepEqual(readHeldDelegations(dir, talkConfig(baseConfig, pinned))?.holders, ['scout'])
    writeFileSync(join(dir, 'held-delegations.json'), JSON.stringify({ ...remembered(dir), held: null }))
    assert.equal(readHeldDelegations(dir, talkConfig(baseConfig, pinned)), null)
  })
})
