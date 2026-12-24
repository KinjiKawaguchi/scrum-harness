import { label } from '../board/rules.ts'
import type { BoardItem } from '../board/types.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { epicsNamedBy } from './addressee.ts'
import { NO_UNIT, type UnitOfEpic } from './epic-unit.ts'

const nonEmpty = (value: string | null | undefined): string | null => (value === undefined || value === null || value.trim() === '' ? null : value.trim())
const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** The teams that a ticket's Epic is for, from the board: one for each Epic that the ticket's `epic` names, null where an Epic has no Team value. */
const teamsOfEpics = (epics: readonly BoardItem[], unitOf: UnitOfEpic): readonly (string | null)[] => epics.map((one) => unitOf(one) ?? nonEmpty(one.team))

/** How a ticket's Team value and its Epic's differ, or null where they do not: the finding's message. */
function whyDiffers(ticket: BoardItem, epics: readonly BoardItem[], unitOf: UnitOfEpic): string | null {
  const teams = teamsOfEpics(epics, unitOf)
  const distinct = [...new Set(teams.map((team) => team?.toLowerCase() ?? null))]
  if (epics.length > 1 && distinct.length > 1) {
    const named = epics.map((one, index) => `${one.repo}#${one.number} (${teams[index] ?? 'no team'})`).join(' and ')
    return `its Epic ${ticket.epic} is on the board more than once, for different teams: ${named}. The ticket is for none of them, so it reaches the lead of the team that started its session`
  }
  const own = nonEmpty(ticket.team)
  const epicTeam = teams.find((team) => team !== null) ?? null
  if (own === null || epicTeam === null || isSame(own, epicTeam)) return null
  return `its Team is ${own}, but its Epic ${ticket.epic} is for ${epicTeam}. The ticket reaches the lead of ${epicTeam}, as the Epic decides, and the Team of the ticket is not read`
}

/**
 * B-TICKET-TEAM-DIFFERS (medium): an open ticket whose Team value is another team than its Epic's, or whose Epic is on the board more than once for different teams. A ticket is for
 * the team of its Epic (`ticketTeam`), so the first reaches the Epic's team's lead whatever the ticket says of itself, and the second reaches the lead of the team that started the
 * session. Only where the Team field of the board is read, by a team that reads the whole board or one that adopts the items with no value (as for B-EPIC-NO-TEAM).
 */
export function lintTicketTeams(items: readonly BoardItem[] | null, config: Config, unitOf: UnitOfEpic = NO_UNIT): readonly Finding[] {
  const isListingUnassigned = config.team === undefined ? config.boardTeamField !== undefined : config.team.adoptsUnassigned === true
  if (items === null || !isListingUnassigned) return []
  return items.flatMap((ticket) => {
    if (ticket.kind !== 'issue' || ticket.state !== 'OPEN') return []
    const why = whyDiffers(ticket, epicsNamedBy(ticket, items), unitOf)
    return why === null
      ? []
      : [
          makeFinding({
            rule: 'B-TICKET-TEAM-DIFFERS',
            subject: label(ticket),
            severity: 'medium',
            message: `${label(ticket)}: ${why}`,
            fix: 'Set the Team of the ticket to that of its Epic (or take it off the board), or move the ticket under the Epic of its own team',
          }),
        ]
  })
}
