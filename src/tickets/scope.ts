import { itemsByRef, parentChain } from '../board/priority.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { shortRepo } from '../config.ts'
import type { TicketConfig } from './config.ts'
import { label } from '../board/rules.ts'
import type { Config } from '../config.ts'
import { epicKey, epicsOfOtherTeams, isTeamOfOneEpic, teamsSharingEpic } from './epic-sharing.ts'
import { itemsHeldBySession } from './rules.ts'
import type { TicketSession } from './sessions.ts'

/** Whether the item is the Epic the team was made for (`launch.ticket.epic`, `owner/name#number`; the board may name the repository with or without its owner). */
export function isTeamEpic(item: BoardItem, epic: string | undefined): boolean {
  const match = epic === undefined ? null : /^([^/]+)\/([^#]+)#(\d+)$/.exec(epic)
  if (match === null) return false
  const [, owner = '', name = '', number = ''] = match
  return item.number === Number(number) && (item.repo.toLowerCase() === `${owner}/${name}`.toLowerCase() || shortRepo(item.repo).toLowerCase() === name.toLowerCase())
}

/** Whether the item is a child of the Epic the team was made for, however many levels below it. */
function isUnderTeamEpic(item: BoardItem, epic: string | undefined, itemOf: (ref: string) => BoardItem | undefined): boolean {
  return parentChain(item, itemOf).some((parent) => isTeamEpic(parent, epic))
}

/**
 * Whether a ticket start of the team may take the item by the team's Epic: always, unless the team was made for one Epic (`launch.ticket.epic`, with no `epics` to route by),
 * and then only a child of that Epic, at any level below it. This is the one place that says it; the ticket start and the count of work that waits for members both ask it.
 */
export function isInTeamEpicScope(item: BoardItem, ticket: TicketConfig, itemOf: (ref: string) => BoardItem | undefined): boolean {
  return !isTeamOfOneEpic(ticket) || isUnderTeamEpic(item, ticket.epic, itemOf)
}

/** Which issues the team's tickets could take: whether the item counts, given the board's items by reference. */
export type TicketScope = (item: BoardItem, itemOf: ReturnType<typeof itemsByRef>) => boolean

/** The scope of a team that does not start tickets by an Epic: every issue. */
export const EVERY_ISSUE: TicketScope = () => true

/**
 * The scope of the team's ticket start, for the count of work that waits for members (T-NEEDS-MEMBERS): every issue for a team that is not made for one Epic; the children of
 * its Epic for one that is; and none while another team on this machine names the same Epic (M-TICKET-EPIC-SHARED), since neither team starts a ticket of it, so work
 * of that Epic is not work a member of either could be handed, and the high finding stands for it. Without the team's state directory the sharing cannot be seen.
 */
export function ticketScope(ticket: TicketConfig | undefined, stateDir: string | undefined): TicketScope {
  if (ticket === undefined || !isTeamOfOneEpic(ticket)) return EVERY_ISSUE
  if (stateDir !== undefined && teamsSharingEpic(stateDir, ticket.epic).length > 0) return () => false
  return (item, itemOf) => isInTeamEpicScope(item, ticket, itemOf)
}

/** Whether the item is a child, at any level, of the Epic (`name#number` in any case, with or without the owner), whichever team names it. */
function isUnderEpic(item: BoardItem, epic: string, itemOf: (ref: string) => BoardItem | undefined): boolean {
  const key = epicKey(epic)
  return key !== null && parentChain(item, itemOf).some((parent) => `${shortRepo(parent.repo).toLowerCase()}#${parent.number}` === key)
}

/**
 * The work a member of this team could be handed, for T-READY-WAITS and the check of a T-IDLE acknowledgement: what the team's tickets could take (`ticketScope`), and not
 * an item that a running session of the team works on, nor one under the Epic of another team on this machine, whose ticket worker starts it. Without the state
 * directory the other teams cannot be seen.
 */
export function workScope(config: Config, stateDir: string | undefined, sessions: readonly TicketSession[], snapshot: Snapshot | null): TicketScope {
  const own = ticketScope(config.launch?.ticket, stateDir)
  const held = itemsHeldBySession(sessions, snapshot)
  const others = stateDir === undefined ? [] : epicsOfOtherTeams(stateDir)
  return (item, itemOf) => own(item, itemOf) && !held.has(label(item)) && !others.some((epic) => isUnderEpic(item, epic, itemOf))
}
