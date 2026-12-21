import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { readFigures } from '../src/agency-runtime/figures.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { figuresTrust, PROOF_DOMAIN } from '../src/agency-runtime/node-proof.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { aimsCommand } from '../src/team/aims.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW } from './helpers.ts'
import { ed25519Signer, talkConfig, world, type Signer } from './talk-fixture.ts'

const FIGURE = { kpi: 'activation', value: '41.5', at: '2026-12-18T00:00:00Z', source: 'manual' }
const BODY = { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', asOf: '2026-12-19T12:00:00Z', figures: [FIGURE] }
const atOf = (now: Date): string => `${now.toISOString().slice(0, 19)}Z`

describe('the figures of a view call, and the proof of the node', () => {
  let p: Paths
  let node: Signer
  const configOf = (mode: unknown): Config => ({ ...base, runtime: parseRuntime({ nodeProof: { mode, key: node.publicKey } }) } as Config)
  const proofFor = (body: Record<string, unknown>, by: Signer = node) => {
    const at = atOf(NOW)
    const id = randomBytes(16).toString('hex')
    return { at, id, sig: by.sign(`${PROOF_DOMAIN}\n${at}\n${id}\n${createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')}`) }
  }
  const signed = (changes: Record<string, unknown> = {}, by: Signer = node): string => JSON.stringify({ ...BODY, ...changes, proof: proofFor(BODY, by) })
  const run = (input: string, config: Config) => runRuntime(input, { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const trust = (input: string, config: Config) => figuresTrust(input, { p, config, now: NOW })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-figures-proof-')))
    node = ed25519Signer()
  })

  it('keeps figures the node proved, and says nothing of the proof', () => {
    run(signed(), configOf('require'))
    const kept = readFigures(p)
    assert.equal(kept?.entries.length, 1)
    assert.equal(kept?.isAuthenticated, true)
  })

  it('leaves out figures with no proof, or a proof that does not stand, when the setting is warn or require, and still serves the view', () => {
    for (const mode of ['warn', 'require']) {
      const config = configOf(mode)
      const stranger = ed25519Signer()
      const unsigned = JSON.stringify(BODY)
      for (const input of [unsigned, signed({}, stranger), signed({ figures: [{ ...FIGURE, value: '99' }] }), signed({ team: 'other' }), JSON.stringify({ ...BODY, proof: 'x' })]) {
        assert.equal(trust(input, config), 'refused', `${mode} ${input}`)
        const answer = JSON.parse(run(input, config).stdout) as { error?: { status: number } }
        assert.notEqual(answer.error?.status, 403, `${mode}: the view is not refused`)
        assert.equal(readFigures(p), null, `${mode}: no figure is kept`)
      }
    }
  })

  it('keeps the figures of the node\'s own view: the shared example, as Agency\'s node writes and proves it', () => {
    const key = '6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw='
    const sig = '8XgXBnNBy5nSJ52gtpGOfPIs5+Z4mpDRB7Uq1kcY4WkC++z8sK5VQJ72bllpx+kRisaJhnvlLzXOq2UAwnxOCg=='
    const hash = 'e8f4eb5fb5a61f4a3f797a5b72c91e65ef76648cd8381aad824e6309fe6353ef'
    const body = {
      runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', teamTurn: true, asOf: '2026-12-19T12:00:00Z',
      figures: [{ kpi: 'activation', value: '41.5', at: '2026-12-18T00:00:00Z', source: 'manual' }, { kpi: 'revenue', withheld: true }, { kpi: 'latency' }],
    }
    assert.equal(createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex'), hash)
    const docs = readFileSync(new URL('../docs/agency-runtime.md', import.meta.url), 'utf8')
    for (const literal of [hash, key, sig, '00112233445566778899aabbccddeeff', canonicalJson(body)]) assert.ok(docs.includes(literal), literal)
    const config = { ...base, runtime: parseRuntime({ nodeProof: { mode: 'require', key } }) } as Config
    const input = JSON.stringify({ ...body, proof: { at: '2026-12-19T18:00:00Z', id: '00112233445566778899aabbccddeeff', sig } })
    const deps = { p, config, now: new Date('2026-12-19T18:00:30Z'), ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    runRuntime(input, deps)
    const kept = readFigures(p)
    assert.deepEqual(kept?.entries.map((one) => `${one.kpi}:${one.kind}`), ['activation:value', 'revenue:withheld', 'latency:none'])
    assert.equal(kept?.isAuthenticated, true)
    assert.equal(figuresTrust(input, { p, config, now: new Date('2026-12-19T18:00:30Z') }), 'refused', 'the same proof is taken once')
  })

  it('keeps the figures of a view that carries the org\'s definition too: the shared example with non-ASCII letters and a null member', () => {
    const key = '6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw='
    const sig = 'CoIDn/I+GctT4bIYYn/Kgnb2bWW+3153A8OSme3xkHg6F13iBov5RlH/cKMJfWuWdhSRgHKANblmyRXJ0M3rBA=='
    const hash = 'fe60975eadade4944516fea60c0ce0e4947273f11b07df42a33ccbc855e98c3c'
    const definition = {
      body: { org: 'acme', label: 'Caf\u00e9 \u65e5\u672c', version: 1, prev: null, root: { account: 'alice', publicKey: '/RckOFqgx1tk+3jNYC+h2ZH96/drE8WO1wLqyDXp9hg=' }, departments: [], people: [], teams: [], revoked: [], at: '2026-11-24T12:00:00Z' },
      signer: 'alice',
      signature: 'nKIFhw3lK5n5XqATw1/vECCfO+7jD49IheFHS9LLyaIDMRsELhWFzuRJEY4qlYjabYOUwsGh189tiGq9XRBHDg==',
    }
    const body = {
      runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', teamTurn: true, asOf: '2026-12-19T12:00:00Z', definition,
      figures: [{ kpi: 'activation', value: '41.5', at: '2026-12-18T00:00:00Z', source: 'manual' }, { kpi: 'revenue', withheld: true }, { kpi: 'latency' }],
    }
    assert.equal(createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex'), hash)
    assert.ok(!canonicalJson(body).includes('"prev"'), 'a null member is left out')
    const docs = readFileSync(new URL('../docs/agency-runtime.md', import.meta.url), 'utf8')
    for (const literal of [hash, sig, '"prev":null', 'nKIFhw3lK5n5XqATw1/vECCfO+7jD49IheFHS9LLyaIDMRsELhWFzuRJEY4qlYjabYOUwsGh189tiGq9XRBHDg==']) assert.ok(docs.includes(literal), literal)
    const config = { ...base, runtime: parseRuntime({ nodeProof: { mode: 'require', key } }) } as Config
    const proof = { at: '2026-12-19T18:00:00Z', id: '00112233445566778899aabbccddeeff', sig }
    const deps = { p, config, now: new Date('2026-12-19T18:00:30Z'), ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    runRuntime(JSON.stringify({ ...body, proof }), deps)
    assert.equal(readFigures(p)?.isAuthenticated, true)
    assert.equal(readFigures(p)?.entries.length, 3)
  })

  it('takes a call that cannot be read as unproven', () => {
    assert.equal(trust('not json', configOf('require')), 'refused')
  })

  it('takes a proof once: the same call twice is left out the second time', () => {
    const config = configOf('require')
    const input = signed()
    assert.equal(trust(input, config), 'proven')
    assert.equal(trust(input, config), 'refused')
  })

  it('keeps figures as unauthenticated when nothing can be checked, and says so in the report', () => {
    for (const config of [base, configOf('off')]) {
      assert.equal(trust(JSON.stringify(BODY), config), 'unauthenticated')
    }
    run(JSON.stringify(BODY), base)
    const kept = readFigures(p)
    assert.equal(kept?.entries.length, 1)
    assert.equal(kept?.isAuthenticated, false)
  })

  it('serves a view with no figures as before, with or without the proof setting', () => {
    const { figures: _figures, asOf: _asOf, ...plain } = BODY
    for (const config of [base, configOf('warn'), configOf('require')]) {
      const answer = JSON.parse(run(JSON.stringify(plain), config).stdout) as { error?: { status: number } }
      assert.notEqual(answer.error?.status, 403)
      assert.equal(readFigures(p), null)
    }
  })

  it('shows in scrum aims that figures nobody vouched for are unauthenticated, and not when the node proved them', () => {
    const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config
    const w = world()
    const kpi = { id: 'activation', label: 'Activation', kind: 'product', unit: 'percent', goodWhen: 'higher' }
    writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, kpis: [kpi], units: [{ id: 'app', label: 'App', team: { node: 'https://app.example.com' }, plan: { aims: [{ epic: 'app#10', kpi: 'activation' }] } }] }))
    const items = [issue(10, { title: 'A' })]
    const text = (figures: ReturnType<typeof readFigures>) => aimsCommand(p.talk, talkConfig(parsed, w), items, NOW, figures)
    run(JSON.stringify(BODY), base)
    const unproven = readFigures(p)
    run(signed(), configOf('require'))
    const proven = readFigures(p)
    assert.ok(unproven !== null && proven !== null)
    assert.match(text(unproven), /Unauthenticated/)
    const readings = text(unproven).split('\n').filter((line) => line.startsWith('  reading: '))
    assert.ok(readings.length > 0 && readings.every((line) => line.endsWith('(unauthenticated)')), text(unproven))
    assert.ok(text(proven).split('\n').filter((line) => line.startsWith('  reading: ')).every((line) => !line.includes('unauthenticated')))
    assert.doesNotMatch(text(proven), /Unauthenticated/)
  })
})
