import { countDoing } from '../board/commands.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import { readRecords, type Paths } from '../store.ts'
import type { Ports } from '../ports/index.ts'
import type { TicketDispatch } from './dispatch-config.ts'
import { readyTickets, type ReadyTicket } from './dispatch-ready.ts'
import { heldBack, readRefused, saveRefused, withRefusal, type Refused } from './dispatch-refused.ts'
import { memberOf } from './areas.ts'
import { nextCapacity, readCapacity, saveCapacity } from './capacity.ts'
import type { TicketConfig } from './config.ts'
import { isTeamOfOneEpic, teamsSharingEpic } from './epic-sharing.ts'
import { routeTicket } from './epics.ts'
import { isOpenIssue } from '../dispatch/choose.ts'
import { watchOrphans } from './orphans.ts'
import type { TicketDeps } from './launch.ts'
import { labelOf } from './ref.ts'
import { resolveTicket } from './resolve.ts'
import { readTicketSessions, type TicketSession } from './sessions.ts'
import { shortError } from '../error-text.ts'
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
type Look = { readonly lines: readonly string[]; readonly startable: number; readonly working: number; readonly why: string | null; readonly hasStarted: boolean; readonly isHeld: boolean }

/**
 * The open issues of the board that a going session works on and that the board does not show In Progress: the take of the item was not written when the
 * session started (the board's copy is read before the take is written back, or the write failed). They hold a place under the In Progress limit all the same.
 */
function untakenWork(config: Config, snapshot: Snapshot, ticket: TicketConfig, sessions: readonly TicketSession[]): number {
  const going = new Set(sessions.filter((one) => one.isHandedOver !== true).map((one) => one.name))
  return snapshot.items.filter((item) => {
    if (!isOpenIssue(item, config) || item.status === config.statuses.doing) return false
    const found = resolveTicket(config, ticket, `${item.repo}#${item.number}`, sessions)
    return !('problem' in found) && going.has(found.name)
  }).length
}

/** How many sessions a look may start: as many as were wanted, within the free sessions and the room under the team's In Progress limit. */
function roomFor(config: Config, snapshot: Snapshot, ticket: TicketConfig, sessions: readonly TicketSession[], wanted: number): { readonly room: number; readonly why: string | null } {
  const working = sessions.filter((one) => one.isHandedOver !== true).length
  const doing = countDoing(snapshot, config) + untakenWork(config, snapshot, ticket, sessions)
  if (doing >= config.wipLimit) return { room: 0, why: `${doing} items are In Progress, at the limit of ${config.wipLimit} (wipLimit)` }
  return { room: Math.min(wanted, ticket.maxSessions - working, config.wipLimit - doing), why: null }
}

/** What the starts of a look did: the lines, how many started, the refusals of the tickets tried, and the record of refused tickets after them. */
type Tried = { readonly lines: readonly string[]; readonly started: number; readonly reasons: readonly string[]; readonly record: Refused }

/** Tries the candidates in their order until `room` sessions have started or `tries` tickets were tried; each ticket is taken for the member its area names. */
function tryStarts(config: Config, ports: Ports, deps: TicketDeps, candidates: readonly ReadyTicket[], limits: { readonly room: number; readonly tries: number; readonly refused: Refused; readonly sessionsPath: string }): Tried {
  const lines: string[] = []
  const reasons: string[] = []
  let record = limits.refused
  let started = 0
  for (const ready of candidates.slice(0, limits.tries)) {
    if (started >= limits.room) break
    const { name, ref } = ready.found
    const reason = heldReason(config, ports, ready)
    const text = reason === null ? startTicket(config, ports, { ...deps, starter: ready.as }, `${ready.item.repo}#${ready.item.number}`, false) : `${name}: not started: ${reason}`
    if (reason === null && readTicketSessions(limits.sessionsPath).some((one) => one.name === name)) {
      lines.push(text)
      started += 1
      continue
    }
    record = withRefusal(record, name, text, deps.now())
    reasons.push(`${labelOf(ref)}: ${text.replace(`${name}: not started: `, '').slice(0, 120)}`)
    lines.push(`${labelOf(ref)}: not started by the ticket dispatch: ${text.slice(0, 300)}`)
  }
  return { lines, started, reasons, record }
}

