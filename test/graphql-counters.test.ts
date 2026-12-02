import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { answerAsAllowance, lintGraphqlAllowance, lowestAllowance } from '../src/board/allowance.ts'
import { loadSnapshot, refreshSnapshot } from '../src/board/snapshot.ts'
import { readCostRecord, type CostRecord } from '../src/board/shared.ts'
import type { Snapshot } from '../src/board/types.ts'
import type { BoardSource, GraphqlAllowance, GraphqlCost, WholeBoard } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { config as base, issue, NOW } from './helpers.ts'

const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000)
const LIMIT = 5000
/** GitHub's two counters of one hour: they reset at different times. */
const RESET_A = at(1800).toISOString()
const RESET_B = at(2600).toISOString()
const reading = (remaining: number, resetAt = RESET_B): GraphqlAllowance => ({ remaining, limit: LIMIT, resetAt })
const answer = (remaining: number, resetAt = RESET_A): GraphqlCost => ({ cost: 1, remaining, limit: LIMIT, resetAt })

describe('the lowest of what GitHub says is left', () => {
  it('is the lower of two readings, whichever counter it is', () => {
    assert.deepEqual(lowestAllowance([reading(4973), reading(4707, RESET_A)], NOW), reading(4707, RESET_A))
    assert.deepEqual(lowestAllowance([reading(300), reading(4707, RESET_A)], NOW), reading(300))
    assert.deepEqual(lowestAllowance([reading(4707, RESET_A), reading(300)], NOW), reading(300))
  })

  it('leaves out a reading that is absent, of an hour that is over, or has no limit, and is null with none', () => {
    assert.equal(lowestAllowance([], NOW), null)
    assert.equal(lowestAllowance([null, undefined], NOW), null)
    assert.deepEqual(lowestAllowance([null, reading(4000)], NOW), reading(4000))
    assert.deepEqual(lowestAllowance([reading(10, at(-1).toISOString()), reading(4000)], NOW), reading(4000))
    assert.equal(lowestAllowance([reading(10, NOW.toISOString())], NOW), null)
    assert.equal(lowestAllowance([{ remaining: 0, limit: 0, resetAt: RESET_A }], NOW), null)
  })

  it('reads a board answer as an allowance, and nothing from one that did not say', () => {
    assert.deepEqual(answerAsAllowance(answer(700)), reading(700, RESET_A))
    assert.equal(answerAsAllowance(undefined), null)
    assert.equal(answerAsAllowance(null), null)
  })
})

