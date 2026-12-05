import { labelOf } from './ref.ts'
import type { TicketSession } from './sessions.ts'

/** The lines of `scrum team` for the sessions made for tickets, apart from the standing members: one per session, with its ticket and branch, and how long it has run. Nothing when there are none. */
export function ticketLines(sessions: readonly TicketSession[], now: Date): readonly string[] {
  if (sessions.length === 0) return []
  const rows = sessions.map((session) => {
    const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(session.startedAt)) / 60_000))
    return `${session.name}\tticket ${labelOf(session.ticket)}\t${session.branch}\t${session.isHandedOver === true ? 'handed over to the merge daemon' : `${minutes} min`}`
  })
  return ['', 'Ticket sessions:', ...rows]
}
