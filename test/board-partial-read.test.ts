import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GithubLimited } from '../src/adapters/github/limit-guard.ts'
import { FULL_READ_MINUTES, canTakeFinished, partialFilters } from '../src/adapters/github/partial-read.ts'
import { readWholeBoard } from '../src/adapters/github/project-board.ts'
import { obtainBoard } from '../src/board/shared.ts'
import type { BoardSource, EarlierRead, WholeBoard } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { config, issue, NOW } from './helpers.ts'

const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
const RESET = '2026-10-08T06:38:00.000Z'

type Node = { readonly id: string; readonly number: number; readonly status: string }
const node = (number: number, status: string): Node => ({ id: `PVTI_${number}`, number, status })
const rawNode = (one: Node) => ({ id: one.id, type: 'ISSUE', status: { name: one.status }, content: { number: one.number, title: `issue ${one.number}`, state: one.status === 'Done' ? 'CLOSED' : 'OPEN', author: { login: 'owner' }, repository: { nameWithOwner: 'example-org/app' } } })
const pages = (nodes: readonly Node[], cost: number, remaining: number): string =>
  JSON.stringify([{ data: { rateLimit: { cost, remaining, limit: 5000, resetAt: RESET }, node: { items: { totalCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: nodes.map(rawNode) } } } }])

/** A gh that answers the board query by its filter: `all` for none, `open` for the filter of what is not finished, `recent` for the finished ones touched lately. */
function tracker(answers: { all?: readonly Node[]; open?: readonly Node[]; recent?: readonly Node[]; refuse?: boolean; limited?: boolean }) {
  const calls: { filter: string | null }[] = []
  const run = (args: readonly string[]): string => {
    if (args[0] === 'issue' || args[0] === 'pr') return '[]'
    const filter = args.find((arg) => arg.startsWith('filter='))?.slice('filter='.length) ?? null
    calls.push({ filter })
    if (answers.limited === true && filter !== null) throw new GithubLimited(new Date(NOW.getTime() + 600_000), 'the hour\'s GraphQL points are used up')
    if (answers.refuse === true && filter !== null) throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: Field \'items\' doesn\'t accept argument \'query\'' })
    if (filter === null) return pages(answers.all ?? [], 20, 4000)
    return filter.startsWith('-') ? pages(answers.open ?? [], 3, 3990) : pages(answers.recent ?? [], 1, 3989)
  }
  return { run, calls }
}

const earlierRead = (items: readonly Node[], minutesAgo: number, fullMinutesAgo: number = minutesAgo): EarlierRead => ({
  fetchedAt: at(-minutesAgo).toISOString(),
  board: { items: items.map((one) => issue(one.number, { itemId: one.id, status: one.status })), openIssues: [], fullReadAt: at(-fullMinutesAgo).toISOString() },
})

const OLD_DONE = [node(1, 'Done'), node(2, 'Done'), node(3, 'Done')]

