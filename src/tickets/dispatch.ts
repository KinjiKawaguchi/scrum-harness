import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { Paths } from '../store.ts'
import type { Ports } from '../ports/index.ts'
import type { TicketDispatch } from './dispatch-config.ts'
import { readyTickets, type ReadyTicket } from './dispatch-ready.ts'
import { heldBack, readRefused, saveRefused, withRefusal } from './dispatch-refused.ts'
import { nextCapacity, readCapacity, saveCapacity } from './capacity.ts'
import type { TicketConfig } from './config.ts'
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

/** What one look of the dispatch found: the lines to print, and what the stall watch needs of it. */
type Look = { readonly lines: readonly string[]; readonly startable: number; readonly working: number; readonly why: string | null; readonly hasStarted: boolean }

/** The look of a run that may start one session (see `dispatchTicket`), with the number of tickets that could start and what held a start back. */
function look(config: Config, ports: Ports, deps: TicketDeps, snapshot: Snapshot, exists: (path: string) => boolean, ticket: TicketConfig, dispatch: TicketDispatch, paths: Paths): Look {
  const sessions = readTicketSessions(paths.ticketSessions)
  const windows = ports.members.windows(config.launch?.tmuxSession ?? '') ?? []
  watchOrphans(config, snapshot, sessions, windows, paths.ticketOrphans, deps.now())
  const working = sessions.filter((one) => one.isHandedOver !== true).length
  const refused = readRefused(paths.ticketDispatch)
  const held = heldBack(refused, deps.now())
  const candidates = readyTickets(snapshot, config, ticket, dispatch.as, sessions, windows).filter((one) => !held.has(one.found.name))
  const base = { startable: candidates.length, working, hasStarted: false }
  if (working >= ticket.maxSessions || candidates.length === 0) return { ...base, lines: [], why: null }
  const limit = overLimit(dispatch, ports, ticket.worktrees, exists)
  if (limit !== null) return { ...base, lines: [`ticket dispatch: nothing started: ${limit}`], why: limit }
  const lines: string[] = []
  const reasons: string[] = []
  let record = refused
  let hasStarted = false
  for (const ready of candidates.slice(0, MOST_TRIES)) {
    const { name, ref } = ready.found
    const reason = heldReason(config, ports, ready)
    const text = reason === null ? startTicket(config, ports, { ...deps, starter: dispatch.as }, `${ready.item.repo}#${ready.item.number}`, false) : `${name}: not started: ${reason}`
    hasStarted = reason === null && readTicketSessions(paths.ticketSessions).some((one) => one.name === name)
    if (hasStarted) {
      lines.push(text)
      break
    }
    record = withRefusal(record, name, text, deps.now())
    reasons.push(`${labelOf(ref)}: ${text.replace(`${name}: not started: `, '').slice(0, 120)}`)
    lines.push(`${labelOf(ref)}: not started by the ticket dispatch: ${text.slice(0, 300)}`)
  }
  if (record !== refused) saveRefused(paths.ticketDispatch, record)
  return { ...base, lines, hasStarted, why: hasStarted ? null : `${reasons.length} ticket${reasons.length === 1 ? '' : 's'} refused (${reasons.join('; ').slice(0, 300)})` }
}

/**
 * One start for a ticket that is ready, when this machine is the one the team names, a session may still run, and the machine has the memory, the disk and
 * the load for it. At most one session is started in a run, by the same path as `scrum ticket start`, for the first ticket of the board's order that nobody
 * holds. Keeps what the look found for the stall watch (`cache/ticket-capacity.json`). Returns the lines to print: nothing when there was nothing to do.
 */
export function dispatchTicket(config: Config, ports: Ports, deps: TicketDeps, snapshot: Snapshot, exists: (path: string) => boolean): readonly string[] {
  const ticket = config.launch?.ticket
  const dispatch = ticket?.dispatch
  if (ticket === undefined || dispatch === undefined || deps.paths === undefined || deps.machine !== dispatch.machine) return []
  const found = look(config, ports, deps, snapshot, exists, ticket, dispatch, deps.paths)
  const previous = readCapacity(deps.paths.ticketCapacity)
  saveCapacity(deps.paths.ticketCapacity, nextCapacity(previous, { machine: dispatch.machine, startable: found.startable, working: found.working, capacity: ticket.maxSessions, why: found.why, hasStarted: found.hasStarted }, deps.now()))
  return found.lines
}
