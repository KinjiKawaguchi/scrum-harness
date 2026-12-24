import { label } from '../board/rules.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { shortRepo } from '../config.ts'
import type { Finding } from '../findings/types.ts'
import { NO_UNIT, type UnitOfEpic } from './epic-unit.ts'
import { labelOf } from './ref.ts'
import type { TicketSession } from './sessions.ts'

const nonEmpty = (value: string | null | undefined): string | null => (value === undefined || value === null || value.trim() === '' ? null : value)

/** The one team that all of them name, or null: two items can have one short name (repositories of two owners), and where they are not for the same team the name tells no team. */
const theOneOf = (teams: readonly (string | null)[]): string | null => (new Set(teams).size === 1 ? (teams[0] ?? null) : null)

/** The board items the ticket of a session can be: the same repository (and owner, when the ticket was named with one) and number. */
function itemsOf(session: TicketSession, items: readonly BoardItem[]): readonly BoardItem[] {
  const { owner, repo, number } = session.ticket
  return items.filter((item) => item.kind === 'issue' && item.number === number && shortRepo(item.repo) === repo && (owner === undefined || item.repo.split('/')[0] === owner))
}

/** The items that the `epic` of an item names: one, or more where a short repository name is two repositories' (owners'). */
export const epicsNamedBy = (item: BoardItem, items: readonly BoardItem[]): readonly BoardItem[] =>
  item.epic === undefined || item.epic === null ? [] : items.filter((one) => label(one) === item.epic || (one.number !== null && `${shortRepo(one.repo)}#${one.number}` === item.epic))

/**
 * The team a ticket is for: the team value of the board its Epic has, else the one the ticket itself has. Null where neither has one: the ticket is the team's that started the
 * session. The Epic of an item is the item its `epic` names; where two items of different teams have that name, the ticket is the team's that started the session too.
 */
export function ticketTeam(item: BoardItem, items: readonly BoardItem[], unitOf: UnitOfEpic = NO_UNIT): string | null {
  const teams = epicsNamedBy(item, items).map((one) => unitOf(one) ?? nonEmpty(one.team))
  return teams.every((team) => team === null) ? nonEmpty(item.team) : theOneOf(teams)
}

/**
 * Says whom the findings of the team's tickets are for: a finding about a ticket session (by the name of the session, or by the label of its ticket or of an item no session works on) whose ticket is for another team than
 * `own` (the team value this team has as its scope, or null for a team with none) carries that team and names it in its message. The finding stays with this team, which started the
 * session and holds its records; the lead of that team is told of it (`tellTicketLeads`). `board` is the whole board: a copy narrowed to a team has no Epic of another team.
 * `ownUnit` is the unit of this team: a ticket whose Epic is carried by that unit is this team's own. `unitOf` is the unit that carries an Epic by its name (`epicUnitOf`).
 */
export function addressTickets(findings: readonly Finding[], sessions: readonly TicketSession[], board: Pick<Snapshot, 'items'> | null, own: string | null, ownUnit: string | null = null, unitOf: UnitOfEpic = NO_UNIT): readonly Finding[] {
  const items = board?.items ?? []
  if (items.length === 0) return findings
  const teamOfSubject = new Map<string, string | null>()
  for (const session of sessions) {
    const team = theOneOf(itemsOf(session, items).map((item) => ticketTeam(item, items, unitOf)))
    teamOfSubject.set(session.name, team)
    teamOfSubject.set(labelOf(session.ticket), team)
  }
  return findings.map((finding) => {
    if (!finding.rule.startsWith('M-TICKET-')) return finding
    const known = teamOfSubject.get(finding.subject)
    const team = known === undefined ? theOneOf(items.filter((item) => label(item) === finding.subject).map((item) => ticketTeam(item, items, unitOf))) : known
    return team === null || team === own || team === ownUnit ? finding : { ...finding, team, message: `${finding.message} (for team ${team})` }
  })
}
