import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { Ports } from '../ports/index.ts'
import type { TicketDispatch } from './dispatch-config.ts'
import { readyTickets, type ReadyTicket } from './dispatch-ready.ts'
import { heldBack, readRefused, saveRefused, withRefusal } from './dispatch-refused.ts'
import { routeTicket } from './epics.ts'
import { watchOrphans } from './orphans.ts'
import type { TicketDeps } from './launch.ts'
import { labelOf } from './ref.ts'
import { readTicketSessions } from './sessions.ts'
import { startTicket } from './start.ts'

/** The most tickets a refresh tries before it stops: each costs a read of the tracker. */
const MOST_TRIES = 3

/** The nearest folder that exists, going up from `path`: the worktrees' folder is not there until the first session. */
function existingFolder(path: string, exists: (path: string) => boolean): string {
  let at = path
  while (!exists(at) && at.includes('/') && at !== '/') at = at.slice(0, Math.max(1, at.lastIndexOf('/')))
  return at
}

/** Why this machine takes no more work now, or null: the limits the team set for memory, disk and load. */
export function overLimit(dispatch: TicketDispatch, ports: Ports, worktrees: string, exists: (path: string) => boolean): string | null {
  const reads = (dispatch.diskPaths ?? [worktrees]).map((path) => ({ path, load: ports.machine.read(existingFolder(expandHome(path), exists)) }))
  const first = reads[0]?.load
  if (first === null || first === undefined || reads.some((one) => one.load === null)) return 'the load of this machine could not be read'
  const load = first
  if (load.freeMemoryMB < dispatch.minFreeMemoryMB) return `${load.freeMemoryMB} MiB of memory is free (launch.ticket.dispatch.minFreeMemoryMB is ${dispatch.minFreeMemoryMB})`
  const short = reads.find((one) => (one.load?.freeDiskMB ?? 0) < dispatch.minFreeDiskMB)
  if (short !== undefined) return `${short.load?.freeDiskMB} MiB of disk is free at ${short.path} (launch.ticket.dispatch.minFreeDiskMB is ${dispatch.minFreeDiskMB})`
  if (load.loadPerCpu > dispatch.maxLoadPerCpu) return `the load is ${load.loadPerCpu.toFixed(1)} per CPU (launch.ticket.dispatch.maxLoadPerCpu is ${dispatch.maxLoadPerCpu})`
  return null
}

/** Why the ticket is not for a session of this team now, or null: a pull request of its branch is open, or its Epic's team is another. */
function heldReason(config: Config, ports: Ports, ready: ReadyTicket): string | null {
  const { found } = ready
  const pr = ports.tickets.pullRequestOf(found.repo, found.branch)
  if (pr === null) return 'its pull request could not be read'
  if (pr !== 'none' && pr.state === 'open') return `pull request #${pr.number} of its branch is open`
  const epics = config.launch?.ticket?.epics
  if (epics === undefined) return null
  const route = routeTicket(ports, epics, found.ref, found.repo)
  if ('problem' in route) return route.problem
  return route.where === 'there' ? `it belongs to the team of ${route.epic}, which starts it` : null
}

/**
 * One start for a ticket that is ready, when this machine is the one the team names, a session may still run, and the machine has the memory, the disk and
 * the load for it. At most one session is started in a run, by the same path as `scrum ticket start`, for the first ticket of the board's order that nobody
 * holds. Returns the lines to print: nothing when there was nothing to do.
 */
export function dispatchTicket(config: Config, ports: Ports, deps: TicketDeps, snapshot: Snapshot, exists: (path: string) => boolean): readonly string[] {
  const ticket = config.launch?.ticket
  const dispatch = ticket?.dispatch
  if (ticket === undefined || dispatch === undefined || deps.paths === undefined || deps.machine !== dispatch.machine) return []
  const sessions = readTicketSessions(deps.paths.ticketSessions)
  watchOrphans(config, snapshot, sessions, ports.members.windows(config.launch?.tmuxSession ?? '') ?? [], deps.paths.ticketOrphans, deps.now())
  if (sessions.filter((one) => one.isHandedOver !== true).length >= ticket.maxSessions) return []
  const windows = ports.members.windows(config.launch?.tmuxSession ?? '') ?? []
  const refused = readRefused(deps.paths.ticketDispatch)
  const held = heldBack(refused, deps.now())
  const candidates = readyTickets(snapshot, config, ticket, dispatch.as, sessions, windows).filter((one) => !held.has(one.found.name))
  if (candidates.length === 0) return []
  const limit = overLimit(dispatch, ports, ticket.worktrees, exists)
  if (limit !== null) return [`ticket dispatch: nothing started: ${limit}`]
  const lines: string[] = []
  let record = refused
  for (const ready of candidates.slice(0, MOST_TRIES)) {
    const { name, ref } = ready.found
    const reason = heldReason(config, ports, ready)
    const text = reason === null ? startTicket(config, ports, { ...deps, starter: dispatch.as }, `${ready.item.repo}#${ready.item.number}`, false) : `${name}: not started: ${reason}`
    const isStarted = reason === null && readTicketSessions(deps.paths.ticketSessions).some((one) => one.name === name)
    if (isStarted) {
      lines.push(text)
      break
    }
    record = withRefusal(record, name, text, deps.now())
    lines.push(`${labelOf(ref)}: not started by the ticket dispatch: ${text.slice(0, 300)}`)
  }
  if (record !== refused) saveRefused(deps.paths.ticketDispatch, record)
  return lines
}
