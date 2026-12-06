import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { routeTicket } from './epics.ts'
import type { TicketDeps } from './launch.ts'
import { resolveTicket } from './resolve.ts'
import { startTicket } from './start.ts'

/**
 * `scrum ticket start`, where each Epic has a team: the ticket is started by the team of its parent Epic, which is asked to run the same command (and which then
 * checks the ticket and its own sessions). Without `launch.ticket.epics`, or when this run was asked for by another team, the team that was asked starts it.
 */
export function startRouted(config: Config, ports: Ports, deps: TicketDeps, text: string, isDryRun: boolean): string {
  const ticket = config.launch?.ticket
  if (ticket?.epics === undefined || deps.isRouted === true) return startTicket(config, ports, deps, text, isDryRun)
  const found = resolveTicket(config, ticket, text)
  if ('problem' in found) return found.problem
  const route = routeTicket(ports, ticket.epics, found.ref, found.repo)
  if ('problem' in route) return route.problem
  if (route.where === 'here') return startTicket(config, ports, deps, text, isDryRun)
  const result = ports.teams.run(route.stateDir, ['ticket', 'start', text, ...(isDryRun ? ['--dry-run'] : []), ...(deps.starter === undefined ? [] : ['--as', deps.starter]), '--routed'])
  if (!result.isOk) return `${found.name}: not started: the team of ${route.epic} could not be asked: ${result.output.slice(0, 300)}`
  return `${found.name}: asked the team of ${route.epic}; it says:\n${result.output}`
}
