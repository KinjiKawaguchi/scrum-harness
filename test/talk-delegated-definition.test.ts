import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalJson } from '../src/talk/canonical.ts'
import { MAX_DEFINITION_CHARACTERS, verifiedDefinition } from '../src/talk/definition.ts'
import { MAX_KEPT_VERSIONS, readDefinitions, readLatestDefinition, writeDefinition } from '../src/talk/store.ts'

type Pair = { readonly publicKey: string; readonly privateKey: KeyObject }
const pairOf = (): Pair => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'), privateKey }
}
const signText = (key: Pair, text: string): string => sign(null, Buffer.from(text, 'utf8'), key.privateKey).toString('base64')
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

const rootKey = pairOf()
const sequencerKey = pairOf()
const agentKey = pairOf()
const personKey = pairOf()

type Doc = Record<string, any>
const baseBody = (version: number, prev?: string, root: Doc = {}): Doc => ({
  org: 'acme', version, ...(prev === undefined ? {} : { prev }),
  root: { account: 'owner', publicKey: rootKey.publicKey, sequencer: sequencerKey.publicKey, agentDelegations: [{ unit: 'app', agent: 'lead', publicKey: agentKey.publicKey }], delegations: [{ unit: 'tools', account: 'alice', publicKey: personKey.publicKey }], ...root },
  people: [{ id: 'owner', label: 'Owner', account: 'owner', devices: [{ id: 'phone', publicKey: pairOf().publicKey, custody: 'hardware' }] }], revoked: [],
  units: [{ id: 'app', team: { node: 'https://one.example' } }, { id: 'app-sub' }], agents: [{ id: 'lead', unit: 'app' }],
})
const rootSigned = (body: Doc): Doc => ({ body, signer: 'owner', signature: signText(rootKey, `agency/v1/org\n${canonicalJson(body)}`) })
const digestOf = (doc: Doc): string => sha256(canonicalJson(doc))

/** A version of the delegated unit, signed by the agent (or by a person for `tools`) and marked by the sequencer key. */
function delegated(previous: Doc, change: (body: Doc) => void = () => undefined, over: { unit?: string; signer?: string; note?: string; signer_key?: Pair; mark_key?: Pair } = {}): Doc {
  const body = structuredClone(previous.body) as Doc
  body.version += 1
  body.prev = digestOf(previous)
  body.units.push({ id: `sub-${body.version}` })
  change(body)
  const unit = over.unit ?? 'app'
  const isPerson = unit === 'tools'
  const note = over.note
  const text = isPerson ? `agency/v1/org-unit\n${unit}\n${canonicalJson(body)}` : `agency/v1/org-agent-unit\n${unit}\n${note ?? ''}\n${canonicalJson(body)}`
  const unmarked: Doc = { body, signer: over.signer ?? (isPerson ? 'alice' : 'lead'), unit, ...(note === undefined || isPerson ? {} : { note }), signature: signText(over.signer_key ?? (isPerson ? personKey : agentKey), text) }
  const mark = `agency/v1/org-sequence\n${canonicalJson({ org: body.org, version: body.version, digest: digestOf(unmarked) })}`
  return { ...unmarked, sequence: { signature: signText(over.mark_key ?? sequencerKey, mark) } }
}

const ROOT = rootKey.publicKey
const v1 = rootSigned(baseBody(1))

