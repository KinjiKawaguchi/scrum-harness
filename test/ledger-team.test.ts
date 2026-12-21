import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ledgerNamesOf } from '../src/adapters/github/index.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { world } from './talk-fixture.ts'
import { guarded } from '../src/adapters/github/gh.ts'
import { limitGuard } from '../src/adapters/github/limit-guard.ts'
import { readUse, summarizeUse } from '../src/board/graphql-use.ts'
import { lintTeamValues } from '../src/board/freshness.ts'
import { teamsInUseOf } from '../src/findings/lint.ts'
import { config as base, NOW } from './helpers.ts'

const graphql = ['api', 'graphql', '-f', 'query=query{ node(id:"x"){ id } }']
const callAs = (directory: string, team: string, unit: string): void => {
  guarded(() => '{}', limitGuard({ directory, team, unit, now: () => NOW, raw: () => '' }))(graphql)
}

const configOf = (extra: object): Config => parseConfig({ ...base, techlead: 'Lead', members: [], ...extra }) as Config
const talk = { runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } } }

describe('the team a GraphQL call is recorded under', () => {
  it('is the board value for the team and the unit for the unit, and a team with no board value has an empty team', () => {
    assert.deepEqual(ledgerNamesOf(configOf(talk)), { team: '', unit: 'epic-808' })
    assert.deepEqual(ledgerNamesOf(configOf({ ...talk, team: { field: 'Team', value: 'Harness' } })), { team: 'Harness', unit: 'epic-808' })
    assert.deepEqual(ledgerNamesOf(configOf({})), { team: '', unit: '' })
  })

  it('keeps the board value of the team and the unit of the team apart, so that a unit is never taken for a board value', () => {
    const directory = mkdtempSync(join(tmpdir(), 'scrum-ledger-team-'))
    callAs(directory, '', 'epic-808')
    callAs(directory, 'Harness', 'loom')
    const [epic, harness] = readUse(directory)
    assert.deepEqual([epic?.team, epic?.unit, harness?.team, harness?.unit], ['', 'epic-808', 'Harness', 'loom'])
    assert.deepEqual(teamsInUseOf(NOW, directory), ['', 'Harness'], 'what is checked against the board\'s options holds board values only')
  })

  it('raises no B-TEAM-VALUE-UNKNOWN for a team that has only a unit, and still does for a board value that is not an option', () => {
    const directory = mkdtempSync(join(tmpdir(), 'scrum-ledger-team-'))
    callAs(directory, '', 'epic-808')
    callAs(directory, 'Unlisted', 'loom')
    const snapshot = { fetchedAt: NOW.toISOString(), items: [], openIssues: [], teamOptions: ['Harness'] }
    assert.deepEqual(lintTeamValues(snapshot, teamsInUseOf(NOW, directory), base, NOW).map((finding) => finding.subject), ['Unlisted'])
  })

  it('names a team with no board value by its unit in the report', () => {
    const directory = mkdtempSync(join(tmpdir(), 'scrum-ledger-team-'))
    callAs(directory, '', 'epic-808')
    callAs(directory, 'Harness', 'loom')
    const later = new Date(NOW.getTime() + 60_000)
    assert.deepEqual(summarizeUse(readUse(directory), later).byTeam.map((one) => one.team).toSorted(), ['Harness', 'epic-808'])
  })

  it('writes no unit for a team that has none', () => {
    const directory = mkdtempSync(join(tmpdir(), 'scrum-ledger-team-'))
    callAs(directory, 'Harness', '')
    assert.equal('unit' in (readUse(directory)[0] ?? {}), false)
  })
})
