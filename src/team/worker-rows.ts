import { memberWorkerOf } from '../agency-runtime/ticket-worker.ts'
import type { Config } from '../config.ts'
import type { Paths } from '../store.ts'
import { DEFAULT_REMOTE_REPORT_MINUTES } from '../tickets/config.ts'
import { readRemoteReports } from '../tickets/remote-report.ts'
import { readTicketSessions } from '../tickets/sessions.ts'
import { ticketWorkerNames } from '../tickets/worker-names.ts'
import type { MemberState, SessionSignal } from './types.ts'

/**
 * What `scrum team` shows for a member that is a ticket Worker and has no session of its own name: what the sessions made for its tickets do (`working on app#1, app#2`, or
 * `no ticket session running`), by member name. A Worker has no resident session, so a state of "unknown" would say something that is not wrong. A member that has a live
 * session of its name is shown by that session, and so is every member that is not a Worker.
 */
export function ticketWorkerRows(p: Paths, config: Config, members: readonly MemberState[], signals: readonly SessionSignal[], now: Date): ReadonlyMap<string, string> {
  const ticket = config.launch?.ticket
  if (ticket === undefined) return new Map()
  const names = ticketWorkerNames(config)
  const remote = { reports: readRemoteReports(p.remoteTicketSessions), now, staleMs: (ticket.remoteReportMinutes ?? DEFAULT_REMOTE_REPORT_MINUTES) * 60_000 }
  const sessions = readTicketSessions(p.ticketSessions)
  return new Map(
    members
      .filter((member) => member.state === 'unknown' && names.has(member.name))
      .map((member) => {
        const worker = memberWorkerOf(member.name, sessions, signals, remote)
        return [member.name, `${worker.state} (${worker.status.charAt(0).toLowerCase()}${worker.status.slice(1)})`] as const
      }),
  )
}
