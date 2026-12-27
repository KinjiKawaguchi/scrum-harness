import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { MAX_KEPT_PROOFS, nodeProofRefusal, PROOF_DOMAIN, PROOF_WINDOW_MS, WORK_OPS } from '../src/agency-runtime/node-proof.ts'
import { lintNodeProof } from '../src/agency-runtime/node-proof-check.ts'
import type { Config } from '../src/config.ts'
import { paths, readJson, type Paths } from '../src/store.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { isSignedBy, parsePublicKey, type PublicKey } from '../src/talk/keys.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { ed25519Signer, p256Signer, world, type Signer } from './talk-fixture.ts'

const BODIES: Record<string, Record<string, unknown>> = {
  prioritize: { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'prioritize', target: 'app#12', priority: 'high', by: 'alice' },
  moveTicket: { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'moveTicket', target: 'app#12', status: 'next', from: 'backlog' },
  createTicket: { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'createTicket', title: 'A ticket', body: 'Why' },
  setStatus: { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'setStatus', target: 'app#12', status: 'next', seen: { status: 'backlog' }, by: 'owner' },
  assign: { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'assign', target: 'app#12', assignee: 'SWE1', seen: { status: 'backlog' }, by: 'owner' },
}
const idOf = (): string => randomBytes(16).toString('hex')
const atOf = (now: Date): string => `${now.toISOString().slice(0, 19)}Z`

