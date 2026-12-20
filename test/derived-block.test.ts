import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintBlockedByUnread, type BlockedByUnread } from '../src/board/blocked-by-read.ts'
import { withDerivedBlocks, withoutDerivedBlocks } from '../src/board/derived-block.ts'
import { lintBoard } from '../src/board/rules.ts'
import { isBlocked } from '../src/board/blocked.ts'
import { loadSnapshot, refreshSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem, Snapshot } from '../src/board/types.ts'
import { candidatesFor } from '../src/dispatch/choose.ts'
import type { ItemRelations } from '../src/ports/board.ts'
import type { BoardSource } from '../src/ports/index.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { writeRequest } from '../src/requests/store.ts'
import { paths, readJson, type Paths } from '../src/store.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

const request = (id: string, overrides: Partial<OwnerRequest> = {}): OwnerRequest => ({
  id,
  title: 'Which way?',
  context: '',
  kind: 'question',
  from: 'SWE1',
  createdAt: '2026-10-08T05:00:00.000Z',
  blocks: [],
  options: [],
  waiting: 'owner',
  messages: [],
  ...overrides,
})

const nextIssue = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { status: 'Next', ...overrides })

describe('what stops an issue, worked out from the facts and not typed on the board', () => {
  it('stops an issue that an unanswered request names in blocks, and lets it go once the request is answered', () => {
    const board = snapshot([nextIssue(12)])
    const waiting = withDerivedBlocks(board, [request('r-1', { blocks: ['app#12'] })], config)
    assert.equal(isBlocked(waiting.items[0] as BoardItem, config), true)
    assert.equal(waiting.items[0]?.reason, config.reasonJudge)
    assert.deepEqual(waiting.items[0]?.derived?.by, ['r-1'])
    const answered = withDerivedBlocks(board, [request('r-1', { blocks: ['app#12'], waiting: 'team' })], config)
    assert.equal(isBlocked(answered.items[0] as BoardItem, config), false)
    const closed = withDerivedBlocks(board, [request('r-1', { blocks: ['app#12'], closedAt: '2026-10-08T05:30:00.000Z' })], config)
    assert.equal(isBlocked(closed.items[0] as BoardItem, config), false)
  })

  it('stops an issue that an open issue blocks, and lets it go when that issue closes', () => {
    const blocked = nextIssue(12, { blockedBy: ['app#5'], blockedByAt: NOW.toISOString() })
    const open = withDerivedBlocks(snapshot([blocked, issue(5)]), [], config)
    assert.equal(isBlocked(open.items[0] as BoardItem, config), true)
    assert.deepEqual(open.items[0]?.derived?.by, ['app#5'])
    const closed = withDerivedBlocks(snapshot([blocked, issue(5, { state: 'CLOSED', status: 'Done' })]), [], config)
    assert.equal(isBlocked(closed.items[0] as BoardItem, config), false)
  })

  it('keeps the reason a person set, as the board has it, and does not take it for derived', () => {
    const hand = nextIssue(12, { reason: 'Waiting on previous', since: '2026-10-01', blockedBy: [] })
    const derived = withDerivedBlocks(snapshot([hand]), [request('r-1', { blocks: ['app#12'] })], config)
    assert.equal(derived.items[0], hand)
    assert.equal(derived.items[0]?.derived, undefined)
  })

  it('judges an issue whose blockers were never read by the board\'s reason alone, as before', () => {
    const board = snapshot([nextIssue(12)])
    const derived = withDerivedBlocks(board, [], config)
    assert.equal(derived.items[0]?.derived, undefined)
    assert.equal(isBlocked(derived.items[0] as BoardItem, config), false)
    assert.equal(candidatesFor(derived, 'SWE1', config).length, 1)
  })

  it('says an earlier read of the blockers is old when it is older than the last read of the board', () => {
    const old = nextIssue(12, { blockedBy: ['app#5'], blockedByAt: new Date(NOW.getTime() - 3_600_000).toISOString() })
    const derived = withDerivedBlocks(snapshot([old, issue(5)]), [], config)
    assert.equal(derived.items[0]?.derived?.isStale, true)
    assert.equal(isBlocked(derived.items[0] as BoardItem, config), true)
  })

  it('is never saved as a reason on the board, and the next read of the saved copy derives it again', () => {
    const derived = withDerivedBlocks(snapshot([nextIssue(12, { since: null })]), [request('r-1', { blocks: ['app#12'] })], config)
    const saved = withoutDerivedBlocks(derived)
    assert.equal(saved.items[0]?.reason, 'None')
    assert.equal(saved.items[0]?.derived, undefined)
    assert.equal(withoutDerivedBlocks(snapshot([nextIssue(1)])).items.length, 1)
  })

  it('leaves the rules about a reason a person set alone, and says by what a block in Next is held', () => {
    const derived = withDerivedBlocks(snapshot([nextIssue(12)]), [request('r-1', { blocks: ['app#12'] })], config)
    const rules = lintBoard(derived, config, NOW).map((finding) => finding.rule)
    assert.deepEqual(rules.filter((rule) => ['B-NEXT-BLOCKED', 'B-JUDGE-OWNER', 'B-SINCE-MISSING', 'B-BLOCK-STALE'].includes(rule)), ['B-NEXT-BLOCKED'])
    assert.match(lintBoard(derived, config, NOW).find((finding) => finding.rule === 'B-NEXT-BLOCKED')?.message ?? '', /by r-1/)
  })
})

