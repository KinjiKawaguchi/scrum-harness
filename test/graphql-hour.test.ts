import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { graphqlCommand } from '../src/cli-commands.ts'
import { lintGraphqlAllowance } from '../src/board/allowance.ts'
import { graphqlCountedBy, lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { formatHour, hourOf, pointsText } from '../src/board/graphql-hour.ts'
import { recordUse, type UseEntry } from '../src/board/graphql-use.ts'
import type { GraphqlAllowance } from '../src/ports/index.ts'
import { config, NOW } from './helpers.ts'

const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000)
const entry = (seconds: number, team: string, what: string, points: number): UseEntry => ({ at: at(seconds).toISOString(), team, what, points })
/** GitHub's hour ends 40 minutes from NOW, so it began 20 minutes before it. */
const allowance = (remaining: number, resetIn = 40 * 60): GraphqlAllowance => ({ remaining, limit: 5000, resetAt: at(resetIn).toISOString() })

describe('the hour of GraphQL points: everyone on the login, and the harness\'s part', () => {
  const entries = [entry(-3000, 'app', 'graphql node', 500), entry(-600, 'app', 'graphql node', 20), entry(-300, 'web', 'graphql node', 8), entry(-100, 'web', 'issue list', 1)]

  it('counts the harness over the hour GitHub counts (up to its reset), not over the last sixty minutes', () => {
    const report = hourOf(entries, allowance(3000), NOW)
    assert.equal(report.from.toISOString(), at(-20 * 60).toISOString())
    assert.equal(report.until.toISOString(), at(40 * 60).toISOString())
    assert.deepEqual([report.counted.points, report.counted.calls], [29, 3])
    assert.deepEqual(report.account, { used: 2000, remaining: 3000, limit: 5000 })
    assert.equal(report.elsewhere, 1971)
  })

  it('takes the difference as what others spent, and never below nothing', () => {
    assert.equal(hourOf(entries, allowance(4990), NOW).elsewhere, 0)
  })

  it('falls back to the last hour, and does not know what others used, without the account\'s count or when its hour has ended', () => {
    for (const none of [null, allowance(3000, -60)]) {
      const report = hourOf(entries, none, NOW)
      assert.deepEqual([report.account, report.elsewhere, report.counted.points], [null, null, 529])
      assert.equal(report.from.toISOString(), at(-3600).toISOString())
    }
  })

  it('says the split, then the harness\'s points by team and by kind of call, the dearest first', () => {
    const text = formatHour(hourOf(entries, allowance(3000), NOW), NOW, true)
    assert.match(text, /^GraphQL points, the hour 05:40-06:40 UTC \(it resets in 40 minutes\)/)
    assert.match(text, /used by everyone on this login: 2000 of 5000 \(3000 left\)/)
    assert.match(text, /counted by the harness on this machine: 29 in 3 calls \(1%\)/)
    assert.match(text, /not counted here: about 1971 \(99%\), spent by other machines, members' own gh calls, and scripts/)
    const [team, kind] = text.split('\n\n').slice(1)
    assert.match(team ?? '', /20 +1 call +app\n +9 +2 calls +web/)
    assert.match(kind ?? '', /By kind of call\n +28 +2 calls +graphql node\n +1 +1 call +issue list/)
  })

  it('names a team that is not set, and says only the last hour when GitHub\'s count cannot be read', () => {
    const text = formatHour(hourOf([entry(-5, '', 'graphql node', 12)], null, NOW), NOW, true)
    assert.match(text, /^GraphQL points, the last hour \(GitHub's own count could not be read/)
    assert.match(text, /\(no team set\)/)
    assert.doesNotMatch(text, /used by everyone|not counted here/)
  })

  it('says it counts nothing when sharing is off, and prints no table when the harness made no call', () => {
    assert.match(formatHour(hourOf([], allowance(3000), NOW), NOW, false), /does not count its own calls \(sharing is off/)
    const quiet = formatHour(hourOf([], allowance(3000), NOW), NOW, true)
    assert.match(quiet, /counted by the harness on this machine: 0 in 0 calls \(0%\)/)
    assert.doesNotMatch(quiet, /By team/)
  })

  it('shows a tenth of a point where it is small', () => {
    assert.deepEqual([0.25, 2.84, 10.4, 1971].map(pointsText), ['0.3', '2.8', '10', '1971'])
  })
})

describe('scrum graphql', () => {
  let directory: string
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'scrum-graphql-')) })
  const board = (remaining: number) => ({ shared: { key: 'k', readWhole: () => { throw new Error('not read') }, scope: () => { throw new Error('not scoped') }, allowance: () => allowance(remaining) } })

  it('reads the ledger of the shared directory and the account\'s count, and spends none of the points', () => {
    recordUse(directory, entry(-60, 'app', 'graphql node', 21), NOW)
    const text = graphqlCommand(board(4000), NOW, directory)
    assert.match(text, /used by everyone on this login: 1000 of 5000/)
    assert.match(text, /counted by the harness on this machine: 21 in 1 call/)
    assert.match(text, /21 +1 call +app/)
  })

  it('works when the tracker cannot say what is left, and when sharing is off', () => {
    assert.match(graphqlCommand({}, NOW, directory), /^GraphQL points, the last hour/)
    assert.match(graphqlCommand(board(4000), NOW, null), /sharing is off/)
  })
})

