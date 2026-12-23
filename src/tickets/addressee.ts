import { label } from '../board/rules.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { shortRepo } from '../config.ts'
import type { Finding } from '../findings/types.ts'
import { labelOf } from './ref.ts'
import type { TicketSession } from './sessions.ts'

const nonEmpty = (value: string | null | undefined): string | null => (value === undefined || value === null || value.trim() === '' ? null : value)

/** The board item of the ticket a session was made for: the same repository (and owner, when the ticket was named with one) and number. */
function itemOf(session: TicketSession, items: readonly BoardItem[]): BoardItem | undefined {
  const { owner, repo, number } = session.ticket
  return items.find((item) => item.kind === 'issue' && item.number === number && shortRepo(item.repo) === repo && (owner === undefined || item.repo.split('/')[0] === owner))
}

/**
 * The team a ticket is for: the team value of the board its Epic has, else the one the ticket itself has. Null where neither has one: the ticket is the team's that started the
 * session. The Epic of an item is the item its `epic` names.
 */
export function ticketTeam(item: BoardItem, items: readonly BoardItem[]): string | null {
  const epic = item.epic === undefined || item.epic === null ? undefined : items.find((one) => label(one) === item.epic || (one.number !== null && `${shortRepo(one.repo)}#${one.number}` === item.epic))
  return nonEmpty(epic?.team) ?? nonEmpty(item.team)
}

/**
 * Says whom the findings of the team's tickets are for: a finding about a ticket session (by the name of the session, or by the label of its ticket or of an item no session works on) whose ticket is for another team than
 * `own` (the team value this team has as its scope, or null for a team with none) carries that team and names it in its message. The finding stays with this team, which started the
 * session and holds its records; the lead of that team is told of it (`tellTicketLeads`).
 */
export function addressTickets(findings: readonly Finding[], sessions: readonly TicketSession[], snapshot: Snapshot | null, own: string | null): readonly Finding[] {
  const items = snapshot?.items ?? []
  if (items.length === 0) return findings
  const teamOfSubject = new Map<string, string | null>()
  for (const session of sessions) {
    const item = itemOf(session, items)
    const team = item === undefined ? null : ticketTeam(item, items)
    teamOfSubject.set(session.name, team)
    teamOfSubject.set(labelOf(session.ticket), team)
  }
  return findings.map((finding) => {
    if (!finding.rule.startsWith('M-TICKET-')) return finding
    const named = items.find((item) => label(item) === finding.subject)
    const team = teamOfSubject.get(finding.subject) ?? (named === undefined ? null : ticketTeam(named, items))
    return team === null || team === own ? finding : { ...finding, team, message: `${finding.message} (for team ${team})` }
  })
}