describe('holding back a board read by the lower counter', () => {
  let shared: string
  beforeEach(() => { shared = mkdtempSync(join(tmpdir(), 'scrum-counters-')) })

  /** A source whose `rate_limit` says `rest`, and whose board reads are answered with `answered`. */
  const sourceOf = (rest: GraphqlAllowance | null, reads: { count: number }, answered?: GraphqlCost): BoardSource => ({
    fetchSnapshot: () => { throw new Error('read on its own') },
    statusEvents: () => new Map(),
    shared: {
      key: 'board-1',
      readWhole: () => (reads.count += 1, { items: [issue(1)], openIssues: [], ...(answered === undefined ? {} : { cost: answered }) } satisfies WholeBoard),
      allowance: () => rest,
      scope: (board, now): Snapshot => ({ fetchedAt: now.toISOString(), items: board.items, openIssues: [] }),
    },
  })
  /** A first read with both counters high, which leaves a board copy and the team's record. */
  const first = (answered: GraphqlCost = answer(4900)) => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-counters-team-')))
    const reads = { count: 0 }
    process.env.SCRUM_SHARED_DIR = shared
    refreshSnapshot(p, base, NOW, sourceOf(reading(4900), reads, answered))
    return { p, reads }
  }
  const later = at(base.refreshSeconds + 10)

  it('reads as usual while both counters are high', () => {
    const { p, reads } = first()
    refreshSnapshot(p, base, later, sourceOf(reading(4800), reads, answer(4890)))
    assert.equal(reads.count, 2)
  })

  it('holds the read when `rate_limit` is the low counter, though the last answer says plenty is left', () => {
    const { p, reads } = first(answer(4900))
    const snapshot = refreshSnapshot(p, base, later, sourceOf(reading(900), reads))
    assert.deepEqual([reads.count, snapshot?.fetchedAt], [1, NOW.toISOString()])
  })

  it('holds the read when the last answer is the low counter, though `rate_limit` says plenty is left', () => {
    const { p, reads } = first(answer(900))
    // `rate_limit` shows the other counter and says 4900: the held read is the point of this change.
    const snapshot = refreshSnapshot(p, base, later, sourceOf(reading(4900), reads))
    assert.deepEqual([reads.count, snapshot?.fetchedAt], [1, NOW.toISOString()])
  })

  it('holds a read that no shared copy backs when the answer of the team\'s own last read is the low one: nothing is read, and the team\'s board copy stays', () => {
    // With no copy, a read is held only when almost nothing is left (less than a twentieth).
    const { p, reads } = first(answer(100))
    rmSync(shared, { recursive: true, force: true })
    mkdirSync(shared)
    assert.equal(refreshSnapshot(p, base, later, sourceOf(reading(4900), reads))?.fetchedAt, NOW.toISOString())
    assert.equal(reads.count, 1)
  })

  it('holds the read of a team that has not read yet when another team\'s read left a copy whose answer is the low counter', () => {
    const { reads } = first(answer(900))
    const other = paths(mkdtempSync(join(tmpdir(), 'scrum-counters-other-')))
    assert.equal(readCostRecord(other.graphqlCost), null)
    const snapshot = refreshSnapshot(other, base, later, sourceOf(reading(4900), reads))
    assert.deepEqual([reads.count, snapshot?.fetchedAt], [1, NOW.toISOString()])
  })

  it('keeps the team\'s own low answer when it takes a copy another team read with a higher one, for the hold-back and for the finding', () => {
    const { p, reads } = first(answer(900))
    const other = paths(mkdtempSync(join(tmpdir(), 'scrum-counters-other-')))
    // Past the stretched wait, another team reads, and the copy now holds a high answer (the other counter).
    refreshSnapshot(other, base, at(base.refreshSeconds * 4 + 10), sourceOf(reading(4900), reads, answer(4900)))
    assert.equal(reads.count, 2)
    const taken = at(base.refreshSeconds * 4 + 20)
    refreshSnapshot(p, base, taken, sourceOf(reading(4900), reads))
    const record = readCostRecord(p.graphqlCost)
    assert.deepEqual([record?.via, record?.cost?.remaining, record?.low?.remaining], ['shared', 4900, 900])
    const [finding] = lintGraphqlAllowance(record, taken)
    assert.equal(finding?.rule, 'B-GRAPHQL-LOW')
    assert.match(finding?.message ?? '', /^Only 900 of 5000 GraphQL points are left this hour \(they reset at \d\d:\d\d UTC, the lowest answer of a board read this hour\)/)
    // A second refresh on the same copy replaces `cost` again, and the low answer is still there.
    refreshSnapshot(p, base, at(base.refreshSeconds * 4 + 30), sourceOf(reading(4900), reads))
    assert.equal(readCostRecord(p.graphqlCost)?.low?.remaining, 900)
    // The next refresh of that team is held back by it, as it would have been before it took the copy.
    refreshSnapshot(p, base, at(base.refreshSeconds * 5 + 40), sourceOf(reading(4900), reads))
    assert.equal(reads.count, 2)
  })

  it('forgets the low answer once its hour is over', () => {
    const { p } = first(answer(900))
    const record = readCostRecord(p.graphqlCost)
    assert.equal(record?.low?.remaining, 900)
    refreshSnapshot(p, base, at(1900), sourceOf(reading(4900), { count: 0 }, answer(4950, at(5400).toISOString())))
    assert.equal(readCostRecord(p.graphqlCost)?.low?.remaining, 4950)
  })

  it('does not hold for an answer of an hour that is over', () => {
    const { p, reads } = first(answer(100, at(60).toISOString()))
    refreshSnapshot(p, base, at(base.refreshSeconds + 70), sourceOf(reading(4800), reads, answer(4890)))
    assert.equal(reads.count, 2)
  })

  it('keeps `rate_limit`\'s reading in the record of the refresh, for the finding', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-counters-team-')))
    process.env.SCRUM_SHARED_DIR = shared
    refreshSnapshot(p, base, NOW, sourceOf(reading(4321), { count: 0 }, answer(4900)))
    assert.deepEqual(readCostRecord(p.graphqlCost)?.rest, reading(4321))
    assert.deepEqual(loadSnapshot(p)?.items.length, 1)
  })

  it('is asked of `rate_limit` once for a refresh, and nothing is recorded when it cannot be asked', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-counters-team-')))
    process.env.SCRUM_SHARED_DIR = shared
    let asked = 0
    const source = sourceOf(null, { count: 0 }, answer(4900))
    refreshSnapshot(p, base, NOW, { ...source, shared: { ...(source.shared as NonNullable<BoardSource['shared']>), allowance: () => (asked += 1, null) } })
    assert.equal(asked, 1)
    assert.equal(readCostRecord(p.graphqlCost)?.rest, undefined)
  })
})

