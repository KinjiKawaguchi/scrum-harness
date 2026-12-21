import type { Config } from '../config.ts'
import { sharedTicketAgentOf } from './shared-agent.ts'

/**
 * The names of the team's ticket Workers: the member the team's tickets are taken for on the board (`launch.ticket.dispatch.as`), the members its areas name, and the agent all
 * ticket sessions share. They have no resident session, only the sessions made for tickets, so what they do is told by those sessions and not by a session of their own name.
 */
export function ticketWorkerNames(config: Config): ReadonlySet<string> {
  const ticket = config.launch?.ticket
  const areas = (ticket?.areas ?? []).flatMap((area) => (area.as === undefined ? [] : [area.as]))
  const shared = sharedTicketAgentOf(config)
  return new Set([...(ticket?.dispatch === undefined ? [] : [ticket.dispatch.as]), ...areas, ...(shared === undefined ? [] : [shared])])
}
