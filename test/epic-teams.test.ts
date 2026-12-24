import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintEpicTeams } from '../src/board/epic-teams.ts'
import type { ScopeRecord, ScopesRead } from '../src/board/scopes.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { OrgReading } from '../src/members/org-check.ts'
import type { Definition } from '../src/talk/definition.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const configOf = (extra: object = {}): Config => parseConfig({ ...base, ...extra }) as Config

const issue = (number: number, extra: Partial<BoardItem> = {}): BoardItem =>
  ({ kind: 'issue', repo: 'app', number, title: `Item ${number}`, state: 'OPEN', author: null, status: null, reason: null, since: null, owner: null, assignee: null, ...extra }) as BoardItem

/** An Epic: an open issue that has sub-issues. */
const epic = (number: number, team: string | null | undefined): BoardItem => issue(number, { subIssues: 2, ...(team === undefined ? {} : { team }) })

const unit = (id: string, hasTeam: boolean) => ({ id, parent: null, head: null, hasTeam, custody: null })
const definition = { org: 'acme', version: 7, units: [unit('web', true), unit('api', true), unit('shared', false)], agents: [] } as unknown as Definition
const reading = (): OrgReading => ({ kind: 'read', unit: 'web', definition, confirmedAt: null, configChangedAt: null })
const unread: OrgReading = { kind: 'unread', why: 'no definition is kept yet' }

const whole = configOf({ boardTeamField: 'Team' })
const rules = (found: readonly { readonly rule: string }[]): string[] => found.map((one) => one.rule)
const scopeRecord = (over: Partial<ScopeRecord>): ScopeRecord => ({ key: 'k', name: 'x', at: '2026-10-08T06:00:00.000Z', field: 'Team', value: null, adoptsUnassigned: false, teams: {}, ...over })
const scopesOf = (records: Record<string, ScopeRecord>): ScopesRead => ({ status: 'ok', records: new Map(Object.entries(records)) })

