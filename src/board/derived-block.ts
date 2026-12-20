import { runtimeOf } from '../agency-runtime/config.ts'
import type { Config } from '../config.ts'
import { isOpen } from '../requests/model.ts'
import type { OwnerRequest } from '../requests/types.ts'
import { label } from './rules.ts'
import type { BoardItem, Snapshot } from './types.ts'

/**
 * Whether an issue can be worked on is read from the facts the harness holds, and not only from the reason a person typed on the board:
 *
 *  - an open issue that blocks it (GitHub's "blocked by") stops it until that issue closes;
 *  - an unanswered request that names it in `blocks` stops it until the request is answered;
 *  - a reason on the board stays as it is (it may name a wait neither of those can: something outside), and is shown as the board's own.
 *
 * Nothing is written to the board. The reason of an item with none on the board is the one that stands for what stops it, worked out each time the board copy is read,
 * so a block lifts on its own when its cause is gone, and a reason a person set is never taken for one the harness set. When the blockers of an issue were never
 * read, the issue is held back (it is not taken for ready); when they were read before and cannot be now, the earlier read stands and says it is old.
 */

/** The reason the board has for an issue that waits for another; the configuration may name it (`runtime.blockedReasons.waitingOnPrevious`). */
export const WAITING_ON_PREVIOUS = 'Waiting on previous'

/** How long a read of the blockers of an issue stands before the next read asks again, in seconds. */
export const BLOCKED_BY_FRESH_SECONDS = 300

/** The statuses of an issue that is worked on or waits to be: the ones whose blockers are read. */
export function isBlockerRead(item: BoardItem, config: Config): boolean {
  const open = item.kind === 'issue' && item.state === 'OPEN' && item.number !== null
  return open && [config.statuses.backlog, config.statuses.next, config.statuses.doing].includes(item.status ?? '')
}

const isEmptyReason = (item: BoardItem, config: Config): boolean => item.reason === null || item.reason === '' || item.reason === config.reasonNone

/** The requests that stop work: open and not yet answered (the owner's answer moves a request to the team). */
export const isUnanswered = (request: OwnerRequest): boolean => isOpen(request) && request.waiting === 'owner'

/** The ids of the unanswered requests that name `item` in `blocks`. */
function requestsBlocking(item: BoardItem, requests: readonly OwnerRequest[]): readonly string[] {
  const named = label(item)
  return requests.filter((request) => isUnanswered(request) && request.blocks.includes(named)).map((request) => request.id)
}

/** The issues of `blockedBy` that still stop `item`: one the board copy knows as closed is done, whatever the last read of the tracker said. */
function openBlockers(item: BoardItem, snapshot: Snapshot): readonly string[] {
  const closed = new Set(snapshot.items.filter((one) => one.kind === 'issue' && one.state !== null && one.state !== 'OPEN').map(label))
  return (item.blockedBy ?? []).filter((ref) => !closed.has(ref))
}

const isOlder = (readAt: string | undefined, snapshot: Snapshot): boolean => readAt === undefined || Date.parse(readAt) < Date.parse(snapshot.fetchedAt) - BLOCKED_BY_FRESH_SECONDS * 1000

function derivedOf(item: BoardItem, snapshot: Snapshot, requests: readonly OwnerRequest[], config: Config): BoardItem {
  if (!isBlockerRead(item, config) || !isEmptyReason(item, config)) return item
  const issues = openBlockers(item, snapshot)
  const asked = requestsBlocking(item, requests)
  const isUnread = snapshot.blockedByRead === true && item.blockedBy === undefined
  const by = [...issues, ...asked]
  if (by.length === 0 && !isUnread) return item
  const waiting = runtimeOf(config).blockedReasons?.waitingOnPrevious ?? WAITING_ON_PREVIOUS
  const reason = issues.length > 0 || isUnread ? waiting : config.reasonJudge
  const since = (item.since ?? snapshot.fetchedAt).slice(0, 10)
  const derived = { by, isStale: issues.length > 0 && isOlder(item.blockedByAt, snapshot), isUnread, boardReason: item.reason, boardSince: item.since }
  return { ...item, reason, since, derived }
}

/** The board copy with the reason that stands for what stops each issue; the same copy when nothing does. */
export function withDerivedBlocks(snapshot: Snapshot, requests: readonly OwnerRequest[], config: Config): Snapshot {
  const items = snapshot.items.map((item) => derivedOf(item, snapshot, requests, config))
  return items.some((item, index) => item !== snapshot.items[index]) ? { ...snapshot, items } : snapshot
}

/** The board copy as the board holds it: the reasons that stood for derived blocks are put back, so that one is never saved as a reason a person wrote. */
export function withoutDerivedBlocks(snapshot: Snapshot): Snapshot {
  if (!snapshot.items.some((item) => item.derived !== undefined)) return snapshot
  const items = snapshot.items.map((item): BoardItem => {
    if (item.derived === undefined) return item
    const { derived, ...rest } = item
    return { ...rest, reason: derived.boardReason, since: derived.boardSince }
  })
  return { ...snapshot, items }
}

/** What stops an item, for a line that names it: the issues and requests, with a word for a read that is old or was never made; null when the board's own reason stands alone. */
export function blockedByText(item: BoardItem): string | null {
  if (item.derived === undefined) return null
  const parts = item.derived.by.length > 0 ? item.derived.by.join(', ') : 'its blockers were not read yet'
  return item.derived.isStale ? `${parts} (as of ${item.blockedByAt?.slice(0, 16) ?? 'an earlier read'})` : parts
}
