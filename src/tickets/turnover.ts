import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { dispatchTicket } from './dispatch.ts'
import type { TicketDeps } from './launch.ts'
import { endTicketSessions } from './refresh.ts'
import { readTicketSessions, type TicketSession } from './sessions.ts'

/** How many sessions of `after` are handed over that were going in `before`: the hand-overs one end of the sessions made. */
export function newlyHandedOver(before: readonly TicketSession[], after: readonly TicketSession[]): number {
  const going = new Set(before.filter((one) => one.isHandedOver !== true).map((one) => one.name))
  return after.filter((one) => one.isHandedOver === true && going.has(one.name)).length
}

/**
 * The ticket sessions at a refresh: the ones that are over are ended, and then the dispatch starts the next tickets, one more for each session that handed its
 * pull request over in this refresh, so that the team does not run down while nobody starts tickets by hand. The lines to tell.
 */
export function turnOverTickets(config: Config, ports: Ports, deps: TicketDeps, snapshot: Snapshot | null, exists: (path: string) => boolean): readonly string[] {
  const path = deps.paths?.ticketSessions
  const before = path === undefined ? [] : readTicketSessions(path)
  const ended = endTicketSessions(config, ports, deps)
  if (snapshot === null) return ended
  const handedOver = path === undefined ? 0 : newlyHandedOver(before, readTicketSessions(path))
  return [...ended, ...dispatchTicket(config, ports, deps, snapshot, exists, handedOver)]
}
