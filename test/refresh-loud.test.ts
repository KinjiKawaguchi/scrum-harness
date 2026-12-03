import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertTeamValue } from '../src/adapters/github/team-field.ts'
import { lintFreshness, lintTeamValue, lintTeamValues } from '../src/board/freshness.ts'
import { recordUse } from '../src/board/graphql-use.ts'
import { readRefreshFailure } from '../src/board/refresh-failure.ts'
import { refreshSnapshot } from '../src/board/snapshot.ts'
import { TeamValueError } from '../src/board/team-scope.ts'
import type { Snapshot } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import { lintAll, loadContext, teamsInUseOf } from '../src/findings/lint.ts'
import type { BoardSource } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const config: Config = { ...base, team: { field: 'Team', value: 'app', adoptsUnassigned: false } }
const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const copy = (minutes: number, teamOptions?: readonly string[]): Snapshot => ({ fetchedAt: minutesAgo(minutes), items: [], openIssues: [], ...(teamOptions === undefined ? {} : { teamOptions }) })
const failure = (message = 'gh: HTTP 502') => ({ at: minutesAgo(5), kind: 'other' as const, message })
const optionsReply = (names: readonly string[]) => JSON.stringify({ data: { node: { field: { id: 'F_team', options: names.map((name) => ({ id: `O_${name}`, name })) } } } })

describe('a board copy that is not renewed', () => {
  const stale = (minutes: number, cause = failure()) => lintFreshness(copy(minutes), cause, config, NOW)

  it('says nothing for a copy that is fresh enough, and for no copy', () => {
    assert.deepEqual(lintFreshness(copy(1), null, config, NOW), [])
    assert.deepEqual(lintFreshness(null, failure(), config, NOW), [])
  })

  it('is medium for a copy that is some hours old, and says why the last refresh failed', () => {
    const [finding] = stale(6 * 60)
    assert.deepEqual([finding?.rule, finding?.severity, finding?.key], ['B-SNAPSHOT-STALE', 'medium', 'B-SNAPSHOT-STALE:board'])
    assert.match(finding?.message ?? '', /^The board copy is still from 360 minutes ago\. The last refresh failed at \S+: gh: HTTP 502\. The board findings are as of then$/)
  })

  it('says that a failing refresh is suspected when the cause is not known', () => {
    assert.match(lintFreshness(copy(60), null, config, NOW)[0]?.message ?? '', /A failing refresh is suspected\./)
  })

  it('is high from a day on, says so, and has a key of its own so that it is told again', () => {
    const [before] = stale(24 * 60 - 1)
    const [finding] = stale(24 * 60)
    assert.equal(before?.severity, 'medium')
    assert.deepEqual([finding?.severity, finding?.key], ['high', 'B-SNAPSHOT-STALE:board:stopped'])
    assert.match(finding?.message ?? '', /still from 1440 minutes ago, more than a day\. The last refresh failed/)
  })
})

