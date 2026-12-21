import { statSync } from 'node:fs'
import type { Config } from '../config.ts'
import type { Snapshot } from '../board/types.ts'
import { paths, type Paths } from '../store.ts'
import { DEFAULT_REMOTE_REPORT_MINUTES } from './config.ts'
import { siblingStateDirs } from './epic-sharing.ts'
import { readRemoteReports } from './remote-report.ts'
import { readTicketSessions, type TicketSession } from './sessions.ts'

/** How long a team's board copy may stand unwritten while its refresh is taken to run: its sessions' records are kept up to date by that refresh (a session that ended is marked or removed there), so those of a team that does not refresh say nothing of what runs. */
const REFRESHING_MS = 60 * 60_000

/** The longest a report of another machine is taken as current, whatever the team's own `remoteReportMinutes` says. */
const MOST_REPORT_MS = 60 * 60_000

function isRefreshing(dir: string, now: Date): boolean {
  try {
    return now.getTime() - statSync(paths(dir).snapshot).mtimeMs <= REFRESHING_MS
  } catch {
    return false
  }
}

/** The tickets (`repo#number`, the repository by its short name as `label` writes it) the reports of other machines, sent within `staleMs`, say a session works on. */
function remoteTickets(dirs: readonly string[], now: Date, staleMs: number): readonly string[] {
  return dirs
    .flatMap((dir) => readRemoteReports(paths(dir).remoteTicketSessions))
    .filter((report) => now.getTime() - Date.parse(report.sentAt) <= staleMs)
    .flatMap((report) => report.sessions.map((session) => session.ticket))
}

/**
 * What other teams, and other machines, say a ticket session works on, when the board has an open In Progress issue that one of them could hold (nothing is read
 * otherwise): the sessions of the other teams of this machine (the folders next to this team's state directory) whose refresh runs, and the tickets that fresh
 * reports of other machines name, for this team and those teams. The team that runs a session says its item's state (M-TICKET-STATE), so the board rules that judge the
 * assignee leave such an item out.
 */
export function heldByOtherTeams(p: Paths, config: Config, snapshot: Snapshot | null, now: Date): { readonly otherTeamsTicketSessions: readonly TicketSession[]; readonly remoteHeld: readonly string[] } {
  const isDoing = snapshot?.items.some((item) => item.kind === 'issue' && item.state === 'OPEN' && item.status === config.statuses.doing) === true
  if (!isDoing) return { otherTeamsTicketSessions: [], remoteHeld: [] }
  const siblings = siblingStateDirs(p.dir)
  const staleMs = Math.min((config.launch?.ticket?.remoteReportMinutes ?? DEFAULT_REMOTE_REPORT_MINUTES) * 60_000, MOST_REPORT_MS)
  return {
    otherTeamsTicketSessions: siblings.filter((dir) => isRefreshing(dir, now)).flatMap((dir) => readTicketSessions(paths(dir).ticketSessions)),
    remoteHeld: remoteTickets([p.dir, ...siblings], now, staleMs),
  }
}
