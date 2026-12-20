import type { Config } from '../config.ts'
import type { BoardSource } from '../ports/index.ts'
import { BLOCKED_BY_FRESH_SECONDS, isBlockerRead } from './derived-block.ts'
import { label } from './rules.ts'
import type { BoardItem, Snapshot } from './types.ts'

/** Below this share of the hour's points the blockers are not asked for: the earlier read stands, and says it is old. */
const LOW_ALLOWANCE = 0.1

const isFresh = (item: BoardItem, now: Date): boolean => item.blockedByAt !== undefined && now.getTime() - Date.parse(item.blockedByAt) < BLOCKED_BY_FRESH_SECONDS * 1000

/** The earlier read of an item's blockers, taken into the new copy of the item when there is one. */
function carried(item: BoardItem, previous: ReadonlyMap<string, BoardItem>): BoardItem {
  const before = previous.get(label(item))
  return before?.blockedBy === undefined || before.blockedByAt === undefined ? item : { ...item, blockedBy: before.blockedBy, blockedByAt: before.blockedByAt }
}

function isAllowed(source: BoardSource): boolean {
  const allowance = source.shared?.allowance?.() ?? null
  return allowance === null || allowance.remaining >= allowance.limit * LOW_ALLOWANCE
}

/**
 * Puts what blocks each open issue of the board copy (its open "blocked by" issues) into the copy. An earlier read of an issue stands for `BLOCKED_BY_FRESH_SECONDS`;
 * after that the tracker is asked again, unless it cannot be asked (too few points are left, or the read fails), when the earlier read stays, old, and the issues that
 * were never read stay unread: they are held back and not taken for ready (board/derived-block.ts). A tracker that cannot say what blocks an issue leaves the copy as it is.
 * `fail` is told of a read that failed.
 */
export function withBlockedBy(snapshot: Snapshot, previous: Snapshot | null, config: Config, source: BoardSource, now: Date, fail: (error: unknown) => void): Snapshot {
  const relations = source.relations
  if (relations === undefined) return snapshot
  const before = new Map((previous?.items ?? []).map((item) => [label(item), item]))
  const items = snapshot.items.map((item) => (isBlockerRead(item, config) ? carried(item, before) : item))
  const stale = items.filter((item) => isBlockerRead(item, config) && !isFresh(item, now))
  const read = (() => {
    if (stale.length === 0 || !isAllowed(source)) return new Map<string, readonly string[]>()
    try {
      return new Map([...relations(stale)].map(([ref, found]) => [ref, found.blockedBy] as const))
    } catch (error) {
      fail(error)
      return new Map<string, readonly string[]>()
    }
  })()
  const merged = items.map((item) => {
    const found = read.get(label(item))
    return found === undefined ? item : { ...item, blockedBy: found, blockedByAt: now.toISOString() }
  })
  return { ...snapshot, items: merged, blockedByRead: true }
}
