import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { orgUnitOf, type OrgReading } from '../members/org-check.ts'
import type { Definition } from '../talk/definition.ts'
import { NO_UNIT, type UnitOfEpic } from '../tickets/epic-unit.ts'
import { isEpic, label } from './rules.ts'
import type { ScopesRead } from './scopes.ts'
import type { BoardItem } from './types.ts'

const MOST_NAMED = 5

const isOpenIssue = (item: BoardItem): boolean => item.kind === 'issue' && item.state === 'OPEN'
const hasNoTeam = (item: BoardItem): boolean => item.team === undefined || item.team === null || item.team.trim() === ''

/**
 * What is known of the Team values that stand for a team of the definition: the id of a unit that has a team; this team's own value, when its own unit has a team; and the value of every team that
 * has a record in the shared scopes file, when its unit is such a unit or when it has no unit (a team of this machine that is not in the org; its value is a team's all the same). `isComplete` is false
 * where the records are not read (missing or unreadable): a value that is no unit's id can then be a right one, and nothing is said of it.
 */
function valuesOfTeams(definition: Definition, config: Config, scopes: ScopesRead | null): { readonly values: ReadonlySet<string>; readonly isComplete: boolean } {
  const teams = new Set(definition.units.filter((unit) => unit.hasTeam).map((unit) => unit.id.toLowerCase()))
  const own = config.team?.value !== undefined && teams.has((orgUnitOf(config) ?? '').toLowerCase()) ? [config.team.value.toLowerCase()] : []
  const records = scopes?.status === 'ok' ? [...scopes.records.values()] : []
  const mapped = records.flatMap((record) => (record.value !== null && (record.unit === undefined || teams.has(record.unit.toLowerCase())) ? [record.value.toLowerCase()] : []))
  const isComplete = scopes === null || scopes.status === 'ok'
  return { values: new Set([...teams, ...own, ...mapped]), isComplete }
}

const named = (items: readonly BoardItem[], withTeam = false): string => {
  const one = (item: BoardItem): string => (withTeam ? `${label(item)} ("${item.team}")` : label(item))
  return `${items.slice(0, MOST_NAMED).map(one).join(', ')}${items.length > MOST_NAMED ? `, and ${items.length - MOST_NAMED} more` : ''}`
}

/**
 * An open Epic is for one team: its Team value on the board, which is the team the tickets under it are for (the findings about them go to that team's lead). B-EPIC-NO-TEAM (medium): open
 * Epics with no Team value, so their tickets that have no Team of their own are for no team and no lead is told of them as theirs. B-EPIC-TEAM-UNKNOWN (medium): open Epics whose Team value is no
 * team of the org's definition, where the definition is read: a value is known as the id of a unit that has a team, as this team's own value, or as the value of a team that has a record
 * in the shared scopes file. Where the records cannot be read (missing or unreadable), a value that is no unit's id is not called unknown: that
 * the records are not read is M-SCOPE-UNREAD's to say. With sharing off only the ids of the units and this team's own value are known, and the message says so. Said by a team that reads the whole
 * board with the Team field, and by a team of its own that adopts the items with no value (from the whole board's copy). One finding for each rule, naming the Epics. An Epic that a unit named for it carries (`epicUnitOf`) is neither: it has its team.
 */
export function lintEpicTeams(items: readonly BoardItem[] | null, config: Config, org: OrgReading | null, scopes: ScopesRead | null, unitOf: UnitOfEpic = NO_UNIT): readonly Finding[] {
  const isListingUnassigned = config.team === undefined ? config.boardTeamField !== undefined : config.team.adoptsUnassigned === true
  if (items === null || !isListingUnassigned) return []
  // An Epic that a unit carries by its name has its team, whatever its Team value on the board is (or is not).
  const epics = items.filter((item) => isOpenIssue(item) && isEpic(item, items) && unitOf(item) === null)
  const without = epics.filter(hasNoTeam)
  const found: Finding[] = []
  if (without.length > 0) {
    found.push(
      makeFinding({
        rule: 'B-EPIC-NO-TEAM',
        subject: named(without),
        keySuffix: without.map(label).toSorted().join(','),
        severity: 'medium',
        message: `${without.length} open Epic${without.length === 1 ? ' has' : 's have'} no Team value on the board: ${named(without)}. Their tickets that have no Team of their own are for no team, so no lead is told of them as its own`,
        fix: 'Set the Team of each Epic to the team that is to carry it (`scrum board move <ref> --team <name>`), the one the org definition lists it under',
      }),
    )
  }
  if (org?.kind !== 'read') return found
  const { values, isComplete } = valuesOfTeams(org.definition, config, scopes)
  const unknown = epics.filter((item) => !hasNoTeam(item) && !values.has((item.team as string).trim().toLowerCase()))
  const isUnitId = (item: BoardItem): boolean => org.definition.units.some((unit) => unit.id.toLowerCase() === (item.team as string).trim().toLowerCase())
  const sayable = isComplete ? unknown : unknown.filter(isUnitId)
  if (sayable.length > 0) {
    const reach = scopes === null ? 'Only the ids of the units that have a team, and this team\'s own value, are known here (the teams do not share their scopes), ' : 'A team of another machine whose value is not the id of its unit is not known here, '
    found.push(
      makeFinding({
        rule: 'B-EPIC-TEAM-UNKNOWN',
        subject: named(sayable),
        keySuffix: sayable.map(label).toSorted().join(','),
        severity: 'medium',
        message: `${sayable.length} open Epic${sayable.length === 1 ? ' has' : 's have'} a Team value that is no team known from the org's definition (version ${org.definition.version}): ${named(sayable, true)}. ${reach}so look at the value before changing it. Their tickets are for a team that does not exist there`,
        fix: "Check the Team of each Epic against the teams of the definition (the id of the unit that has the team, or the value that team uses); change it if it is wrong, or add the team to the next definition version",
      }),
    )
  }
  return found
}