describe('a definition version that a delegated key signed', () => {
  it('is taken when it follows the version the root key signed, for an agent and for a person', () => {
    assert.equal(verifiedDefinition(delegated(v1), ROOT, 1, [v1])?.version, 2)
    assert.equal(verifiedDefinition(delegated(v1, undefined, { unit: 'tools' }), ROOT, 1, [v1])?.version, 2)
    assert.equal(verifiedDefinition(delegated(v1, undefined, { note: 'staffing, asked by the owner' }), ROOT, 1, [v1])?.version, 2)
  })
  it('is taken after other delegated versions that follow from the root key, and not when one is missing', () => {
    const v2 = delegated(v1)
    const v3 = delegated(v2)
    assert.equal(verifiedDefinition(delegated(v3), ROOT, 1, [v1, v2, v3])?.version, 4)
    assert.equal(verifiedDefinition(delegated(v3), ROOT, 1, [v1, v3]), null)
    assert.equal(verifiedDefinition(delegated(v3), ROOT, 1, [v1]), null)
  })
  it('starts from the newest version the root key signed', () => {
    const v2 = delegated(v1)
    const v3 = rootSigned({ ...structuredClone(v2.body), version: 3, prev: digestOf(v2) })
    assert.equal(verifiedDefinition(delegated(v3), ROOT, 1, [v1, v2, v3])?.version, 4)
  })
  it('is refused without the versions before it, or when the version before is not signed by the root key', () => {
    assert.equal(verifiedDefinition(delegated(v1), ROOT, 1, []), null)
    const forged = { ...v1, signature: signText(pairOf(), 'x') }
    assert.equal(verifiedDefinition(delegated(forged), ROOT, 1, [forged]), null)
    assert.equal(verifiedDefinition(delegated(v1), pairOf().publicKey, 1, [v1]), null)
  })
  it('is refused when the delegation did not sign it, or the sequencer did not mark it', () => {
    assert.equal(verifiedDefinition(delegated(v1, undefined, { signer_key: pairOf() }), ROOT, 1, [v1]), null)
    assert.equal(verifiedDefinition(delegated(v1, undefined, { signer: 'someone' }), ROOT, 1, [v1]), null)
    assert.equal(verifiedDefinition(delegated(v1, undefined, { unit: 'other' }), ROOT, 1, [v1]), null)
    assert.equal(verifiedDefinition(delegated(v1, undefined, { mark_key: pairOf() }), ROOT, 1, [v1]), null)
    const { sequence: _mark, ...unmarked } = delegated(v1)
    assert.equal(verifiedDefinition(unmarked, ROOT, 1, [v1]), null)
  })
  it('is refused when its text was changed after it was signed, including its note', () => {
    const good = delegated(v1, undefined, { note: 'staffing' })
    assert.equal(verifiedDefinition({ ...good, body: { ...good.body, label: 'changed' } }, ROOT, 1, [v1]), null)
    assert.equal(verifiedDefinition({ ...good, note: 'something else' }, ROOT, 1, [v1]), null)
  })
  it('is refused when it does not follow the version before it', () => {
    assert.equal(verifiedDefinition(delegated(v1, (body) => { body.prev = sha256('x') }), ROOT, 1, [v1]), null)
    assert.equal(verifiedDefinition(delegated(v1, (body) => { body.version = 5 }), ROOT, 1, [v1]), null)
    assert.equal(verifiedDefinition(delegated(v1, (body) => { body.org = 'other' }), ROOT, 1, [v1]), null)
  })
  it('is refused when it changes what a message is checked against', () => {
    for (const change of [
      (body: Doc) => { body.people[0].devices.push({ id: 'laptop', publicKey: pairOf().publicKey, custody: 'hardware' }) },
      (body: Doc) => { body.revoked.push(pairOf().publicKey) },
      (body: Doc) => { body.root.publicKey = pairOf().publicKey },
      (body: Doc) => { body.root.agentDelegations = [] },
      (body: Doc) => { body.units[0].team = { node: 'https://one.example', talk: { custody: ['hardware', 'browser'] } } },
      (body: Doc) => { body.units.push({ id: 'new-team', team: { node: 'https://one.example' } }) },
    ]) assert.equal(verifiedDefinition(delegated(v1, change), ROOT, 1, [v1]), null)
  })
  it('takes a unit it adds with a team when the unit is within the delegation\'s reach', () => {
    const below = (body: Doc) => { body.units.push({ id: 'app-team', parent: 'app', team: { node: 'https://one.example' } }) }
    assert.equal(verifiedDefinition(delegated(v1, below), ROOT, 1, [v1])?.version, 2)
    const deeper = (body: Doc) => { body.units.push({ id: 'app-mid', parent: 'app' }, { id: 'app-deep', parent: 'app-mid', team: { node: 'https://one.example' } }) }
    assert.equal(verifiedDefinition(delegated(v1, deeper), ROOT, 1, [v1])?.version, 2)
    const v2 = delegated(v1, below)
    assert.equal(verifiedDefinition(delegated(v2), ROOT, 1, [v1, v2])?.version, 3)
  })
  it('leaves where a team runs, and whether a unit that was there has one, to the node', () => {
    const withTeams = rootSigned({ ...baseBody(1), units: [...baseBody(1).units, { id: 'night', parent: 'app', team: { node: 'https://two.example' } }, { id: 'spare', parent: 'app' }] })
    for (const change of [
      (body: Doc) => { body.units.find((unit: Doc) => unit.id === 'night').team.node = 'https://one.example' },
      (body: Doc) => { body.units.find((unit: Doc) => unit.id === 'spare').team = { node: 'https://one.example' } },
      (body: Doc) => { delete body.units.find((unit: Doc) => unit.id === 'night').team },
    ]) assert.equal(verifiedDefinition(delegated(withTeams, change), ROOT, 1, [withTeams])?.version, 2)
  })
  it('refuses a version that changes who may write to a team, whether the unit was there, is new, or goes', () => {
    const guarded = rootSigned({ ...baseBody(1), units: [{ id: 'app', team: { node: 'https://one.example', talk: { custody: ['hardware'] } } }, { id: 'app-sub' }] })
    for (const change of [
      (body: Doc) => { body.units[0].team.talk.custody = ['hardware', 'browser'] },
      (body: Doc) => { delete body.units[0].team.talk },
      (body: Doc) => { delete body.units[0].team },
      (body: Doc) => { body.units = body.units.filter((unit: Doc) => unit.id !== 'app') },
      (body: Doc) => { body.units.push({ id: 'wide', parent: 'app', team: { node: 'https://one.example', talk: { custody: ['hardware', 'browser'] } } }) },
    ]) assert.equal(verifiedDefinition(delegated(guarded, change), ROOT, 1, [guarded]), null)
  })
  it('refuses a unit it adds with a team outside the delegation\'s reach', () => {
    const elsewhere = rootSigned({ ...baseBody(1), units: [...baseBody(1).units, { id: 'ops' }] })
    for (const change of [
      (body: Doc) => { body.units.push({ id: 'ops-team', parent: 'ops', team: { node: 'https://one.example' } }) },
      (body: Doc) => { body.units.push({ id: 'loop-a', parent: 'loop-b', team: {} }, { id: 'loop-b', parent: 'loop-a' }) },
      // A unit of another part of the org is placed where the version before put it, so moving it below the delegated unit brings no new unit into reach.
      (body: Doc) => { body.units.find((unit: Doc) => unit.id === 'ops').parent = 'app'; body.units.push({ id: 'ops-team', parent: 'ops', team: {} }) },
    ]) assert.equal(verifiedDefinition(delegated(elsewhere, change), ROOT, 1, [elsewhere]), null)
  })
  it('refuses a unit id named twice, before or after the one that was there', () => {
    const named = rootSigned({ ...baseBody(1), units: [...baseBody(1).units, { id: 'ops', team: { node: 'https://one.example' } }] })
    for (const change of [
      (body: Doc) => { body.units.push({ id: 'ops', team: { node: 'https://one.example' } }) },
      // A reader that takes the first entry would see this one, and a check that takes the last would see the one that was there.
      (body: Doc) => { body.units.unshift({ id: 'ops', parent: 'app', team: { node: 'https://one.example', talk: { custody: ['browser'] } } }) },
    ]) assert.equal(verifiedDefinition(delegated(named, change), ROOT, 1, [named]), null)
  })
  it('is refused while a recovery waits', () => {
    const waiting = rootSigned(baseBody(1, undefined, { pending: { recovery: true } }))
    assert.equal(verifiedDefinition(delegated(waiting), ROOT, 1, [waiting]), null)
  })
  it('is still refused when it is older than the highest version verified', () => {
    assert.equal(verifiedDefinition(delegated(v1), ROOT, 3, [v1]), null)
  })
  it('leaves a version of the root key as it was', () => {
    assert.equal(verifiedDefinition(v1, ROOT, 1)?.version, 1)
    assert.equal(verifiedDefinition({ ...v1, unit: 'app' }, ROOT, 1, [v1]), null)
  })
})

