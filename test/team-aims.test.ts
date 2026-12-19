import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import type { BoardItem } from '../src/board/types.ts'
import { aimsCommand, epicsOf, figureOf, NO_READING } from '../src/team/aims.ts'
import { kpisOf, targetsOf } from '../src/talk/definition-aims.ts'
import { paths } from '../src/store.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { config as base, issue, NOW } from './helpers.ts'
import { talkConfig, world } from './talk-fixture.ts'

const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config
const KPIS = [
  { id: 'activation', label: 'Activation', kind: 'product', unit: 'percent', goodWhen: 'higher' },
  { id: 'revenue', label: 'Revenue', kind: 'business', unit: 'money', currency: 'JPY', goodWhen: 'higher' },
  { id: 'latency', label: 'Latency', kind: 'product', unit: 'seconds', goodWhen: 'lower' },
]
const REF = (number: number): string => `app#${number}`

/** The board with the epics app#10 and app#11, each with a child. */
const BOARD: readonly BoardItem[] = [
  issue(10, { title: 'Activation work' }),
  issue(11, { title: 'Search' }),
  issue(12, { epic: REF(10) }),
  issue(13, { epic: REF(11) }),
  issue(14, { title: 'Closed epic', state: 'CLOSED' }),
  issue(15, { epic: REF(14) }),
]

/** A state directory that holds the given definition body (merged over the world's) and the configuration that pins its root key. */
function kept(body: Record<string, unknown>, config: Partial<Config> = {}) {
  const w = world()
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-aims-')))
  writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, ...body }))
  return { p, config: { ...talkConfig(parsed, w), ...config } as Config }
}
const unitsBody = (unit: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  units: [{ id: 'dev', label: 'Dev', targets: [{ kpi: 'activation', value: '90', by: '2030-01-01' }] }, { id: 'app', label: 'App', parent: 'dev', team: { node: 'https://app.example.com' }, ...unit }],
  kpis: KPIS,
  ...extra,
})
const report = (state: ReturnType<typeof kept>, items: readonly BoardItem[] = BOARD): string => aimsCommand(state.p.talk, state.config, items, NOW)

