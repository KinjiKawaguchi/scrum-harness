import { isEpic } from '../board/rules.ts'
import { effectivePriority, itemsByRef, parentChain, priorityRank } from '../board/priority.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { shortRepo, type Config } from '../config.ts'
import { compareOrder, hasSkipLabel, isHeldByPriority, isOpenIssue, isReleaseIssue } from '../dispatch/choose.ts'
import type { TicketConfig } from './config.ts'
import { resolveTicket, type Resolved } from './resolve.ts'
import { isTeamOfOneEpic } from './epic-sharing.ts'
import type { TicketSession } from './sessions.ts'

/** A ticket that is ready for a session: the board item, where its session would be, and the member the item is taken for. */
export type ReadyTicket = { readonly item: BoardItem; readonly found: Resolved; readonly as: string }

/** Whether the item is the Epic the team was made for (`launch.ticket.epic`, `owner/name#number`; the board may name the repository with or without its owner). */
function isTeamEpic(item: BoardItem, epic: string | undefined): boolean {
  const match = epic === undefined ? null : /^([^/]+)\/([^#]+)#(\d+)$/.exec(epic)
  if (match === null) return false
  const [, owner = '', name = '', number = ''] = match
  return item.number === Number(number) && (item.repo.toLowerCase() === `${owner}/${name}`.toLowerCase() || shortRepo(item.repo).toLowerCase() === name.toLowerCase())
}

/** Whether the item is a child of the Epic the team was made for, however many levels below it. */
function isUnderTeamEpic(item: BoardItem, epic: string | undefined, itemOf: (ref: string) => BoardItem | undefined): boolean {
  return parentChain(item, itemOf).some((parent) => isTeamEpic(parent, epic))
}

/** Whether the item is at a stage a ticket can be started from: Next, or Backlog (whether it is ready is read from facts, as for the hand-over to a member; the stage only orders). */
const isReadyStage = (item: BoardItem, config: Config): boolean => item.status === config.statuses.next || item.status === config.statuses.backlog

/**
 * The tickets a team may start sessions for, in the order they are started: the board's Status `next` or `backlog` (an unassigned one in Backlog needs a priority), open,
 * not blocked, not an Epic (one with sub-issues, one that another item names as its parent, or the Epic the team was made for), not assigned to anyone but the member the item is taken for
 * (`takenFor` of the item: the member its area names), of a repository of the team that has a clone, and with no session yet. A team made for one Epic (`launch.ticket.epic`, with no
 * `epics` to route by) starts only the children of that Epic, at any level below it, whatever their stage. Ordered
 * by the effective priority (highest first; an item with none after `low`, or left out when `dispatch.unprioritized` is `skip`; `deferred` is never started),
 * then the board's order field, then the number; Next comes before Backlog. Pure: it reads nothing but what it is given.
 */
export function readyTickets(snapshot: Snapshot, config: Config, ticket: TicketConfig, takenFor: (item: BoardItem) => string, sessions: readonly TicketSession[], windows: readonly string[]): readonly ReadyTicket[] {
  const itemOf = itemsByRef(snapshot.items)
  const ready = snapshot.items.flatMap((item) => {
    if (!isOpenIssue(item, config) || !isReadyStage(item, config) || item.reason !== config.reasonNone) return []
    if (hasSkipLabel(item, config) || isReleaseIssue(item)) return []
    if (isEpic(item, snapshot.items) || isTeamEpic(item, ticket.epic)) return []
    if (isTeamOfOneEpic(ticket) && !isUnderTeamEpic(item, ticket.epic, itemOf)) return []
    const as = takenFor(item)
    if ((item.assignee ?? '') !== '' && item.assignee !== as) return []
    const priority = effectivePriority(item, itemOf)
    if (isHeldByPriority(priority, item.status === config.statuses.backlog && (item.assignee ?? '') === '', config)) return []
    const found = resolveTicket(config, ticket, `${item.repo}#${item.number}`, sessions)
    if ('problem' in found) return []
    if (sessions.some((one) => one.name === found.name) || windows.includes(found.name)) return []
    return [{ item, found, as, stage: item.status === config.statuses.next ? 0 : 1, rank: priorityRank(priority) }]
  })
  return ready.toSorted((a, b) => a.stage - b.stage || a.rank - b.rank || compareOrder(a.item.order, b.item.order) || (a.item.number ?? 0) - (b.item.number ?? 0)).map(({ item, found, as }) => ({ item, found, as }))
}
