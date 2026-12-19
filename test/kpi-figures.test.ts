import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { entriesOf, isFigureTime, keepFigures, MAX_FIGURE_ENTRIES, readFigures } from '../src/agency-runtime/figures.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { FIGURE_STALE_DAYS, readingText } from '../src/team/aims.ts'
import { aimsCommand, aimsOfState, NO_READING } from '../src/team/aims.ts'
import { writeDefinition } from '../src/talk/store.ts'
import type { BoardItem } from '../src/board/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW } from './helpers.ts'
import { talkConfig, world } from './talk-fixture.ts'

const VALUE = { kpi: 'activation', value: '41.5', at: '2026-12-18T09:00:00Z', source: 'owner entry' }
const ASOF = '2026-12-19T12:00:00Z'
const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config

describe('the figures of a KPI that the node hands on a view call', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-figures-')))
  })

  it('reads an entry of each form, and leaves out one of any other', () => {
    assert.deepEqual(entriesOf([VALUE, { kpi: 'revenue', withheld: true }, { kpi: 'latency' }]), [
      { kpi: 'activation', kind: 'value', value: '41.5', at: '2026-12-18T09:00:00Z', source: 'owner entry' },
      { kpi: 'revenue', kind: 'withheld' },
      { kpi: 'latency', kind: 'none' },
    ])
    const bad: readonly unknown[] = [
      { ...VALUE, value: '41,5' }, { ...VALUE, value: '01' }, { ...VALUE, value: 41.5 }, { ...VALUE, at: '2026-13-01T00:00:00Z' }, { ...VALUE, at: '2026-02-30T00:00:00Z' },
      { ...VALUE, at: '2026-12-18' }, { ...VALUE, source: '' }, { ...VALUE, source: 'a'.repeat(65) }, { ...VALUE, source: '../x' }, { ...VALUE, extra: 1 },
      { kpi: 'a', value: '1' }, { kpi: 'a', withheld: false }, { kpi: 'a', withheld: true, value: '1' }, { kpi: '' }, { kpi: 'a b' }, { value: '1', at: VALUE.at, source: 'x' }, null, 'x', 3, [],
    ]
    for (const one of bad) assert.deepEqual(entriesOf([one]), [], JSON.stringify(one))
  })

  it('takes the first entry of a KPI, at most 200 entries, and nothing of a value that is not a list', () => {
    assert.deepEqual(entriesOf([{ kpi: 'a', withheld: true }, { ...VALUE, kpi: 'a' }]), [{ kpi: 'a', kind: 'withheld' }])
    assert.equal(entriesOf(Array.from({ length: MAX_FIGURE_ENTRIES + 20 }, (_, index) => ({ kpi: `k${index}` })))?.length, MAX_FIGURE_ENTRIES)
    for (const raw of [undefined, null, 'x', {}, 3]) assert.equal(entriesOf(raw), null)
  })

  it('takes a time only when it is a date', () => {
    assert.equal(isFigureTime('2026-12-19T12:00:00Z'), true)
    for (const time of ['2026-13-01T00:00:00Z', '2026-02-30T00:00:00Z', '2026-12-19T25:00:00Z', '2026-12-19T12:00:00', '2026-12-19T12:00:00.000Z', 3, null]) assert.equal(isFigureTime(time), false, String(time))
  })

  it('keeps what the last call that carried a list handed, and leaves it when a call carries none', () => {
    assert.equal(readFigures(p), null)
    keepFigures(p, { figures: [VALUE, { kpi: 'revenue', withheld: true }], asOf: ASOF }, NOW)
    const kept = readFigures(p)
    assert.equal(kept?.asOf, ASOF)
    assert.equal(kept?.receivedAt, NOW.toISOString())
    assert.deepEqual(kept?.entries.map((one) => `${one.kpi}:${one.kind}`), ['activation:value', 'revenue:withheld'])
    keepFigures(p, { asOf: '2026-12-20T00:00:00Z' }, NOW)
    keepFigures(p, { figures: 'x' }, NOW)
    assert.equal(readFigures(p)?.asOf, ASOF)
    keepFigures(p, { figures: [], asOf: '2026-12-20T00:00:00Z' }, NOW)
    assert.deepEqual(readFigures(p)?.entries, [])
  })

  it('takes the time of the harness when the call carries none that is a date', () => {
    keepFigures(p, { figures: [], asOf: '2026-13-01T00:00:00Z' }, NOW)
    assert.equal(readFigures(p)?.asOf, `${NOW.toISOString().slice(0, 19)}Z`)
  })

  it('reads a file that is not of the shape as none', () => {
    mkdirSync(dirname(p.kpiFigures), { recursive: true })
    writeFileSync(p.kpiFigures, '{"asOf":"x","receivedAt":"y","entries":[]}')
    assert.equal(readFigures(p), null)
    writeFileSync(p.kpiFigures, 'not json')
    assert.equal(readFigures(p), null)
  })

  it('is kept by a view call, listed in describe, and never makes the call fail', () => {
    const deps = { p, config: base, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    const call = (op: string, extra: object = {}) => runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op, ...extra }), deps)
    assert.ok((JSON.parse(call('describe').stdout) as { result: { features: string[] } }).result.features.includes('figures'))
    call('view', { figures: [VALUE], asOf: ASOF })
    assert.equal(readFigures(p)?.entries.length, 1)
    assert.equal(existsSync(p.kpiFigures), true)
    const refused = JSON.parse(call('view', { figures: 'x' }).stdout) as { error?: { status: number } }
    assert.notEqual(refused.error?.status, 400)
    assert.equal(readFigures(p)?.entries.length, 1)
  })
})