describe('the proof of the node on a call that changes work', () => {
  let p: Paths
  let node: Signer
  const configOf = (mode: unknown, key: unknown = node.publicKey, extra: Record<string, unknown> = {}): Config => ({ ...base, runtime: parseRuntime({ nodeProof: { mode, key, ...extra } }) } as Config)
  const proofFor = (body: Record<string, unknown>, by: Signer = node, at = atOf(NOW), id = idOf(), domain = PROOF_DOMAIN) => ({
    at,
    id,
    sig: by.sign(`${domain}\n${at}\n${id}\n${createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')}`),
  })
  const signed = (op: string, by: Signer = node, changes: Record<string, unknown> = {}): string => {
    const body = BODIES[op] ?? {}
    return JSON.stringify({ ...body, ...changes, proof: proofFor(body, by) })
  }
  const check = (input: string, op: string, config: Config, now: Date = NOW) => nodeProofRefusal(input, op, { p, config, now })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-proof-')))
    node = ed25519Signer()
  })

  it('is not asked for while the setting is off or absent, and not for any op that does not change work', () => {
    for (const op of WORK_OPS) assert.equal(check(JSON.stringify(BODIES[op]), op, configOf('off')), null)
    assert.equal(check(JSON.stringify(BODIES.prioritize), 'prioritize', base), null)
    for (const op of ['view', 'describe', 'tickets', 'decide', 'ask', 'applySettings', 'message']) assert.equal(check('{}', op, configOf('require')), null)
  })

  it('is required for each op that changes work: without it the call is refused, with it the call goes on', () => {
    for (const op of WORK_OPS) {
      assert.equal(check(JSON.stringify(BODIES[op]), op, configOf('require'))?.status, 403, op)
      assert.equal(check(signed(op), op, configOf('require')), null, op)
    }
  })

  it('names the whole body: a change to any member of it, one the harness does not know included, fails', () => {
    const body = BODIES.prioritize ?? {}
    const proof = proofFor(body)
    for (const changes of [{ target: 'app#13' }, { priority: 'low' }, { by: 'bob' }, { org: 'other' }, { team: 'other' }, { extra: 1 }, { op: 'moveTicket' }]) {
      assert.equal(check(JSON.stringify({ ...body, ...changes, proof }), 'prioritize', configOf('require'))?.message, 'the proof of the node does not match the call', JSON.stringify(changes))
    }
    assert.equal(check(JSON.stringify({ ...body, proof }), 'prioritize', configOf('require')), null)
  })

  it('names the time and the id too: a change to either fails', () => {
    const body = BODIES.prioritize ?? {}
    const proof = proofFor(body)
    assert.equal(check(JSON.stringify({ ...body, proof: { ...proof, at: atOf(new Date(NOW.getTime() + 1000)) } }), 'prioritize', configOf('require'))?.status, 403)
    assert.equal(check(JSON.stringify({ ...body, proof: { ...proof, id: idOf() } }), 'prioritize', configOf('require'))?.status, 403)
  })

  it('is the signature of a text that starts with the mark of this use, and no other signature of the same key stands for it', () => {
    const body = BODIES.prioritize ?? {}
    for (const domain of ['agency-runtime-op/v2', 'agency-definition/v1', '']) {
      const input = JSON.stringify({ ...body, proof: proofFor(body, node, atOf(NOW), idOf(), domain) })
      assert.equal(check(input, 'prioritize', configOf('require'))?.message, 'the proof of the node does not match the call', domain)
    }
  })

  it('is the node\'s key and no other: a call signed by another key fails, and a key of the P-256 kind is read as well', () => {
    assert.equal(check(signed('prioritize', ed25519Signer()), 'prioritize', configOf('require'))?.status, 403)
    const device = p256Signer()
    assert.equal(check(signed('moveTicket', device), 'moveTicket', configOf('require', device.publicKey)), null)
  })

  it('is read from either of two keys while the node\'s key is replaced, and from no other', () => {
    const next = ed25519Signer()
    const config = configOf('require', [node.publicKey, next.publicKey])
    assert.equal(check(signed('prioritize', node), 'prioritize', config), null)
    assert.equal(check(signed('prioritize', next), 'prioritize', config), null)
    assert.equal(check(signed('prioritize', ed25519Signer()), 'prioritize', config)?.status, 403)
    assert.equal(check(signed('prioritize', node), 'prioritize', configOf('require', [next.publicKey]))?.status, 403)
  })

  it('is kept when another field of runtime is wrong and the section is dropped, as require with its key', () => {
    for (const sibling of [{ label: '' }, { utcOffset: '+9:00' }, { blockedReasons: 'x' }, { activity: 'yes' }, { finishedEpicDays: -1 }]) {
      const config = { ...base, runtime: parseRuntime({ ...sibling, nodeProof: { mode: 'require', key: node.publicKey } }) } as Config
      assert.deepEqual(config.runtime, { nodeProof: { mode: 'require', keys: [node.publicKey] } }, JSON.stringify(sibling))
      assert.equal(check(JSON.stringify(BODIES.prioritize), 'prioritize', config)?.status, 403, JSON.stringify(sibling))
      assert.equal(check(signed('prioritize'), 'prioritize', config), null, JSON.stringify(sibling))
    }
    const unreadable = parseRuntime({ label: '', nodeProof: { mode: 'require' } })
    assert.deepEqual(unreadable, { nodeProof: { mode: 'require', keys: [] } })
    assert.equal(parseRuntime({ label: '' }), undefined)
  })

  it('is refused when the time has the shape of one and is not a date, whatever the window says', () => {
    const body = BODIES.prioritize ?? {}
    for (const at of ['2026-13-01T00:00:00Z', '2026-02-30T00:00:00Z', '9999-99-99T99:99:99Z', '2026-10-08T25:00:00Z', '2026-10-08T06:60:00Z']) {
      const input = JSON.stringify({ ...body, proof: proofFor(body, node, at) })
      assert.equal(check(input, 'prioritize', configOf('require'))?.message, 'the proof of the node is malformed', at)
    }
    assert.equal(check(JSON.stringify({ ...body, proof: proofFor(body, node, '2026-10-08T06:00:00Z') }), 'prioritize', configOf('require')), null)
  })

  it('is for the team the harness serves: a call that names another org or team is refused, though the same key signed it', () => {
    const w = world()
    const team = (changes: Record<string, unknown>): Config => ({ ...base, runtime: parseRuntime({ talk: { enabled: false, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app', ...changes }, nodeProof: { mode: 'require', key: node.publicKey } }) }) as Config
    assert.equal(check(signed('prioritize'), 'prioritize', team({})), null)
    assert.equal(check(signed('prioritize'), 'prioritize', team({ team: 'other' }))?.message, 'the proof of the node is for another team')
    assert.equal(check(signed('prioritize'), 'prioritize', team({ org: 'other' }))?.message, 'the proof of the node is for another team')
  })

  it('is the same for the node and the harness: the shared example (a body, its canonical text, its hash, the text signed and the signature) checks here', () => {
    const body = { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'prioritize', target: 'app#12', priority: 'high', by: 'alice', byParticipant: null, note: 'caf\u00e9 \u65e5\u672c', extra: { b: 1, a: [1, 2] } }
    const canonical = `{"by":"alice","extra":{"a":[1,2],"b":1},"note":"caf\u00e9 \u65e5\u672c","op":"prioritize","org":"acme","priority":"high","runtime":"agency-runtime/1","target":"app#12","team":"app"}`
    const hash = '46932fb845c6fe071591c57b023d89a8d113b5eec5fa375b0f03d9649dd64f6c'
    const text = `agency-runtime-op/v1\n2026-12-19T18:00:00Z\n00112233445566778899aabbccddeeff\n${hash}`
    const key = 'ZFj/TDvJm2JGH0aF8snybAUhRzXWFmLxBe1gsnG76nM='
    const sig = 'qPo7nQJhYRbK6tlWPfpSbw0trV8zTGo0Okm9vARajTfS7XaMLiq64wzQsWuW3jUQew0/BbbtafMMKB9alCJECA=='
    assert.equal(canonicalJson(body), canonical)
    assert.equal(createHash('sha256').update(canonical, 'utf8').digest('hex'), hash)
    assert.equal(isSignedBy(parsePublicKey(key) as PublicKey, text, sig), true)
    const call = JSON.stringify({ ...body, proof: { at: '2026-12-19T18:00:00Z', id: '00112233445566778899aabbccddeeff', sig } })
    assert.equal(check(call, 'prioritize', configOf('require', key), new Date('2026-12-19T18:00:30Z')), null)
    const docs = readFileSync(new URL('../docs/agency-runtime.md', import.meta.url), 'utf8')
    for (const literal of [hash, key, sig, '00112233445566778899aabbccddeeff', '2026-12-19T18:00:00Z']) assert.ok(docs.includes(literal), literal)
  })

  it('is taken once: the same proof again is refused, and a call with another id goes on', () => {
    const input = signed('createTicket')
    assert.equal(check(input, 'createTicket', configOf('require')), null)
    assert.equal(check(input, 'createTicket', configOf('require'))?.message, 'the proof of the node was used before')
    assert.equal(check(signed('createTicket'), 'createTicket', configOf('require')), null)
  })

  it('is refused when the signature is wrong before it is kept, so that a wrong proof does not use up its id', () => {
    const body = BODIES.prioritize ?? {}
    const proof = proofFor(body)
    assert.equal(check(JSON.stringify({ ...body, target: 'app#99', proof }), 'prioritize', configOf('require'))?.status, 403)
    assert.equal(check(JSON.stringify({ ...body, proof }), 'prioritize', configOf('require')), null)
  })

  it('passes only within two minutes of the harness\'s clock, either way, and in the form the protocol writes', () => {
    const body = BODIES.prioritize ?? {}
    const at = (ms: number) => atOf(new Date(NOW.getTime() + ms))
    assert.equal(check(JSON.stringify({ ...body, proof: proofFor(body, node, at(PROOF_WINDOW_MS)) }), 'prioritize', configOf('require')), null)
    assert.equal(check(JSON.stringify({ ...body, proof: proofFor(body, node, at(-PROOF_WINDOW_MS)) }), 'prioritize', configOf('require')), null)
    assert.match(check(JSON.stringify({ ...body, proof: proofFor(body, node, at(PROOF_WINDOW_MS + 1000)) }), 'prioritize', configOf('require'))?.message ?? '', /outside the time/)
    assert.match(check(JSON.stringify({ ...body, proof: proofFor(body, node, at(-PROOF_WINDOW_MS - 1000)) }), 'prioritize', configOf('require'))?.message ?? '', /outside the time/)
    for (const bad of [{ at: '2026-10-08T06:00:00.000Z' }, { id: 'ABCDEF0123456789ABCDEF0123456789' }, { id: 'short' }, { sig: 5 }, { extra: 'x' }]) {
      assert.equal(check(JSON.stringify({ ...body, proof: { ...proofFor(body), ...bad } }), 'prioritize', configOf('require'))?.message, 'the proof of the node is malformed', JSON.stringify(bad))
    }
  })

  it('is refused when the body has no canonical form to name', () => {
    const input = JSON.stringify({ ...BODIES.prioritize, fraction: 1.5, proof: { at: atOf(NOW), id: idOf(), sig: 'A'.repeat(88) } })
    assert.match(check(input, 'prioritize', configOf('require'))?.message ?? '', /no canonical form/)
  })

  it('keeps no more ids than the limit, and lets go of those that can no longer pass', () => {
    const folder = p.nodeProofIds
    mkdirSync(folder, { recursive: true })
    for (let index = 0; index < MAX_KEPT_PROOFS; index += 1) writeFileSync(join(folder, index.toString(16).padStart(32, '0')), '')
    assert.deepEqual(check(signed('createTicket'), 'createTicket', configOf('require')), { status: 503, message: 'too many calls with a proof in the time it is taken in; ask again' })
    const old = new Date(NOW.getTime() - 3 * PROOF_WINDOW_MS)
    for (let index = 0; index < MAX_KEPT_PROOFS; index += 1) utimesSync(join(folder, index.toString(16).padStart(32, '0')), old, old)
    const input = signed('createTicket')
    assert.equal(check(input, 'createTicket', configOf('require')), null)
    assert.equal(existsSync(join(folder, '0'.repeat(32))), false)
    assert.equal(check(input, 'createTicket', configOf('require'))?.message, 'the proof of the node was used before')
  })

  it('is let through without it while the setting is warn, and counted, and a proof that is wrong is refused all the same', () => {
    const config = configOf('warn')
    assert.equal(check(JSON.stringify(BODIES.prioritize), 'prioritize', config), null)
    assert.equal(check(JSON.stringify(BODIES.createTicket), 'createTicket', config), null)
    assert.deepEqual(readJson(p.nodeProofUnsigned, null), { lastAt: NOW.toISOString(), count: 2 })
    assert.equal(check(signed('prioritize', ed25519Signer()), 'prioritize', config)?.status, 403)
    assert.equal(check(signed('prioritize'), 'prioritize', config), null)
    assert.equal(readJson<{ count: number } | null>(p.nodeProofUnsigned, null)?.count, 2)
  })

  it('is not counted in the mode require, and not for an op that does not change work', () => {
    check(JSON.stringify(BODIES.prioritize), 'prioritize', configOf('require'))
    check('{}', 'view', configOf('warn'))
    assert.equal(existsSync(p.nodeProofUnsigned), false)
  })

  it('refuses every call when the setting cannot be read, instead of taking them', () => {
    for (const raw of [{ mode: 'sometimes', key: node.publicKey }, { mode: 'require', key: 'not a key' }, { mode: 'warn' }, { mode: 'require', key: node.publicKey, other: 1 }, { mode: 'require', key: [] }, { mode: 'require', key: [node.publicKey, node.publicKey, node.publicKey] }, { mode: 'require', key: [node.publicKey, 'not a key'] }, 'require', []]) {
      const config = { ...base, runtime: parseRuntime({ nodeProof: raw }) } as Config
      assert.deepEqual(config.runtime?.nodeProof, { mode: 'require', keys: [] }, JSON.stringify(raw))
      assert.equal(check(JSON.stringify(BODIES.prioritize), 'prioritize', config)?.status, 403)
      assert.match(check(signed('prioritize'), 'prioritize', config)?.message ?? '', /usable key/)
    }
    assert.deepEqual(parseRuntime({ nodeProof: { mode: 'off' } })?.nodeProof, { mode: 'off', keys: [] })
    assert.equal(parseRuntime({})?.nodeProof, undefined)
  })

  it('reaches the op through runRuntime: refused without a proof, taken with one, and a read op is left alone', () => {
    const deps = (config: Config) => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    const config = configOf('require')
    const refused = JSON.parse(runRuntime(JSON.stringify(BODIES.prioritize), deps(config)).stdout) as { error?: { status: number } }
    assert.equal(refused.error?.status, 403)
    const proven = JSON.parse(runRuntime(signed('prioritize'), deps(config)).stdout) as { error?: { status: number } }
    assert.notEqual(proven.error?.status, 403)
    const described = JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'describe' }), deps(config)).stdout) as { result: { features: string[] } }
    assert.deepEqual(described.result.features, ['writeId', 'nodeProof', 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'])
  })

  it('is listed in describe only while it is taken and can be checked', () => {
    const features = (config: Config): readonly string[] => {
      const out = runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'describe' }), { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
      return (JSON.parse(out.stdout) as { result: { features: string[] } }).result.features
    }
    assert.deepEqual(features(configOf('warn')), ['writeId', 'nodeProof', 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'])
    assert.deepEqual(features(configOf('off')), ['writeId', 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'])
    assert.deepEqual(features(base), ['writeId', 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'])
    assert.deepEqual(features(configOf('require', 'not a key')), ['writeId', 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'])
  })

  it('is reported when the setting cannot be read, high, and when calls came without it in warn, low and only for a day', () => {
    const unreadable = lintNodeProof(configOf('require', 'not a key'), null, NOW)
    assert.deepEqual(unreadable.map((finding) => [finding.rule, finding.severity]), [['M-NODE-PROOF-CONFIG', 'high']])
    const record = { lastAt: NOW.toISOString(), count: 3 }
    const warned = lintNodeProof(configOf('warn'), record, NOW)
    assert.deepEqual(warned.map((finding) => [finding.rule, finding.severity]), [['M-NODE-PROOF-UNSIGNED', 'low']])
    assert.match(warned[0]?.message ?? '', /^3 call\(s\) that change work came without a proof of the node, the last at /)
    assert.deepEqual(lintNodeProof(configOf('warn'), record, new Date(NOW.getTime() + 25 * 3600_000)), [])
    assert.deepEqual(lintNodeProof(configOf('warn'), null, NOW), [])
    assert.deepEqual(lintNodeProof(configOf('require'), record, NOW), [])
    assert.deepEqual(lintNodeProof(configOf('off'), record, NOW), [])
    assert.deepEqual(lintNodeProof(base, record, NOW), [])
  })
})
