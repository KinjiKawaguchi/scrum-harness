import { effectivePriority, itemsByRef, priorityRank } from '../board/priority.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { dispatchOf, type Config } from '../config.ts'
import { compareOrder, hasSkipLabel, isOpenIssue, isReleaseIssue } from '../dispatch/choose.ts'
import type { TicketConfig } from './config.ts'
import { resolveTicket, type Resolved } from './resolve.ts'
import type { TicketSession } from './sessions.ts'

/** A ticket that is ready for a session: the board item, and where its session would be. */
export type ReadyTicket = { readonly item: BoardItem; readonly found: Resolved }

/**
 * The tickets a team may start sessions for, in the order they are started: the board's Status `next` (what the team's configuration calls ready), open,
 * not blocked, not assigned to anyone but the member the item is taken for, of a repository of the team that has a clone, and with no session yet. Ordered
 * by the effective priority (highest first; an item with none after `low`, or left out when `dispatch.unprioritized` is `skip`; `deferred` is never started),
 * then the board's order field, then the number. Pure: it reads nothing but what it is given.
 */
export function readyTickets(snapshot: Snapshot, config: Config, ticket: TicketConfig, takenFor: string, sessions: readonly TicketSession[], windows: readonly string[]): readonly ReadyTicket[] {
  const itemOf = itemsByRef(snapshot.items)
  const unprioritized = dispatchOf(config).unprioritized
  const ready = snapshot.items.flatMap((item) => {
    if (!isOpenIssue(item, config) || item.status !== config.statuses.next || item.reason !== config.reasonNone) return []
    if (hasSkipLabel(item, config) || isReleaseIssue(item)) return []
    if ((item.assignee ?? '') !== '' && item.assignee !== takenFor) return []
    const priority = effectivePriority(item, itemOf)
    if (priority === 'deferred' || (priority === null && unprioritized === 'skip')) return []
    const found = resolveTicket(config, ticket, `${item.repo}#${item.number}`)
    if ('problem' in found) return []
    if (sessions.some((one) => one.name === found.name) || windows.includes(found.name)) return []
    return [{ item, found, rank: priorityRank(priority) }]
  })
  return ready.toSorted((a, b) => a.rank - b.rank || compareOrder(a.item.order, b.item.order) || (a.item.number ?? 0) - (b.item.number ?? 0)).map(({ item, found }) => ({ item, found }))
}