describe('scrum aims', () => {
  it('says, for each epic the plan aims at a KPI, the KPI, the unit\'s target and deadline, and that no reading is held', () => {
    const state = kept(unitsBody({ plan: { allocation: {}, weeklyBudgetUsd: 1, aims: [{ epic: REF(10), kpi: 'activation' }] }, targets: [{ kpi: 'activation', value: '41.5', by: '2027-03-31' }] }))
    const text = report(state)
    assert.match(text, /^Aims of the team app \(unit app, org definition version 3\)\n/)
    assert.ok(text.includes(`\n${REF(10)} Activation work\n  aims at: Activation (product, percent, higher is better)\n  target: 41.5 percent by 2027-03-31\n  reading: ${NO_READING}`), text)
  })

  it('never states a reading: each aim says that none is held, in words that keep the target from reading as a measurement', () => {
    const state = kept(unitsBody({ plan: { aims: [{ epic: REF(10), kpi: 'activation' }, { epic: REF(11), kpi: 'revenue' }] } }))
    const text = report(state)
    assert.equal(text.split(`reading: ${NO_READING}`).length - 1, 2)
    assert.match(NO_READING, /^none: no measurement .* says where it should be and nothing of where it is$/)
  })

  it('names an epic that aims at no KPI, so that the lead can add an aim or say why it has none, and not a closed epic', () => {
    const state = kept(unitsBody({ plan: { aims: [{ epic: REF(10), kpi: 'activation' }] } }))
    const text = report(state)
    assert.ok(text.includes(`\n${REF(11)} Search\n  aims at no KPI: add an aim to the team's plan, or say why it has none`), text)
    assert.equal(text.includes('Closed epic'), false)
    assert.equal(text.includes(`${REF(10)} Activation work\n  aims at no KPI`), false)
  })

  it('says that the unit has no target for the KPI when it has none of its own, and does not take the target of a unit above', () => {
    const state = kept(unitsBody({ plan: { aims: [{ epic: REF(10), kpi: 'activation' }] } }))
    assert.match(report(state), /target: none: the unit has no target for this KPI/)
    assert.equal(report(state).includes('90'), false)
  })

  it('says that a deadline has passed, and says the figure in the KPI\'s own unit', () => {
    const state = kept(unitsBody({ plan: { aims: [{ epic: REF(10), kpi: 'revenue' }, { epic: REF(11), kpi: 'latency' }] }, targets: [{ kpi: 'revenue', value: '1200000', by: '2026-01-31' }, { kpi: 'latency', value: '1.5', by: '2999-12-31' }] }))
    const text = report(state)
    assert.match(text, /target: 1200000 JPY by 2026-01-31 \(the date has passed\)/)
    assert.match(text, /target: 1\.5 seconds by 2999-12-31\n/)
    const kpi = (unit: string) => kpisOf({ kpis: [{ id: 'k', label: 'K', kind: 'product', unit, currency: 'USD', goodWhen: 'higher' }] })[0]!
    assert.deepEqual(['percent', 'seconds', 'ratio', 'count', 'money'].map((unit) => figureOf('2', kpi(unit))), ['2 percent', '2 seconds', '2 times', '2', '2 USD'])
  })

  it('says so when the definition does not list the KPI an aim names', () => {
    const state = kept(unitsBody({ plan: { aims: [{ epic: REF(10), kpi: 'ghost' }] } }))
    assert.match(report(state), /aims at: ghost \(the definition does not list this KPI\)\n  target: none/)
  })

  it('reads the aims of a definition written in departments and teams from the team of that name, which has no unit targets', () => {
    const state = kept({ teams: [{ id: 'app', label: 'app', plan: { aims: [{ epic: REF(10), kpi: 'activation' }] } }, { id: 'other', plan: { aims: [{ epic: REF(11), kpi: 'revenue' }] } }], kpis: KPIS, units: [{ id: 'app', label: 'App' }] })
    const text = report(state)
    assert.match(text, new RegExp(`${REF(10)} Activation work\\n  aims at: Activation`))
    assert.match(text, new RegExp(`${REF(11)} Search\\n  aims at no KPI`))
  })

  it('names the team by its name in runtime.talk and the unit by orgUnit when they differ, and reads the aims of the team', () => {
    const state = kept({ teams: [{ id: 'app', plan: { aims: [{ epic: REF(10), kpi: 'activation' }] } }], kpis: KPIS, units: [{ id: 'platform', label: 'Platform' }] }, { orgUnit: 'platform' })
    const text = report(state)
    assert.match(text, /^Aims of the team app \(unit platform, /)
    assert.match(text, new RegExp(`${REF(10)} Activation work\\n  aims at: Activation`))
  })

  it('says that the definition states no aim, and still names the epics that aim at none', () => {
    const text = report(kept(unitsBody({})))
    assert.match(text, /\nThe definition states no aim for this team\.\n/)
    assert.match(text, new RegExp(`${REF(10)} Activation work\\n  aims at no KPI`))
  })

  it('says why when no definition is read', () => {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-aims-none-')))
    assert.match(aimsCommand(p.talk, talkConfig(parsed, w), BOARD, NOW), /^The aims cannot be read: no definition is kept yet/)
    assert.match(aimsCommand(p.talk, parsed, BOARD, NOW), /^The aims cannot be read: runtime\.talk is not on/)
  })

  it('leaves out an entry that is not shaped as one: a target with a value or a date the definition never writes, and a KPI with no label', () => {
    const targets = targetsOf({ targets: [{ kpi: 'a', value: '41.50', by: '2027-03-31' }, { kpi: 'b', value: '41.5', by: '2027/03/31' }, { kpi: 'c', value: 5, by: '2027-03-31' }, { kpi: 'd', value: '0', by: '2027-03-31' }, { kpi: '', value: '1', by: '2027-03-31' }] })
    assert.deepEqual(targets, [{ kpi: 'd', value: '0', by: '2027-03-31' }])
    assert.deepEqual(kpisOf({ kpis: [{ id: 'x', unit: 'count' }, { id: 'y', label: 'Y', unit: 'count' }] }).map((one) => one.id), ['y'])
  })

  it('lists as epics the open issues that another item names as its parent, with their titles', () => {
    assert.deepEqual([...epicsOf(BOARD)], [[REF(10), 'Activation work'], [REF(11), 'Search']])
  })
  it('says how many entries of the plan are not shaped as an aim, in a unit and in a team of a definition written in teams, and nothing when all are', () => {
    const good = { epic: REF(10), kpi: 'activation' }
    const sentence = (count: number): RegExp => new RegExp(`\\n${count} ${count === 1 ? 'entry of the team\'s plan is' : 'entries of the team\'s plan are'} not shaped as an aim`)
    assert.match(report(kept(unitsBody({ plan: { aims: [good, { epic: '', kpi: 'activation' }] } }))), sentence(1))
    assert.match(report(kept(unitsBody({ plan: { aims: [good, { epic: REF(11) }, { kpi: 'revenue' }, 'x', null] } }))), sentence(4))
    assert.match(report(kept(unitsBody({ plan: { aims: [{ kpi: 'revenue' }] } }))), /The definition states no aim for this team\.\n1 entry of the team's plan is not shaped/)
    const inTeams = report(kept({ units: [{ id: 'app', label: 'App', team: { node: 'https://app.example.com' } }], kpis: KPIS, teams: [{ id: 'app', plan: { aims: [good, { epic: REF(11), kpi: '' }] } }] }))
    assert.match(inTeams, sentence(1))
    assert.ok(inTeams.includes(`\n${REF(10)} Activation work\n`), inTeams)
    assert.match(report(kept({ ...unitsBody({ plan: { aims: [good, 'x'] } }), teams: [{ id: 'app', plan: { aims: ['y', 'z'] } }] })), sentence(1), 'the aims are read from the unit, so the skipped ones are the unit\'s')
    assert.doesNotMatch(report(kept(unitsBody({ plan: { aims: [good] } }))), /not shaped as an aim/)
    assert.doesNotMatch(report(kept(unitsBody({}))), /not shaped as an aim/)
  })
})
