import { hostname } from 'node:os'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { claimItem, claimProblem, giveBackItem } from './claim.ts'
import { freshBranchOf } from './fresh-branch.ts'
import { shortError } from '../error-text.ts'
import { readRecords } from '../store.ts'
import { launchSession, type TicketDeps } from './launch.ts'
import { isHere, placementOf, type Placement } from './machines.ts'
import { labelOf } from './ref.ts'
import { resolveTicket } from './resolve.ts'
import { readTicketSessions } from './sessions.ts'
import { baseOf, runsOn } from './ticket-lines.ts'
import { untrustedReason } from './trust.ts'

/** The name of this machine, as a ticket's `Runs on:` line is compared with it. */
export const localMachine = (): string => hostname().split('.')[0] ?? ''

/** A ticket for another machine: asked of it over ssh when the team says how to reach it and this is not already such a request, and refused with where to start it otherwise. */
function startElsewhere(ports: Ports, deps: TicketDeps, request: { name: string; text: string; ref: string; placement: Placement; isDryRun: boolean }): string {
  const { name, text, ref, placement, isDryRun } = request
  const ssh = placement.machine?.ssh
  if (ssh === undefined || deps.isForwarded === true) return `${name}: not started: ${ref} must run on ${placement.name}, and this is ${deps.machine}: start it there`
  const command = [...(placement.machine?.command ?? ['scrum']), 'ticket', 'start', text, ...(isDryRun ? ['--dry-run'] : []), ...(deps.starter === undefined ? [] : ['--as', deps.starter]), '--no-forward']
  const result = ports.remote.run(ssh, command)
  if (!result.isOk) return `${name}: not started: ${ref} must run on ${placement.name}, and asking ${ssh} over ssh failed: ${result.output.slice(0, 300)}`
  return `${name}: asked ${placement.name} over ssh (${ssh}); it says:\n${result.output}`
}

/**
 * `scrum ticket start <repo>#<n> [--dry-run]`: a session for the ticket, named after it, in a new worktree on the ticket's branch from the base it names,
 * whose first message is the ticket. Refused, with the reason, when the team has no ticket sessions, the ticket is not one of the team's or is closed, the
 * session exists or the most there may be run, the ticket must run on another machine, or no funding source is under its threshold.
 */
export function startTicket(config: Config, ports: Ports, deps: TicketDeps, text: string, isDryRun: boolean): string {
  const ticket = config.launch?.ticket
  const launch = config.launch
  if (launch === undefined || ticket === undefined || deps.paths === undefined) return 'the team has no launch.ticket in its configuration, so it makes no ticket sessions'
  const sessions = readTicketSessions(deps.paths.ticketSessions)
  const found = resolveTicket(config, ticket, text, sessions)
  if ('problem' in found) return found.problem
  const { ref, name, repo, repoPath } = found
  const read = ports.tickets.read(repo, ref.number)
  if (read === null) return `${name}: not started: ${labelOf(ref)} could not be read`
  if (!read.isOpen) return `${name}: not started: ${labelOf(ref)} is closed`
  // The author is checked here, before another machine is asked, which would only say the same after a trip over ssh.
  const untrusted = untrustedReason(name, labelOf(ref), read.authorAssociation)
  if (untrusted !== null) return untrusted
  const where = runsOn(read.body)
  const placement = where === null ? undefined : placementOf(where, ticket.machines ?? {})
  // Another machine keeps its own sessions: whether one exists there, and how many run there, is for it to say.
  if (placement !== undefined && !isHere(placement, deps.machine)) return startElsewhere(ports, deps, { name, text, ref: labelOf(ref), placement, isDryRun })
  if (sessions.some((one) => one.name === name) || ports.members.windows(launch.tmuxSession)?.includes(name) === true) return `${name}: not started: a session for ${labelOf(ref)} exists already`
  const running = sessions.filter((one) => one.isHandedOver !== true).length
  if (running >= ticket.maxSessions) return `${name}: not started: ${running} ticket sessions run already (launch.ticket.maxSessions is ${ticket.maxSessions})`
  const base = baseOf(read.body, read.defaultBranch)
  if ('problem' in base) return `${name}: not started: ${base.problem}`
  // The board says who works on the ticket: one that is another member's is not started, and the item is taken for the member who starts it before the session starts.
  // With no member named (`--as`, `SCRUM_NAME`) the item is taken for the member the team's dispatch takes items for, so that a start by hand leaves the board as a started one does.
  const claiming = deps.starter === undefined && ticket.dispatch !== undefined ? { ...deps, starter: ticket.dispatch.as } : deps
  const taken = claimProblem(config, claiming, repo, ref)
  if (taken !== null) return `${name}: not started: ${taken}`
  const branch = freshBranchOf(ports, repo, found.branch)
  if (typeof branch !== 'string') return `${name}: not started: ${branch.problem}`
  // A record of sessions that cannot be read stops the start here, before anything is taken or made for it.
  try {
    readRecords(deps.paths.ticketSessions)
  } catch (error) {
    return `${name}: not started: ${shortError(error)}`
  }
  // The item is taken before the session starts, so that a board that cannot hold the assignee stops the start and no one else takes the item up from the board.
  const claim = isDryRun ? { problem: null, before: null } : claimItem(config, ports, claiming, repo, ref)
  if (claim.problem !== null) return `${name}: not started: ${claim.problem}`
  const options = { found, branch, read, base: base.branch, from: base.branch, ...(deps.starter === undefined ? {} : { member: deps.starter }), isDryRun }
  // What the start took is put back when no session exists after it, whatever way it failed (the text it answers, or an exception), and only what this start took.
  const { before } = claim
  const giveBack = (): string => (before === null || sessionExists(deps, name) ? '' : giveBackItem(config, ports, claiming, repo, ref, before))
  let launched: string
  try {
    launched = launchSession(config, ports, deps, options)
  } catch (error) {
    giveBack()
    throw error
  }
  return `${launched}${giveBack()}`
}

/** Whether a session of that name is recorded as one of the team's. */
const sessionExists = (deps: TicketDeps, name: string): boolean => deps.paths !== undefined && readTicketSessions(deps.paths.ticketSessions).some((one) => one.name === name)
