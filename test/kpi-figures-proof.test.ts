import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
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
