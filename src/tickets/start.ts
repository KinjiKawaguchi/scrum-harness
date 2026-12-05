import { hostname } from 'node:os'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { launchSession, type TicketDeps } from './launch.ts'
import { labelOf } from './ref.ts'
import { resolveTicket } from './resolve.ts'
import { readTicketSessions } from './sessions.ts'
import { baseOf, runsOn } from './ticket-lines.ts'

/** The name of this machine, as a ticket's `Runs on:` line is compared with it. */
export const localMachine = (): string => hostname().split('.')[0] ?? ''

/**
 * `scrum ticket start <repo>#<n> [--dry-run]`: a session for the ticket, named after it, in a new worktree on the ticket's branch from the base it names,
 * whose first message is the ticket. Refused, with the reason, when the team has no ticket sessions, the ticket is not one of the team's or is closed, the
 * session exists or the most there may be run, the ticket must run on another machine, or no funding source is under its threshold.
 */
export function startTicket(config: Config, ports: Ports, deps: TicketDeps, text: string, isDryRun: boolean): string {
  const ticket = config.launch?.ticket
  const launch = config.launch
  if (launch === undefined || ticket === undefined || deps.paths === undefined) return 'the team has no launch.ticket in its configuration, so it makes no ticket sessions'
  const found = resolveTicket(config, ticket, text)
  if ('problem' in found) return found.problem
  const { ref, name, repo, repoPath } = found
  const sessions = readTicketSessions(deps.paths.ticketSessions)
  if (sessions.some((one) => one.name === name) || ports.members.windows(launch.tmuxSession)?.includes(name) === true) return `${name}: not started: a session for ${labelOf(ref)} exists already`
  const running = sessions.filter((one) => one.isHandedOver !== true).length
  if (running >= ticket.maxSessions) return `${name}: not started: ${running} ticket sessions run already (launch.ticket.maxSessions is ${ticket.maxSessions})`
  const read = ports.tickets.read(repo, ref.number)
  if (read === null) return `${name}: not started: ${labelOf(ref)} could not be read`
  if (!read.isOpen) return `${name}: not started: ${labelOf(ref)} is closed`
  const base = baseOf(read.body, read.defaultBranch)
  if ('problem' in base) return `${name}: not started: ${base.problem}`
  const where = runsOn(read.body)
  if (where !== null && where.toLowerCase() !== deps.machine.toLowerCase()) return `${name}: not started: ${labelOf(ref)} must run on ${where}, and this is ${deps.machine}: start it there`
  return launchSession(config, ports, deps, { found, branch: found.branch, read, base: base.branch, from: base.branch, isDryRun })
}
