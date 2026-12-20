import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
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

/** What a refresh left unread of the blockers: when, why, how many issues stand on an earlier read, and how many were never read. */
export type BlockedByUnread = { readonly at: string; readonly why: 'low-allowance' | 'failed'; readonly detail?: string; readonly old: number; readonly never: number }

export type BlockedByRead = { readonly snapshot: Snapshot; readonly unread: BlockedByUnread | null }

/**
 * Puts what blocks each open issue of the board copy (its open "blocked by" issues) into the copy. An earlier read of an issue stands for `BLOCKED_BY_FRESH_SECONDS`;
 * after that the tracker is asked again, unless it cannot be asked (too few points are left, or the read fails). Then the earlier read stays, old, and `unread` says
 * how many issues stand on one and how many were never read; an issue that was never read is judged by the board's reason alone, as before. A tracker that cannot
 * say what blocks an issue leaves the copy as it is. `unread` is null when nothing was left unread.
 */
export function withBlockedBy(snapshot: Snapshot, previous: Snapshot | null, config: Config, source: BoardSource, now: Date): BlockedByRead {
  const relations = source.relations
  if (relations === undefined) return { snapshot, unread: null }
  const before = new Map((previous?.items ?? []).map((item) => [label(item), item]))
  const items = snapshot.items.map((item) => (isBlockerRead(item, config) ? carried(item, before) : item))
  const stale = items.filter((item) => isBlockerRead(item, config) && !isFresh(item, now))
  const asked = stale.length === 0 ? ({ kind: 'none' } as const) : !isAllowed(source) ? ({ kind: 'low-allowance' } as const) : attempt(relations, stale)
  if (asked.kind !== 'read') {
    const unread = asked.kind === 'none' ? null : { at: now.toISOString(), why: asked.kind, ...('detail' in asked ? { detail: asked.detail } : {}), old: stale.filter((item) => item.blockedBy !== undefined).length, never: stale.filter((item) => item.blockedBy === undefined).length }
    return { snapshot: { ...snapshot, items }, unread }
  }
  const merged = items.map((item) => {
    const found = asked.found.get(label(item))
    return found === undefined ? item : { ...item, blockedBy: found, blockedByAt: now.toISOString() }
  })
  return { snapshot: { ...snapshot, items: merged }, unread: null }
}

type Attempt = { readonly kind: 'read'; readonly found: ReadonlyMap<string, readonly string[]> } | { readonly kind: 'failed'; readonly detail: string }

function attempt(relations: NonNullable<BoardSource['relations']>, stale: readonly BoardItem[]): Attempt {
  try {
    return { kind: 'read', found: new Map([...relations(stale)].map(([ref, found]) => [ref, found.blockedBy] as const)) }
  } catch (error) {
    return { kind: 'failed', detail: (error instanceof Error ? error.message : String(error)).slice(0, 200) }
  }
}

const WHY = { 'low-allowance': 'too few of the hour\'s points were left', failed: 'the read failed' } as const

/** The line for errors.log when the blockers were left unread. */
export const unreadLine = (unread: BlockedByUnread): string => `the blockers of open issues were not read (${WHY[unread.why]}${unread.detail === undefined ? '' : `: ${unread.detail}`}): ${unread.old} issue(s) stand on an earlier read, ${unread.never} were never read`

/**
 * B-BLOCKED-BY-UNREAD: the last refresh did not read what blocks the open issues, so an issue another one blocks may be handed out. It says how many issues stand on
 * an earlier read and how many were never read. It goes when a refresh reads them.
 */
export function lintBlockedByUnread(unread: BlockedByUnread | null): readonly Finding[] {
  if (unread === null) return []
  return [
    makeFinding({
      rule: 'B-BLOCKED-BY-UNREAD',
      subject: 'blockers',
      severity: 'medium',
      message: `The blockers of open issues were not read at ${unread.at.slice(0, 16)}Z (${WHY[unread.why]}): ${unread.old} issue${unread.old === 1 ? ' stands' : 's stand'} on an earlier read and ${unread.never} ${unread.never === 1 ? 'was' : 'were'} never read, so work that an open issue blocks may be handed out`,
      fix: 'Wait for the tracker\'s points to come back (the next refresh reads them again), or see errors.log for why the read failed',
    }),
  ]
}