/**
 * The look of a run that may start sessions (see `dispatchTicket`), with the number of tickets that could start and what held a start back. A start held back
 * by the team's In Progress limit is the team's own rule at work, so it is not taken as a stall.
 */
function look(config: Config, ports: Ports, deps: TicketDeps, snapshot: Snapshot, exists: (path: string) => boolean, ticket: TicketConfig, dispatch: TicketDispatch, paths: Paths, wanted: number): Look {
  const sessions = readTicketSessions(paths.ticketSessions)
  const windows = ports.members.windows(config.launch?.tmuxSession ?? '') ?? []
  watchOrphans(config, snapshot, sessions, windows, paths.ticketOrphans, deps.now())
  const working = sessions.filter((one) => one.isHandedOver !== true).length
  const refused = readRefused(paths.ticketDispatch)
  const held = heldBack(refused, deps.now())
  // Teams of the same Epic would start the same children, so none of them starts one by itself (M-TICKET-EPIC-SHARED says so).
  const sharing = isTeamOfOneEpic(ticket) ? teamsSharingEpic(paths.dir, ticket.epic) : []
  if (sharing.length > 0) return { lines: [], startable: 0, working, why: `${sharing.join(', ')} on this machine names the same Epic as this team (${ticket.epic}), so no ticket is started by itself`, hasStarted: false, isHeld: true }
  const takenFor = (item: BoardItem): string => memberOf(ticket.areas, item.labels, dispatch.as)
  const candidates = readyTickets(snapshot, config, ticket, takenFor, sessions, windows).filter((one) => !held.has(one.found.name))
  const base = { startable: candidates.length, working, hasStarted: false, isHeld: false }
  if (working >= ticket.maxSessions || candidates.length === 0) return { ...base, lines: [], why: null }
  const { room, why: wip } = roomFor(config, snapshot, ticket, sessions, wanted)
  if (wip !== null) return { ...base, lines: [], why: wip, isHeld: true }
  const limit = overLimit(dispatch, ports, ticket.worktrees, exists)
  if (limit !== null) return { ...base, lines: [`ticket dispatch: nothing started: ${limit}`], why: limit }
  try {
    readRecords(paths.ticketSessions)
  } catch (error) {
    return { ...base, lines: [`ticket dispatch: nothing started: ${shortError(error)}`], why: shortError(error) }
  }
  const tried = tryStarts(config, ports, deps, candidates, { room, tries: MOST_TRIES + room - 1, refused, sessionsPath: paths.ticketSessions })
  if (tried.record !== refused) saveRefused(paths.ticketDispatch, tried.record)
  const hasStarted = tried.started > 0
  const why = hasStarted ? null : `${tried.reasons.length} ticket${tried.reasons.length === 1 ? '' : 's'} refused (${tried.reasons.join('; ').slice(0, 300)})`
  return { ...base, lines: tried.lines, hasStarted, why }
}

/**
 * Starts for the tickets that are ready, when this machine is the one the team names, a session may still run, the team's In Progress limit has room, and the
 * machine has the memory, the disk and the load for it. One session is started in a run, and one for each session handed over since the last run
 * (`handedOver`), so that a session that hands its pull request over is followed by the next ticket at once; each by the same path as `scrum ticket start`,
 * for the first tickets of the board's order that nobody holds. Keeps what the look found for the stall watch (`cache/ticket-capacity.json`). Returns the
 * lines to print: nothing when there was nothing to do.
 */
export function dispatchTicket(config: Config, ports: Ports, deps: TicketDeps, snapshot: Snapshot, exists: (path: string) => boolean, handedOver = 0): readonly string[] {
  const ticket = config.launch?.ticket
  const dispatch = ticket?.dispatch
  if (ticket === undefined || dispatch === undefined || deps.paths === undefined || deps.machine !== dispatch.machine) return []
  const found = look(config, ports, deps, snapshot, exists, ticket, dispatch, deps.paths, Math.max(1, handedOver))
  const previous = readCapacity(deps.paths.ticketCapacity)
  saveCapacity(deps.paths.ticketCapacity, nextCapacity(previous, { machine: dispatch.machine, startable: found.startable, working: found.working, capacity: ticket.maxSessions, why: found.why, hasStarted: found.hasStarted, isHeld: found.isHeld }, deps.now()))
  return found.lines
}