describe('the board copy read from disk and refreshed from the tracker', () => {
  let p: Paths
  let relations: ReadonlyMap<string, ItemRelations>
  let failing: boolean
  let reads: number
  const board = (items: readonly BoardItem[], at: Date): Snapshot => ({ ...snapshot(items), fetchedAt: at.toISOString() })
  const source = (items: () => readonly BoardItem[]): BoardSource => ({
    fetchSnapshot: (now) => board(items(), now),
    statusEvents: () => new Map(),
    relations: () => {
      reads += 1
      if (failing) throw new Error('rate limited')
      return relations
    },
  })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-derived-block-')))
    mkdirSync(join(p.dir, 'cache'), { recursive: true })
    mkdirSync(join(p.dir, 'requests'), { recursive: true })
    writeFileSync(join(p.dir, 'config.json'), JSON.stringify(config))
    relations = new Map()
    failing = false
    reads = 0
  })

  it('is blocked while an open issue blocks it and not after that issue closes, with no hand edit', () => {
    let items: readonly BoardItem[] = [nextIssue(12), issue(5)]
    relations = new Map([['app#12', { labels: [], blockedBy: ['app#5'] }], ['app#5', { labels: [], blockedBy: [] }]])
    const first = refreshSnapshot(p, config, NOW, source(() => items))
    assert.equal(isBlocked(first?.items.find((item) => item.number === 12) as BoardItem, config), true)
    assert.equal(isBlocked(loadSnapshot(p)?.items.find((item) => item.number === 12) as BoardItem, config), true)
    items = [nextIssue(12), issue(5, { state: 'CLOSED', status: 'Done' })]
    const next = refreshSnapshot(p, config, new Date(NOW.getTime() + 60_000), source(() => items))
    assert.equal(isBlocked(next?.items.find((item) => item.number === 12) as BoardItem, config), false)
    assert.equal(isBlocked(loadSnapshot(p)?.items.find((item) => item.number === 12) as BoardItem, config), false)
    const raw = JSON.parse(readFileSync(p.snapshot, 'utf8')) as Snapshot
    assert.equal(raw.items.find((item) => item.number === 12)?.reason, 'None')
  })

  it('holds an issue back for a request until the request is answered', () => {
    relations = new Map([['app#12', { labels: [], blockedBy: [] }]])
    refreshSnapshot(p, config, NOW, source(() => [nextIssue(12)]))
    assert.equal(isBlocked(loadSnapshot(p)?.items[0] as BoardItem, config), false)
    writeRequest(p, request('r-20261220-000000-aaaa', { blocks: ['app#12'] }))
    assert.equal(isBlocked(loadSnapshot(p)?.items[0] as BoardItem, config), true)
    writeRequest(p, request('r-20261220-000000-aaaa', { blocks: ['app#12'], waiting: 'team' }))
    assert.equal(isBlocked(loadSnapshot(p)?.items[0] as BoardItem, config), false)
  })

  it('does not read the blockers again within the minutes an earlier read stands, and keeps the earlier read, old, when the tracker cannot be asked', () => {
    relations = new Map([['app#12', { labels: [], blockedBy: ['app#5'] }], ['app#5', { labels: [], blockedBy: [] }]])
    const items = [nextIssue(12), issue(5)]
    refreshSnapshot(p, config, NOW, source(() => items))
    refreshSnapshot(p, config, new Date(NOW.getTime() + 60_000), source(() => items))
    assert.equal(reads, 1)
    failing = true
    const later = new Date(NOW.getTime() + 3_600_000)
    const held = refreshSnapshot(p, config, later, source(() => items))
    assert.equal(reads, 2)
    const item = held?.items.find((one) => one.number === 12) as BoardItem
    assert.equal(isBlocked(item, config), true)
    assert.equal(item.derived?.isStale, true)
  })

  it('leaves an issue whose blockers could never be read as the board has it, and says so in errors.log and in a finding', () => {
    failing = true
    const first = refreshSnapshot(p, config, NOW, source(() => [nextIssue(12)]))
    assert.equal(isBlocked(first?.items[0] as BoardItem, config), false)
    assert.equal(candidatesFor(first as Snapshot, 'SWE1', config).length, 1)
    assert.match(readFileSync(p.errors, 'utf8'), /the blockers of open issues were not read \(the read failed: rate limited\): 0 issue\(s\) stand on an earlier read, 1 were never read/)
    const [finding] = lintBlockedByUnread(readJson<BlockedByUnread | null>(p.blockedByUnread, null))
    assert.equal(finding?.rule, 'B-BLOCKED-BY-UNREAD')
    assert.match(finding?.message ?? '', /0 issues stand on an earlier read and 1 was never read/)
  })

  it('does not stop the hand-over when the first refresh finds 7% of the hour\'s points, and says what it did not read until a refresh reads it', () => {
    let remaining = 7
    relations = new Map([['app#12', { labels: [], blockedBy: [] }]])
    const low: BoardSource = { ...source(() => [nextIssue(12)]), shared: { key: 'k', readWhole: () => ({ items: [], openIssues: [] }), scope: (whole) => ({ fetchedAt: NOW.toISOString(), ...whole }), allowance: () => ({ remaining, limit: 100, resetAt: NOW.toISOString() }) } }
    const first = refreshSnapshot(p, config, NOW, low)
    assert.equal(reads, 0)
    assert.equal(candidatesFor(first as Snapshot, 'SWE1', config).length, 1)
    assert.match(readFileSync(p.errors, 'utf8'), /too few of the hour's points were left\): 0 issue\(s\) stand on an earlier read, 1 were never read/)
    assert.equal(lintBlockedByUnread(readJson<BlockedByUnread | null>(p.blockedByUnread, null))[0]?.rule, 'B-BLOCKED-BY-UNREAD')
    remaining = 80
    refreshSnapshot(p, config, new Date(NOW.getTime() + 60_000), low)
    assert.equal(reads, 1)
    assert.deepEqual(lintBlockedByUnread(readJson<BlockedByUnread | null>(p.blockedByUnread, null)), [])
  })

  it('leaves a board whose tracker cannot say what blocks an issue as it is', () => {
    const first = refreshSnapshot(p, config, NOW, { fetchSnapshot: (now) => board([nextIssue(12)], now), statusEvents: () => new Map() })
    assert.equal(isBlocked(first?.items[0] as BoardItem, config), false)
    saveSnapshot(p, first as Snapshot)
  })
})