describe('reading the board when there is a copy of it', () => {
  it('reads every item when there is no copy', () => {
    const { run, calls } = tracker({ all: [node(1, 'Done'), node(4, 'Next')] })
    const whole = readWholeBoard(run, config, NOW)
    assert.deepEqual(calls.map((call) => call.filter), [null])
    assert.deepEqual(whole.items.map((item) => item.number), [1, 4])
    assert.equal(whole.fullReadAt, NOW.toISOString())
    assert.equal(whole.cost?.cost, 20)
  })

  it('reads what is not finished and what was touched lately, and keeps the other finished items of the copy', () => {
    const { run, calls } = tracker({ open: [node(4, 'Next'), node(5, 'In Progress')], recent: [node(6, 'Done')] })
    const whole = readWholeBoard(run, config, NOW, earlierRead([...OLD_DONE, node(4, 'Next')], 5))
    assert.deepEqual(calls.map((call) => call.filter), ['-status:"Done"', 'status:"Done" updated:>=2026-10-06'])
    assert.deepEqual(whole.items.map((item) => item.number ?? 0).toSorted((a, b) => a - b), [1, 2, 3, 4, 5, 6])
  })

  it('adds the cost of both reads, and keeps when every item was last read', () => {
    const { run } = tracker({ open: [node(4, 'Next')], recent: [] })
    const whole = readWholeBoard(run, config, NOW, earlierRead(OLD_DONE, 5, 40))
    assert.deepEqual(whole.cost, { cost: 4, remaining: 3989, limit: 5000, resetAt: RESET })
    assert.equal(whole.fullReadAt, at(-40).toISOString())
  })

  it('takes the read item over the copy\'s: a finished item that was reopened is not kept as finished, and one that was finished is not kept as open', () => {
    const { run } = tracker({ open: [node(2, 'Next'), node(4, 'Next')], recent: [node(5, 'Done')] })
    const whole = readWholeBoard(run, config, NOW, earlierRead([...OLD_DONE, node(5, 'In Progress')], 5))
    assert.deepEqual(whole.items.map((item) => [item.number, item.status]).toSorted((a, b) => (a[0] as number) - (b[0] as number)), [[1, 'Done'], [2, 'Next'], [3, 'Done'], [4, 'Next'], [5, 'Done']])
  })

  it('drops an item of the copy that is not finished and is not on the board any more', () => {
    const { run } = tracker({ open: [node(4, 'Next')], recent: [] })
    const whole = readWholeBoard(run, config, NOW, earlierRead([...OLD_DONE, node(4, 'Next'), node(9, 'In Progress')], 5))
    assert.deepEqual(whole.items.map((item) => item.number ?? 0).toSorted((a, b) => a - b), [1, 2, 3, 4])
  })

  it('accepts that nothing finished was touched lately', () => {
    const { run, calls } = tracker({ open: [node(4, 'Next')], recent: [] })
    const whole = readWholeBoard(run, config, NOW, earlierRead(OLD_DONE, 5))
    assert.equal(calls.length, 2)
    assert.equal(whole.items.length, 4)
  })

  it('reads every item once an hour, whatever the copy says', () => {
    const { run, calls } = tracker({ all: [node(1, 'Done'), node(4, 'Next')] })
    const whole = readWholeBoard(run, config, NOW, earlierRead(OLD_DONE, 5, FULL_READ_MINUTES))
    assert.deepEqual(calls.map((call) => call.filter), [null])
    assert.equal(whole.fullReadAt, NOW.toISOString())
    assert.equal(canTakeFinished(config, earlierRead(OLD_DONE, 5, FULL_READ_MINUTES - 1), NOW), true)
  })

  it('reads every item when the tracker does not take the filter, or says nothing is unfinished', () => {
    const refused = tracker({ refuse: true, all: [node(1, 'Done'), node(4, 'Next')] })
    assert.equal(readWholeBoard(refused.run, config, NOW, earlierRead(OLD_DONE, 5)).items.length, 2)
    assert.deepEqual(refused.calls.map((call) => call.filter), ['-status:"Done"', null])
    const empty = tracker({ open: [], recent: [], all: [node(1, 'Done'), node(4, 'Next')] })
    assert.equal(readWholeBoard(empty.run, config, NOW, earlierRead(OLD_DONE, 5)).items.length, 2)
    assert.deepEqual(empty.calls.map((call) => call.filter), ['-status:"Done"', null])
  })

  it('does not read again on its own when GitHub says the points are used up', () => {
    const { run, calls } = tracker({ limited: true, all: [node(1, 'Done')] })
    assert.throws(() => readWholeBoard(run, config, NOW, earlierRead(OLD_DONE, 5)), GithubLimited)
    assert.equal(calls.length, 1)
  })

  it('reads every item when the copy is empty, or the finished status cannot be put in a filter', () => {
    assert.equal(canTakeFinished(config, earlierRead([], 5), NOW), false)
    assert.equal(canTakeFinished({ ...config, statuses: { ...config.statuses, done: 'Do"ne' } }, earlierRead(OLD_DONE, 5), NOW), false)
    assert.equal(canTakeFinished({ ...config, statuses: { ...config.statuses, done: '' } }, earlierRead(OLD_DONE, 5), NOW), false)
    assert.equal(canTakeFinished(config, undefined, NOW), false)
    assert.equal(canTakeFinished(config, { ...earlierRead(OLD_DONE, 5), board: { ...earlierRead(OLD_DONE, 5).board, fullReadAt: at(10).toISOString() } }, NOW), false)
  })

  it('names the finished status with its quotes, so a status of two words is one term, and reaches back two days before the copy', () => {
    const filters = partialFilters({ ...config, statuses: { ...config.statuses, done: 'Shipped it' } }, { ...earlierRead(OLD_DONE, 5), fetchedAt: '2026-10-08T00:30:00.000Z' })
    assert.deepEqual(filters, { open: '-status:"Shipped it"', finished: 'status:"Shipped it" updated:>=2026-10-06' })
  })
})

describe('the shared copy and the read after it', () => {
  let directory: string
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'scrum-partial-')) })

  it('hands the copy there is to the read, and a read with none gets none', () => {
    const seen: (EarlierRead | undefined)[] = []
    const source: BoardSource = {
      fetchSnapshot: () => { throw new Error('read on its own') },
      statusEvents: () => new Map(),
      shared: {
        key: 'k',
        readWhole: (now, earlier): WholeBoard => (seen.push(earlier), { items: [issue(1)], openIssues: [], fullReadAt: now.toISOString() }),
        scope: (whole, now) => ({ fetchedAt: now.toISOString(), items: whole.items, openIssues: [] }),
      },
    }
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-partial-team-')))
    obtainBoard(p, config, NOW, source, directory)
    obtainBoard(p, config, at(10), source, directory)
    assert.equal(seen[0], undefined)
    assert.equal(seen[1]?.fetchedAt, NOW.toISOString())
    assert.equal(seen[1]?.board.fullReadAt, NOW.toISOString())
  })
})