describe('scrum aims with the figures of the node', () => {
  const kpi = { id: 'activation', label: 'Activation', kind: 'product' as const, unit: 'percent', currency: null, goodWhen: 'higher' }
  const entry = (changes: object) => entriesOf([{ ...VALUE, ...changes }])?.[0]

  it('says the figure with its time, its age and its source', () => {
    assert.equal(readingText(entry({}), kpi, ASOF), "41.5 percent as of 2026-12-18T09:00:00Z (1 day before the node's view of 2026-12-19T12:00:00Z), from owner entry")
    assert.match(readingText(entry({ at: '2026-12-19T12:00:00Z' }), kpi, ASOF), /\(0 days before/)
    assert.match(readingText(entry({ at: '2026-12-20T12:00:00Z' }), kpi, ASOF), /\(0 days before/, 'a time after the view is not a negative age')
  })

  it('says a figure is stale past the limit, and not at it', () => {
    const at = (days: number) => new Date(Date.parse(ASOF) - days * 86_400_000).toISOString().slice(0, 19) + 'Z'
    assert.doesNotMatch(readingText(entry({ at: at(FIGURE_STALE_DAYS) }), kpi, ASOF), /stale/)
    assert.match(readingText(entry({ at: at(FIGURE_STALE_DAYS + 1) }), kpi, ASOF), /; stale: older than 7 days\)/)
  })

  it('tells a KPI that is not shown to the team from one that nothing measures', () => {
    assert.match(readingText({ kpi: 'a', kind: 'withheld' }, kpi, ASOF), /^not shared with this team: /)
    assert.equal(readingText({ kpi: 'a', kind: 'none' }, kpi, ASOF), NO_READING)
    assert.equal(readingText(undefined, kpi, ASOF), NO_READING)
    assert.equal(readingText(entry({}), kpi, null), NO_READING)
  })

  function report(entries: readonly unknown[], now: Date = new Date('2026-12-20T00:00:00Z')): string {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-aims-fig-')))
    const kpis = [kpi, { ...kpi, id: 'revenue', label: 'Revenue', unit: 'money', currency: 'JPY' }, { ...kpi, id: 'latency', label: 'Latency', unit: 'seconds' }]
    writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, kpis, units: [{ id: 'app', label: 'App', team: { node: 'https://app.example.com' }, plan: { aims: [{ epic: 'app#10', kpi: 'activation' }, { epic: 'app#11', kpi: 'revenue' }, { epic: 'app#12', kpi: 'latency' }] } }] }))
    keepFigures(p, { figures: entries, asOf: ASOF }, now)
    const items: readonly BoardItem[] = [issue(10, { title: 'A' }), issue(11, { title: 'B' }), issue(12, { title: 'C' }), issue(13, { epic: 'app#10' }), issue(14, { epic: 'app#11' }), issue(15, { epic: 'app#12' })]
    return aimsOfState(p, talkConfig(parsed, w), items, now)
  }

  it('shows each aim by what the node handed for its KPI', () => {
    const text = report([VALUE, { kpi: 'revenue', withheld: true }])
    assert.ok(text.includes('app#10 A\n  aims at: Activation (product, percent, higher is better)\n  target: none: the unit has no target for this KPI\n  reading: 41.5 percent as of 2026-12-18T09:00:00Z'), text)
    assert.ok(text.includes("app#11 B\n  aims at: Revenue (product, money in JPY, higher is better)\n  target: none: the unit has no target for this KPI\n  reading: not shared with this team"), text)
    assert.ok(text.includes(`app#12 C\n  aims at: Latency (product, seconds, higher is better)\n  target: none: the unit has no target for this KPI\n  reading: ${NO_READING}`), text)
  })

  it('says when the node last handed figures, and that they are old when that was long ago', () => {
    assert.match(report([VALUE]), /\nThe node last handed figures at 2026-12-19T12:00:00Z \(1 day before this report\)\./)
    const old = report([VALUE], new Date('2026-12-30T00:00:00Z'))
    assert.match(old, /\(11 days before this report; stale: older than 7 days, so every figure below is old\)/)
  })

  it('is as it was when no call carried figures', () => {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-aims-fig-')))
    writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, kpis: [kpi], units: [{ id: 'app', label: 'App', team: { node: 'https://app.example.com' }, plan: { aims: [{ epic: 'app#10', kpi: 'activation' }] } }] }))
    const text = aimsCommand(p.talk, talkConfig(parsed, w), [issue(10, { title: 'A' }), issue(13, { epic: 'app#10' })], NOW, readFigures(p))
    assert.ok(text.includes(`reading: ${NO_READING}`), text)
    assert.doesNotMatch(text, /node last handed/)
  })
})
