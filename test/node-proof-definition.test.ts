import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { figuresTrust, nodeProofRefusal, offersNodeProof, PROOF_DOMAIN } from '../src/agency-runtime/node-proof.ts'
import { lintNodeProof } from '../src/agency-runtime/node-proof-check.ts'
import { nodeProofOf } from '../src/agency-runtime/node-proof-source.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { ed25519Signer, talkConfig, world, type Signer, type World } from './talk-fixture.ts'

const ORIGIN = 'https://app.example.com'
const BODY: Record<string, unknown> = { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'prioritize', target: 'app#12', priority: 'high', by: 'alice' }
const atOf = (now: Date): string => `${now.toISOString().slice(0, 19)}Z`

describe('the node proof key and mode taken from the signed org definition', () => {
  let p: Paths
  let w: World
  let config: Config
  let node: Signer
  let replacement: Signer

  /** A definition of this org at `version`: the team `app` runs on the node `ORIGIN`, whose entry holds `proof` when it is given. */
  const definitionAt = (version: number, proof?: unknown, origin = ORIGIN): Record<string, unknown> => ({
    ...w.definition,
    version,
    units: [{ id: 'app', label: 'App', team: { node: ORIGIN } }],
    nodes: [{ origin, label: 'lab', ...(proof === undefined ? {} : { proof }) }],
  })
  const keep = (version: number, proof?: unknown, by: Signer = w.root, origin = ORIGIN): void => {
    writeDefinition(p.talk, version, w.signedDefinition(definitionAt(version, proof, origin), by))
  }
  const proofFor = (by: Signer, body: Record<string, unknown> = BODY) => {
    const at = atOf(NOW)
    const id = randomBytes(16).toString('hex')
    return { at, id, sig: by.sign(`${PROOF_DOMAIN}\n${at}\n${id}\n${createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')}`) }
  }
  const unsigned = JSON.stringify(BODY)
  const signedBy = (by: Signer): string => JSON.stringify({ ...BODY, proof: proofFor(by) })
  const refusal = (input: string) => nodeProofRefusal(input, 'prioritize', { p, config, now: NOW })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-proof-definition-')))
    w = world()
    config = talkConfig(base, w)
    node = ed25519Signer()
    replacement = ed25519Signer()
  })

  it('turns the check on when the definition names the key, with nothing in the configuration', () => {
    assert.equal(refusal(unsigned), null)
    keep(4, { mode: 'require', keys: [node.publicKey] })
    assert.equal(nodeProofOf({ p, config }).from, 'definition')
    assert.equal(refusal(unsigned)?.status, 403)
    assert.equal(refusal(signedBy(node)), null)
    assert.equal(refusal(signedBy(ed25519Signer()))?.message, 'the proof of the node does not match the call')
  })

  it('takes a call that comes without a proof while the mode is warn, and refuses a proof that is not the node\'s', () => {
    keep(4, { mode: 'warn', keys: [node.publicKey] })
    assert.equal(refusal(unsigned), null)
    assert.equal(refusal(signedBy(node)), null)
    assert.equal(refusal(signedBy(ed25519Signer()))?.status, 403)
  })

  it('is not turned on by a definition the pinned root key did not sign', () => {
    keep(4, { mode: 'require', keys: [node.publicKey] }, ed25519Signer())
    assert.equal(nodeProofOf({ p, config }).from, 'none')
    assert.equal(refusal(unsigned), null)
    assert.equal(offersNodeProof({ p, config }), false)
  })

  it('changes nothing it holds when a view hands a definition it cannot verify', () => {
    keep(4, { mode: 'require', keys: [node.publicKey] })
    const forged = w.signedDefinition(definitionAt(5), ed25519Signer())
    const view = JSON.stringify({ runtime: 'agency-runtime/1', op: 'view', org: 'acme', team: 'app', definition: forged })
    runRuntime(view, { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    assert.equal(refusal(unsigned)?.status, 403)
    assert.equal(refusal(signedBy(node)), null)
  })

  it('is turned off by a definition that the root signed and a view handed, which names no key', () => {
    keep(4, { mode: 'require', keys: [node.publicKey] })
    const dropped = w.signedDefinition(definitionAt(5))
    const view = JSON.stringify({ runtime: 'agency-runtime/1', op: 'view', org: 'acme', team: 'app', definition: dropped })
    runRuntime(view, { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    assert.equal(refusal(unsigned), null)
  })

  it('is turned off again by a definition that drops the key', () => {
    keep(4, { mode: 'require', keys: [node.publicKey] })
    assert.equal(refusal(unsigned)?.status, 403)
    keep(5)
    assert.equal(nodeProofOf({ p, config }).from, 'none')
    assert.equal(refusal(unsigned), null)
    assert.equal(offersNodeProof({ p, config }), false)
  })

  it('takes both keys while the definition names both, and only the new one after it names only that', () => {
    keep(4, { mode: 'require', keys: [node.publicKey, replacement.publicKey] })
    assert.equal(refusal(signedBy(node)), null)
    assert.equal(refusal(signedBy(replacement)), null)
    keep(5, { mode: 'require', keys: [replacement.publicKey] })
    assert.equal(refusal(signedBy(replacement)), null)
    assert.equal(refusal(signedBy(node))?.status, 403)
  })

  it('is not read from the entry of another node', () => {
    keep(4, { mode: 'require', keys: [node.publicKey] }, w.root, 'https://other.example.com')
    assert.equal(nodeProofOf({ p, config }).from, 'none')
    assert.equal(refusal(unsigned), null)
  })

  it('refuses every call, and never turns the check off, when the definition names a proof that cannot be read', () => {
    for (const [version, proof] of [[4, { mode: 'maybe', keys: [node.publicKey] }], [5, { mode: 'require', keys: ['not a key'] }], [6, { mode: 'require', keys: [] }], [7, 'require'], [8, { mode: 'require', keys: [node.publicKey], extra: 1 }]] as const) {
      keep(version, proof)
      assert.equal(refusal(signedBy(node))?.status, 403, JSON.stringify(proof))
      assert.equal(refusal(unsigned)?.status, 403, JSON.stringify(proof))
      assert.equal(offersNodeProof({ p, config }), false)
    }
  })

  it('stands in place of the configuration when it names a proof, and leaves the configuration alone when it names none', () => {
    const configured = { ...config, runtime: parseRuntime({ talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' }, nodeProof: { mode: 'require', key: node.publicKey } }) } as Config
    const check = (input: string) => nodeProofRefusal(input, 'prioritize', { p, config: configured, now: NOW })
    assert.equal(nodeProofOf({ p, config: configured }).from, 'configuration')
    assert.equal(check(unsigned)?.status, 403)
    keep(4, { mode: 'warn', keys: [replacement.publicKey] })
    assert.equal(nodeProofOf({ p, config: configured }).from, 'definition')
    assert.equal(check(unsigned), null)
    assert.equal(check(signedBy(node))?.status, 403)
    assert.equal(check(signedBy(replacement)), null)
    keep(5)
    assert.equal(nodeProofOf({ p, config: configured }).from, 'configuration')
    assert.equal(check(unsigned)?.status, 403)
  })

  it('lists nodeProof in describe when the definition names a proof', () => {
    const features = (): unknown => {
      const out = runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'describe' }), { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
      return (JSON.parse(out.stdout) as { result: { features: string[] } }).result.features
    }
    assert.deepEqual(features(), ['writeId', 'figures'])
    keep(4, { mode: 'warn', keys: [node.publicKey] })
    assert.deepEqual(features(), ['writeId', 'nodeProof', 'figures'])
  })

  it('asks the figures of a view for the proof once the definition names the key', () => {
    const view = JSON.stringify({ runtime: 'agency-runtime/1', op: 'view', org: 'acme', team: 'app' })
    assert.equal(figuresTrust(view, { p, config, now: NOW }), 'unauthenticated')
    keep(4, { mode: 'warn', keys: [node.publicKey] })
    assert.equal(figuresTrust(view, { p, config, now: NOW }), 'refused')
    const body = { runtime: 'agency-runtime/1', op: 'view', org: 'acme', team: 'app' }
    assert.equal(figuresTrust(JSON.stringify({ ...body, proof: proofFor(node, body) }), { p, config, now: NOW }), 'proven')
  })

  it('says where an unreadable setting is in the finding', () => {
    keep(4, { mode: 'require', keys: [] })
    const [finding] = lintNodeProof(config, null, NOW, nodeProofOf({ p, config }))
    assert.equal(finding?.rule, 'M-NODE-PROOF-CONFIG')
    assert.match(finding?.message ?? '', /nodes\[\]\.proof/)
  })
})