describe('a delegation that is not what a version claims', () => {
  it('is refused when the person who signed is not the one the delegation names', () => {
    assert.equal(verifiedDefinition(delegated(v1, undefined, { unit: 'tools', signer: 'someone' }), ROOT, 1, [v1]), null)
  })
  it('is refused when a version a person signed carries a note, which only an agent signs', () => {
    const { sequence: _mark, ...unmarked } = delegated(v1, undefined, { unit: 'tools' })
    const noted = { ...unmarked, note: 'staffing' }
    const mark = `agency/v1/org-sequence\n${canonicalJson({ org: 'acme', version: 2, digest: digestOf(noted) })}`
    assert.equal(verifiedDefinition({ ...noted, sequence: { signature: signText(sequencerKey, mark) } }, ROOT, 1, [v1]), null)
  })
  it('is refused when the delegation key is not an Ed25519 key, though it signed the text', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const point = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64')
    const body = baseBody(1)
    body.root.agentDelegations = [{ unit: 'app', agent: 'lead', publicKey: `p256:${point}` }]
    const first = rootSigned(body)
    const next = structuredClone(first.body) as Doc
    next.version = 2
    next.prev = digestOf(first)
    next.units.push({ id: 'sub-2' })
    const text = `agency/v1/org-agent-unit\napp\n\n${canonicalJson(next)}`
    const unmarked = { body: next, signer: 'lead', unit: 'app', signature: sign('sha256', Buffer.from(text, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64') }
    const mark = `agency/v1/org-sequence\n${canonicalJson({ org: 'acme', version: 2, digest: digestOf(unmarked) })}`
    assert.equal(verifiedDefinition({ ...unmarked, sequence: { signature: signText(sequencerKey, mark) } }, ROOT, 1, [first]), null)
  })
  it('is refused, and does not fail, when the root names no sequencer', () => {
    const body = baseBody(1)
    delete body.root.sequencer
    const first = rootSigned(body)
    assert.equal(verifiedDefinition(delegated(first), ROOT, 1, [first]), null)
  })
})

describe('what bounds a delegated version', () => {
  it('is refused when it is larger than a definition may be', () => {
    const large = delegated(v1, (body) => { body.padding = 'x'.repeat(MAX_DEFINITION_CHARACTERS) })
    assert.equal(verifiedDefinition(large, ROOT, 1, [v1]), null)
  })
  it('is refused when the sequencer key is not an Ed25519 key, though it marked the version', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const point = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64')
    const body = baseBody(1)
    body.root.sequencer = `p256:${point}`
    const first = rootSigned(body)
    const { sequence: _mark, ...unmarked } = delegated(first)
    const mark = `agency/v1/org-sequence\n${canonicalJson({ org: 'acme', version: 2, digest: digestOf(unmarked) })}`
    const signature = sign('sha256', Buffer.from(mark, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
    assert.equal(verifiedDefinition({ ...unmarked, sequence: { signature } }, ROOT, 1, [first]), null)
  })
  it('does not start from a version that carries the marks of a delegated one, though the root key signed its body', () => {
    const marked = { ...v1, unit: 'app' }
    assert.equal(verifiedDefinition(delegated(marked), ROOT, 1, [marked]), null)
  })
  it('keeps the version the root key signed and no more than the bound after it, so that a chain of the bound\'s length reaches the root and a longer one stops reaching it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-definitions-'))
    writeDefinition(dir, 1, v1)
    let last = v1
    for (let step = 0; step < MAX_KEPT_VERSIONS; step += 1) {
      last = delegated(last)
      writeDefinition(dir, last.body.version, last)
    }
    assert.equal(readDefinitions(dir).length, MAX_KEPT_VERSIONS + 1)
    assert.equal(verifiedDefinition(last, ROOT, 0, readDefinitions(dir))?.version, MAX_KEPT_VERSIONS + 1)
    last = delegated(last)
    writeDefinition(dir, last.body.version, last)
    assert.equal(readDefinitions(dir).length, MAX_KEPT_VERSIONS + 1)
    assert.deepEqual(readDefinitions(dir).slice(0, 2).map((one) => (one as Doc).body.version), [1, 3], 'the root-signed one stays, and the oldest after it goes first')
    assert.equal(verifiedDefinition(last, ROOT, 0, readDefinitions(dir)), null)
    assert.equal(verifiedDefinition(delegated(v1), ROOT, 0, [v1])?.version, 2)
  })
})

describe('the kept definitions', () => {
  const dirOf = (): string => mkdtempSync(join(tmpdir(), 'scrum-definitions-'))
  it('keep the version the root key signed, and everything after it, and drop what is before that one', () => {
    const dir = dirOf()
    const v2 = delegated(v1)
    const v3 = delegated(v2)
    const v4 = rootSigned({ ...structuredClone(v3.body), version: 4, prev: digestOf(v3) })
    writeDefinition(dir, 1, v1)
    writeDefinition(dir, 2, v2)
    writeDefinition(dir, 3, v3)
    assert.deepEqual(readDefinitions(dir).map((one) => (one as Doc).body.version), [1, 2, 3])
    writeDefinition(dir, 4, v4)
    assert.deepEqual(readDefinitions(dir).map((one) => (one as Doc).body.version), [4])
    assert.equal((readLatestDefinition(dir) as Doc).body.version, 4)
  })
  it('let the newest delegated version be checked again from what is kept', () => {
    const dir = dirOf()
    const v2 = delegated(v1)
    writeDefinition(dir, 1, v1)
    writeDefinition(dir, 2, v2)
    assert.equal(verifiedDefinition(readLatestDefinition(dir), ROOT, 0, readDefinitions(dir))?.version, 2)
  })
})
