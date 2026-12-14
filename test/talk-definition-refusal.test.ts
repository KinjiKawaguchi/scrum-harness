import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { lintTalkDefinition, readDefinitionRefusal } from '../src/talk/definition-refusal.ts'
import { readFeed } from '../src/talk/store.ts'
import { config as baseConfig } from './helpers.ts'
import { fakePorts } from './fake-ports.ts'
import { ed25519Signer, NOW, talkConfig, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const OTHER_ID = 'ffeeddccbbaa99887766554433221100'

describe('a definition the harness cannot verify', () => {
  let p: Paths
  let w: World
  let config: Config
  const call = (request: Record<string, unknown>, now: Date = NOW): { readonly result?: unknown; readonly error?: { status: number; message: string } } => {
    const deps: RuntimeDeps = { p, config, now, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    return JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps).stdout)
  }
  const forged = (): Record<string, unknown> => w.signedDefinition(w.definition, ed25519Signer())
  const talkDir = (): string => join(p.dir, 'talk')

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-refusal-')))
    w = world()
    config = talkConfig(baseConfig, w)
  })

  it('refuses the message, keeps what the lead is told, and leaves a refused entry the sender\'s app reads', () => {
    assert.deepEqual(call({ op: 'message', signed: w.message({ to: 'SWE1' }), definition: forged() }), { error: { status: 400, message: 'definition' } })
    assert.deepEqual(readDefinitionRefusal(talkDir()), { since: NOW.toISOString(), version: 3, unit: null, signer: null, refusedMessages: 1 })
    const entries = readFeed(talkDir())
    assert.deepEqual(entries.map(({ id, kind, member, participant, message, refusedBecause }) => ({ id, kind, member, participant, message, refusedBecause })), [
      { id: `f-${ID}`, kind: 'refused', member: 'owner', participant: 'SWE1', message: ID, refusedBecause: 'definition' },
    ])
    assert.equal(JSON.stringify(entries).includes('sign-in page'), false)
  })

  it('writes one entry for a message the node sends again, and counts each refusal', () => {
    call({ op: 'message', signed: w.message({ to: 'SWE1' }), definition: forged() })
    call({ op: 'message', signed: w.message({ to: 'SWE1' }), definition: forged() })
    call({ op: 'message', signed: w.message({ to: 'SWE1', id: OTHER_ID }), definition: forged() })
    assert.deepEqual(readFeed(talkDir()).map((entry) => entry.id), [`f-${ID}`, `f-${OTHER_ID}`])
    assert.equal(readDefinitionRefusal(talkDir())?.refusedMessages, 3)
  })

  it('writes no entry for a target that is no agent of the team', () => {
    call({ op: 'message', signed: w.message({ to: 'nobody' }), definition: forged() })
    assert.deepEqual(readFeed(talkDir()), [])
    assert.equal(readDefinitionRefusal(talkDir())?.refusedMessages, 1)
  })

  it('is noted from a view call before any message is sent, and goes when a version verifies again', () => {
    call({ op: 'view', definition: forged() })
    assert.deepEqual(readDefinitionRefusal(talkDir()), { since: NOW.toISOString(), version: 3, unit: null, signer: null, refusedMessages: 0 })
    call({ op: 'view', definition: forged() }, new Date(NOW.getTime() + 60_000))
    assert.equal(readDefinitionRefusal(talkDir())?.since, NOW.toISOString())
    call({ op: 'view', definition: w.signedDefinition() })
    assert.equal(existsSync(join(talkDir(), 'definition-refused.json')), false)
  })

  it('goes when a message verifies', () => {
    call({ op: 'message', signed: w.message({ to: 'SWE1' }), definition: forged() })
    assert.deepEqual(call({ op: 'message', signed: w.message({ to: 'SWE1', id: OTHER_ID }), definition: w.signedDefinition() }), { result: {} })
    assert.equal(readDefinitionRefusal(talkDir()), null)
  })

  it('is not noted for a version older than one verified, which is refused on purpose', () => {
    call({ op: 'message', signed: w.message({ to: 'SWE1' }), definition: w.signedDefinition() })
    const older = w.signedDefinition({ ...w.definition, version: 2 })
    assert.equal(call({ op: 'message', signed: w.message({ to: 'SWE1', id: OTHER_ID }), definition: older }).error?.message, 'definition')
    assert.equal(readDefinitionRefusal(talkDir()), null)
  })

  it('names the unit and the signer of a version a delegated key signed, and only when they are ids', () => {
    call({ op: 'view', definition: { ...w.signedDefinition({ ...w.definition, version: 4 }), unit: 'app', signer: 'lead', sequence: { signature: 'x' } } })
    assert.deepEqual(readDefinitionRefusal(talkDir()), { since: NOW.toISOString(), version: 4, unit: 'app', signer: 'lead', refusedMessages: 0 })
    call({ op: 'view', definition: { ...w.signedDefinition({ ...w.definition, version: 5 }), unit: 'App Team <b>', signer: 'lead' } })
    assert.deepEqual(readDefinitionRefusal(talkDir())?.unit, null)
  })
})

describe('M-TALK-DEFINITION', () => {
  it('says nothing while every definition verifies', () => {
    assert.deepEqual(lintTalkDefinition(null, NOW), [])
  })
  it('tells the lead, at high, which version is refused and who signed it', () => {
    const since = new Date(NOW.getTime() - 90 * 60_000).toISOString()
    const [finding, ...rest] = lintTalkDefinition({ since, version: 7, unit: 'dev', signer: 'lead', refusedMessages: 4 }, NOW)
    assert.equal(rest.length, 0)
    assert.equal(finding?.rule, 'M-TALK-DEFINITION')
    assert.equal(finding?.severity, 'high')
    assert.equal(finding?.key, 'M-TALK-DEFINITION:talk:7')
    assert.match(finding?.message ?? '', /version 7 .*signed by lead for the unit dev.*90 min.*4 refused so far/)
  })
})
