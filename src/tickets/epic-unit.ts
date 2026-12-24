import type { BoardItem } from '../board/types.ts'
import { shortRepo, type Config } from '../config.ts'
import type { OrgReading } from '../members/org-check.ts'

/** The unit of the org definition that carries an Epic by its name (`epicTeamName`), or null where there is none. */
export type UnitOfEpic = (epic: BoardItem) => string | null

export const NO_UNIT: UnitOfEpic = () => null

/**
 * The unit that carries an Epic: for an Epic of the default repository, the unit that has a team and whose id is the configured name (`epicTeamName`, with `{number}` for the Epic's number)
 * made from the Epic's number, compared without regard to case. Nothing where no name is configured, where the definition is not read, or where the definition has no such unit: the
 * Epic's Team value on the board stands then. The board's Team field has no value for such a team (it is a list of the names of the teams of the screens), so the name is how the definition reaches it.
 */
export function epicUnitOf(config: Config, org: OrgReading | null): UnitOfEpic {
  if (config.epicTeamName === undefined || org?.kind !== 'read') return NO_UNIT
  const { epicTeamName } = config
  const { units } = org.definition
  return (epic) => {
    if (epic.kind !== 'issue' || epic.number === null || shortRepo(epic.repo) !== shortRepo(config.defaultRepo)) return null
    const wanted = epicTeamName.replace('{number}', String(epic.number)).toLowerCase()
    return units.find((unit) => unit.hasTeam && unit.id.toLowerCase() === wanted)?.id ?? null
  }
}