describe('the finding\'s count of the harness\'s share', () => {
  let directory: string
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'scrum-graphql-finding-')) })

  it('is of the hour that ends at the reset, the one `scrum graphql` shows, and not of the last sixty minutes', () => {
    // GitHub's hour is 40 minutes old (it ends in 20 minutes). A call 50 minutes ago is in the last sixty minutes and not in GitHub's hour.
    recordUse(directory, entry(-50 * 60, 'app', 'graphql node', 700), NOW)
    recordUse(directory, entry(-10 * 60, 'app', 'graphql node', 100), NOW)
    const resetAt = at(20 * 60).toISOString()
    const counted = graphqlCountedBy(NOW, directory)
    assert.equal(counted(resetAt), 100)
    assert.equal(hourOf([entry(-50 * 60, 'app', 'graphql node', 700), entry(-10 * 60, 'app', 'graphql node', 100)], { remaining: 4000, limit: 5000, resetAt }, NOW).counted.points, counted(resetAt))
    const cost = { cost: 1, remaining: 900, limit: 5000, resetAt }
    const [finding] = lintGraphqlAllowance({ at: NOW.toISOString(), via: 'fetched', boardAt: NOW.toISOString(), cost }, NOW, counted)
    assert.match(finding?.message ?? '', /The harness on this machine counted about 100 of the 4100 used \(2%\)/)
  })

  it('says where the low number is from and the harness\'s share together, when `rate_limit` is the low counter', () => {
    const resetAt = at(20 * 60).toISOString()
    const record = { at: NOW.toISOString(), via: 'fetched' as const, boardAt: NOW.toISOString(), cost: { cost: 1, remaining: 4900, limit: 5000, resetAt }, rest: { remaining: 900, limit: 5000, resetAt } }
    const [finding] = lintGraphqlAllowance(record, NOW, () => 100)
    assert.match(finding?.message ?? '', /^Only 900 of 5000 GraphQL points are left this hour \(they reset at \d\d:\d\d UTC, from rate_limit, as of the refresh at 06:00 UTC\)\. .*The harness on this machine counted about 100 of the 4100 used/)
  })

  it('is made by the context loader from the ledger of the shared directory', () => {
    const before = process.env.SCRUM_SHARED_DIR
    process.env.SCRUM_SHARED_DIR = directory
    try {
      recordUse(directory, entry(-50 * 60, 'app', 'graphql node', 700), NOW)
      recordUse(directory, entry(-10 * 60, 'app', 'graphql node', 100), NOW)
      const context = loadContext(paths(mkdtempSync(join(tmpdir(), 'scrum-graphql-context-'))), config, NOW, fakePorts().sessions, null)
      assert.equal(context.graphqlCounted?.(at(20 * 60).toISOString()), 100)
    } finally {
      if (before === undefined) delete process.env.SCRUM_SHARED_DIR
      else process.env.SCRUM_SHARED_DIR = before
    }
  })

  it('is not told while sharing is off, and goes through lintAll from the context', () => {
    assert.equal(graphqlCountedBy(NOW, null)(at(60).toISOString()), 0)
    const cost = { cost: 1, remaining: 900, limit: 5000, resetAt: at(1200).toISOString() }
    const result = lintAll({ snapshot: null, members: [], acks: [], config, now: NOW, graphqlCost: { at: NOW.toISOString(), via: 'fetched', boardAt: NOW.toISOString(), cost }, graphqlCounted: graphqlCountedBy(NOW, directory) })
    assert.equal(result.active.find((finding) => finding.rule === 'B-GRAPHQL-LOW')?.message.includes('The harness on this machine counted'), true)
  })
})