describe('a team value that is not an option of the board', () => {
  it('is raised as a finding of its own, high, with the options, from the failed refresh', () => {
    const [finding] = lintTeamValue({ at: minutesAgo(3), kind: 'team-value', message: 'x', field: 'Team', value: 'app', options: ['Core', 'Platform'] })
    assert.deepEqual([finding?.rule, finding?.severity, finding?.subject], ['B-TEAM-VALUE', 'high', 'app'])
    assert.match(finding?.message ?? '', /"app" \(team\.value\) is not an option of the board's "Team" field\. The options are "Core", "Platform"\. The board copy is not rewritten$/)
    assert.match(finding?.fix ?? '', /^Set team\.value in the configuration to one of the options/)
  })

  it('is not raised for another failure, or none', () => {
    assert.deepEqual(lintTeamValue(failure()), [])
    assert.deepEqual(lintTeamValue(null), [])
  })

  it('is told by assertTeamValue with its options, and the options come back when the value is one of them', () => {
    assert.deepEqual(assertTeamValue(() => optionsReply(['app', 'core']), config), ['app', 'core'])
    assert.equal(assertTeamValue(() => assert.fail('no call expected'), base), undefined)
    try {
      assertTeamValue(() => optionsReply(['Platform', 'core']), config)
      assert.fail('expected a failure')
    } catch (error) {
      assert.ok(error instanceof TeamValueError)
      assert.deepEqual([error.value, error.field, error.options], ['app', 'Team', ['Platform', 'core']])
    }
  })
})

describe('the refresh keeps why it failed until one works', () => {
  const sourceOf = (read: () => Snapshot): BoardSource => ({ fetchSnapshot: read, statusEvents: () => new Map() })
  const state = () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-refresh-failure-')))
    mkdirSync(join(p.dir, 'cache'), { recursive: true })
    return p
  }

  it('keeps the failure of a team value with its options, then a plain one, and clears it when a read works', () => {
    const p = state()
    refreshSnapshot(p, config, NOW, sourceOf(() => { throw new TeamValueError('app', 'Team', ['Platform']) }))
    assert.deepEqual(readRefreshFailure(p.refreshFailure), { at: NOW.toISOString(), kind: 'team-value', message: '"app" (team.value) is not an option of the board\'s "Team" field (Platform), so the board copy is not rewritten', field: 'Team', value: 'app', options: ['Platform'] })
    refreshSnapshot(p, config, NOW, sourceOf(() => { throw new Error('gh: HTTP 502') }))
    assert.deepEqual(readRefreshFailure(p.refreshFailure), { at: NOW.toISOString(), kind: 'other', message: 'gh: HTTP 502' })
    refreshSnapshot(p, config, NOW, sourceOf(() => copy(0)))
    assert.equal(existsSync(p.refreshFailure), false)
    assert.equal(readRefreshFailure(p.refreshFailure), null)
  })

  it('reaches the lead through lint, with the board copy a day old', () => {
    const p = state()
    refreshSnapshot(p, config, NOW, sourceOf(() => { throw new TeamValueError('app', 'Team', ['Platform']) }))
    const result = lintAll(loadContext(p, config, NOW, fakePorts().sessions, copy(25 * 60)))
    assert.deepEqual(result.active.filter((one) => one.rule.startsWith('B-SNAPSHOT-STALE') || one.rule.startsWith('B-TEAM-VALUE')).map((one) => `${one.rule} ${one.severity}`).toSorted(), ['B-SNAPSHOT-STALE high', 'B-TEAM-VALUE high'])
  })
})

describe('a team on this machine whose value the board does not have', () => {
  const options = ['app', 'core', 'web']

  it('is named, high, once, with the options and the fix; the own value, the empty value and a known one are not', () => {
    const found = lintTeamValues(copy(1, options), ['core', 'Retired', 'Retired', '', 'app', 'web'], config, NOW)
    assert.deepEqual(found.map((one) => [one.rule, one.severity, one.subject]), [['B-TEAM-VALUE-UNKNOWN', 'high', 'Retired']])
    assert.match(found[0]?.message ?? '', /^A team on this machine uses the board with team\.value "Retired", which is not an option of the board's team field \("app", "core", "web"\), so its refresh fails$/)
  })

  it('leaves the own value to B-TEAM-VALUE, even when the options do not have it', () => {
    assert.deepEqual(lintTeamValues(copy(1, ['core', 'web']), ['app'], config, NOW), [])
  })

  it('says nothing without the options, or when the copy that has them is stale (the board may have changed since)', () => {
    assert.deepEqual(lintTeamValues(copy(1), ['Retired'], config, NOW), [])
    assert.deepEqual(lintTeamValues(null, ['Retired'], config, NOW), [])
    assert.deepEqual(lintTeamValues(copy(6 * 60, options), ['Retired'], config, NOW), [])
  })

  it('reads the team values of the last two hours from the ledger the teams share', () => {
    const directory = mkdtempSync(join(tmpdir(), 'scrum-shared-'))
    recordUse(directory, { at: minutesAgo(10), team: 'core', what: 'items', points: 1 }, NOW)
    recordUse(directory, { at: minutesAgo(30), team: 'Retired', what: 'fields', points: 1 }, NOW)
    recordUse(directory, { at: minutesAgo(180), team: 'Old', what: 'fields', points: 1 }, NOW)
    assert.deepEqual(teamsInUseOf(NOW, directory).toSorted(), ['Retired', 'core'])
    assert.deepEqual(teamsInUseOf(NOW, null), [])
  })
})