describe('the Team of an open Epic', () => {
  it('is missing for an Epic that has none: one finding names every such Epic, in the order of the board', () => {
    const found = lintEpicTeams([epic(1, 'web'), epic(2, null), epic(3, '  '), epic(4, undefined)], whole, null, null)
    assert.deepEqual(rules(found), ['B-EPIC-NO-TEAM'])
    assert.equal(found[0]?.severity, 'medium')
    assert.match(found[0]?.message ?? '', /3 open Epics have no Team value/)
    assert.match(found[0]?.message ?? '', /Their tickets that have no Team of their own are for no team/)
    assert.match(found[0]?.message ?? '', /app#2, app#3, app#4/)
  })

  it('names at most five Epics and counts the rest', () => {
    const found = lintEpicTeams([1, 2, 3, 4, 5, 6, 7].map((number) => epic(number, null)), whole, null, null)
    assert.match(found[0]?.message ?? '', /app#1, app#2, app#3, app#4, app#5, and 2 more/)
  })

  it('is a new finding when another Epic lacks one, so that a notice is not taken as told', () => {
    const one = lintEpicTeams([epic(1, null)], whole, null, null)[0]
    const two = lintEpicTeams([epic(1, null), epic(2, null)], whole, null, null)[0]
    assert.notEqual(one?.key, two?.key)
    assert.equal(lintEpicTeams([epic(1, null)], whole, null, null)[0]?.key, one?.key)
  })

  it('is not asked of an issue that is no Epic, a closed Epic, or a pull request', () => {
    const closed = issue(2, { subIssues: 1, state: 'CLOSED' })
    const pull = { ...issue(3, { subIssues: 1 }), kind: 'pr' } as BoardItem
    assert.deepEqual(lintEpicTeams([issue(1), closed, pull], whole, reading(), null), [])
  })

  it('is no team of the definition for an Epic whose value is neither a unit that has a team nor a value of a team of the machine', () => {
    const found = lintEpicTeams([epic(1, 'web'), epic(2, 'API'), epic(3, 'shared'), epic(4, 'ghosts')], whole, reading(), null)
    assert.deepEqual(rules(found), ['B-EPIC-TEAM-UNKNOWN'])
    assert.equal(found[0]?.severity, 'medium')
    assert.match(found[0]?.message ?? '', /2 open Epics have a Team value that is no team known from the org's definition \(version 7\): app#3 \("shared"\), app#4 \("ghosts"\)/)
  })

  it('is a team of the definition by the value that the scope record of its team says', () => {
    const scopes = scopesOf({ a: scopeRecord({ value: 'Frontend', unit: 'web' }), b: scopeRecord({ value: 'Misc', unit: 'shared' }) })
    const found = lintEpicTeams([epic(1, 'frontend'), epic(2, 'misc')], whole, reading(), scopes)
    assert.match(found[0]?.message ?? '', /1 open Epic has a Team value .*: app#2 \("misc"\)\./)
  })

  it('names the value of each Epic that is not known, and the reach of what is known', () => {
    const shared = lintEpicTeams([epic(2, 'ghosts')], whole, reading(), scopesOf({}))[0]?.message ?? ''
    assert.match(shared, /app#2 \("ghosts"\)/)
    assert.match(shared, /A team of another machine whose value is not the id of its unit is not known here/)
    assert.match(lintEpicTeams([epic(2, 'ghosts')], whole, reading(), null)[0]?.message ?? '', /Only the ids of the units that have a team, and this team's own value, are known here \(the teams do not share their scopes\)/)
    assert.match(shared, /look at the value before changing it/)
  })

  it('knows a unit id written with capitals, and this team\'s own value for its own unit that has a team', () => {
    const capitals: OrgReading = { kind: 'read', unit: 'Web', definition: { ...definition, units: [unit('Web', true)] } as unknown as Definition, confirmedAt: null, configChangedAt: null }
    assert.deepEqual(lintEpicTeams([epic(1, 'web'), epic(2, 'WEB')], whole, capitals, null), [])
    const own = (value: string, orgUnit: string): Config => configOf({ orgUnit, team: { field: 'Team', value, adoptsUnassigned: true } })
    assert.deepEqual(lintEpicTeams([epic(1, 'Frontend')], own('Frontend', 'web'), reading(), null), [])
    assert.deepEqual(rules(lintEpicTeams([epic(1, 'Frontend')], own('Frontend', 'shared'), reading(), null)), ['B-EPIC-TEAM-UNKNOWN'])
  })

  it('says nothing of a value that is no unit\'s id where the records of the teams are not read', () => {
    const items = [epic(1, 'Frontend'), epic(2, 'shared')]
    for (const scopes of [{ status: 'missing' }, { status: 'unreadable' }] as const) {
      const found = lintEpicTeams(items, whole, reading(), scopes)
      assert.match(found[0]?.message ?? '', /1 open Epic has .*: app#2 \("shared"\)\./, scopes.status)
    }
  })

  it('knows the value of a team of the machine that has no unit, and still reports a value that names no team', () => {
    const noUnit = scopesOf({ a: scopeRecord({ value: 'Other' }), b: scopeRecord({ value: 'Frontend', unit: 'web' }) })
    const found = lintEpicTeams([epic(1, 'Other'), epic(2, 'frontend'), epic(3, 'ghosts')], whole, reading(), noUnit)
    assert.deepEqual(rules(found), ['B-EPIC-TEAM-UNKNOWN'])
    assert.match(found[0]?.message ?? '', /1 open Epic has .*: app#3 \("ghosts"\)\./)
    assert.deepEqual(lintEpicTeams([epic(1, 'Other')], whole, reading(), noUnit), [])
  })

  it('gets both findings where an Epic has none and another has a value the definition does not know', () => {
    assert.deepEqual(rules(lintEpicTeams([epic(1, null), epic(2, 'ghosts')], whole, reading(), null)), ['B-EPIC-NO-TEAM', 'B-EPIC-TEAM-UNKNOWN'])
  })

  it('is not compared with the definition where the definition is not read, but a missing value is still said', () => {
    assert.deepEqual(rules(lintEpicTeams([epic(1, 'ghosts'), epic(2, null)], whole, unread, null)), ['B-EPIC-NO-TEAM'])
    assert.deepEqual(rules(lintEpicTeams([epic(1, 'ghosts')], whole, null, null)), [])
  })

  it('is said by a team that reads the whole board with the Team field, not by one that does not read the field', () => {
    assert.deepEqual(lintEpicTeams([epic(1, null)], configOf(), null, null), [])
    assert.deepEqual(rules(lintEpicTeams([epic(1, null)], whole, null, null)), ['B-EPIC-NO-TEAM'])
  })

  it('is said by a team of its own only where it adopts the items that have no value', () => {
    const own = (adoptsUnassigned: boolean): Config => configOf({ team: { field: 'Team', value: 'web', adoptsUnassigned } })
    assert.deepEqual(lintEpicTeams([epic(1, null)], own(false), reading(), null), [])
    assert.deepEqual(rules(lintEpicTeams([epic(1, null)], own(true), reading(), null)), ['B-EPIC-NO-TEAM'])
  })

  it('is said of nothing where no board is read', () => {
    assert.deepEqual(lintEpicTeams(null, whole, reading(), null), [])
  })

  it('is among the findings of a refresh', () => {
    const state = mkdtempSync(join(tmpdir(), 'scrum-epic-teams-'))
    const context = { ...loadContext(paths(state), whole, NOW, fakePorts().sessions), snapshot: { fetchedAt: NOW.toISOString(), items: [epic(1, null)], openIssues: [] } }
    assert.ok(lintAll(context).active.some((one) => one.rule === 'B-EPIC-NO-TEAM'))
  })

  it('reads the whole board\'s copy where the team\'s own copy is narrowed: an Epic of another value is not in the narrowed one', () => {
    const state = mkdtempSync(join(tmpdir(), 'scrum-epic-teams-'))
    const own = configOf({ team: { field: 'Team', value: 'web', adoptsUnassigned: true } })
    const base = loadContext(paths(state), own, NOW, fakePorts().sessions)
    const narrowed = { fetchedAt: NOW.toISOString(), items: [epic(1, 'web')], openIssues: [] }
    const context = { ...base, org: reading(), snapshot: narrowed, wholeBoard: { items: [epic(1, 'web'), epic(2, 'ghosts')] } }
    assert.deepEqual(lintAll(context).active.filter((one) => one.rule === 'B-EPIC-TEAM-UNKNOWN').map((one) => one.subject), ['app#2'])
    assert.deepEqual(lintAll({ ...context, wholeBoard: null }).active.filter((one) => one.rule === 'B-EPIC-TEAM-UNKNOWN'), [])
  })
})