describe('the warning that the allowance is low, by the lower counter', () => {
  const record = (cost: GraphqlCost | undefined, rest?: GraphqlAllowance): CostRecord => ({ at: NOW.toISOString(), via: 'fetched', boardAt: NOW.toISOString(), ...(cost === undefined ? {} : { cost }), ...(rest === undefined ? {} : { rest }) })

  it('is raised when the board read\'s answer is the low counter, in its own words, as before', () => {
    const [finding] = lintGraphqlAllowance(record(answer(812), reading(4900)), NOW)
    assert.equal(finding?.rule, 'B-GRAPHQL-LOW')
    assert.match(finding?.message ?? '', /^Only 812 of 5000 GraphQL points are left this hour \(they reset at \d\d:\d\d UTC, as of the board read at 06:00 UTC\)/)
    assert.equal(finding?.key, `B-GRAPHQL-LOW:github:${RESET_A}`)
  })

  it('is raised when `rate_limit` is the low counter, though the board read\'s answer says plenty is left, and says where it is from', () => {
    const [finding] = lintGraphqlAllowance(record(answer(4900), reading(640)), NOW)
    assert.equal(finding?.rule, 'B-GRAPHQL-LOW')
    assert.match(finding?.message ?? '', /^Only 640 of 5000 GraphQL points are left this hour \(they reset at \d\d:\d\d UTC, from rate_limit, as of the refresh at 06:00 UTC\)/)
    assert.equal(finding?.key, `B-GRAPHQL-LOW:github:${RESET_B}`)
  })

  it('is raised from the lowest answer of the hour when this one and `rate_limit` are high', () => {
    const [finding] = lintGraphqlAllowance({ ...record(answer(4900), reading(4800)), low: reading(700, RESET_A) }, NOW)
    assert.match(finding?.message ?? '', /^Only 700 of 5000 GraphQL points are left this hour \(they reset at \d\d:\d\d UTC, the lowest answer of a board read this hour\)/)
    assert.equal(finding?.key, `B-GRAPHQL-LOW:github:${RESET_A}`)
  })

  it('is raised from `rate_limit` alone when the answer did not say, and not while both are above a fifth', () => {
    assert.equal(lintGraphqlAllowance(record(undefined, reading(500)), NOW).length, 1)
    assert.deepEqual(lintGraphqlAllowance(record(answer(1000), reading(1200)), NOW), [])
    assert.equal(lintGraphqlAllowance(record(answer(1000), reading(999)), NOW).length, 1)
  })

  it('leaves out a reading of an hour that is over, and a record an hour old', () => {
    assert.deepEqual(lintGraphqlAllowance(record(answer(4900), reading(10)), at(2700)), [])
    assert.deepEqual(lintGraphqlAllowance(record(answer(4900), reading(10, at(-1).toISOString())), NOW), [])
    assert.deepEqual(lintGraphqlAllowance(record(answer(10), undefined), at(3700)), [])
    assert.deepEqual(lintGraphqlAllowance(null, NOW), [])
  })
})
