import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { OrgReading } from '../members/org-check.ts'
import type { Definition } from '../talk/definition.ts'
import { isEpic, label } from './rules.ts'
import type { ScopesRead } from './scopes.ts'
import type { BoardItem } from './types.ts'

const MOST_NAMED = 5

const isOpenIssue = (item: BoardItem): boolean => item.kind === 'issue' && item.state === 'OPEN'
const hasNoTeam = (item: BoardItem): boolean => item.team === undefined || item.team === null || item.team.trim() === ''

/** The team values that stand for a team of the definition: the id of a unit that has a team, and the value of a team of this machine that is such a unit (what its scope record says). */
function valuesOfTeams(definition: Definition, scopes: ScopesRead | null): ReadonlySet<string> {
  const teams = new Set(definition.units.filter((unit) => unit.hasTeam).map((unit) => unit.id))
  const records = scopes?.status === 'ok' ? [...scopes.records.values()] : []
  const mapped = records.flatMap((record) => (record.value !== null && record.unit !== undefined && teams.has(record.unit) ? [record.value.toLowerCase()] : []))
  return new Set([...[...teams].map((id) => id.toLowerCase()), ...mapped])
}

const named = (items: readonly BoardItem[]): string => `${items.slice(0, MOST_NAMED).map(label).join(', ')}${items.length > MOST_NAMED ? `, and ${items.length - MOST_NAMED} more` : ''}`

/**
 * An open Epic is for one team: its Team value on the board, which is the team the tickets under it are for (the findings about them go to that team's lead). B-EPIC-NO-TEAM (medium): open
 * Epics with no Team value, so their tickets are for the team that started their session and no lead is told of them as theirs. B-EPIC-TEAM-UNKNOWN (medium): open Epics whose Team value is no team of the
 * org's definition (neither a unit that has a team nor the value of a team of this machine that is one), where the definition is read. Only a team that reads the whole board says it: a team narrowed
 * to its own scope says it only where it adopts the items that have no value, and then reads the whole board's copy; a team that does not read the Team field of the board says nothing. One finding
 * for each rule, naming the Epics.
 */
export function lintEpicTeams(items: readonly BoardItem[] | null, config: Config, org: OrgReading | null, scopes: ScopesRead | null): readonly Finding[] {
  const isListingUnassigned = config.team === undefined ? config.boardTeamField !== undefined : config.team.adoptsUnassigned === true
  if (items === null || !isListingUnassigned) return []
  const epics = items.filter((item) => isOpenIssue(item) && isEpic(item, items))
  const without = epics.filter(hasNoTeam)
  const found: Finding[] = []
  if (without.length > 0) {
    found.push(
      makeFinding({
        rule: 'B-EPIC-NO-TEAM',
        subject: named(without),
        keySuffix: without.map(label).toSorted().join(','),
        severity: 'medium',
        message: `${without.length} open Epic${without.length === 1 ? ' has' : 's have'} no Team value on the board: ${named(without)}. Their tickets are for no team, so no lead is told of them as its own`,
        fix: 'Set the Team of each Epic to the team that is to carry it (`scrum board move <ref> --team <name>`), the one the org definition lists it under',
      }),
    )
  }
  if (org?.kind !== 'read') return found
  const values = valuesOfTeams(org.definition, scopes)
  const unknown = epics.filter((item) => !hasNoTeam(item) && !values.has((item.team as string).toLowerCase()))
  if (unknown.length > 0) {
    found.push(
      makeFinding({
        rule: 'B-EPIC-TEAM-UNKNOWN',
        subject: named(unknown),
        keySuffix: unknown.map(label).toSorted().join(','),
        severity: 'medium',
        message: `${unknown.length} open Epic${unknown.length === 1 ? ' has' : 's have'} a Team value that is no team of the org's definition (version ${org.definition.version}): ${named(unknown)}. Their tickets are for a team that does not exist there`,
        fix: "Set the Team of each Epic to a team of the definition, or add the team to the next definition version",
      }),
    )
  }
  return found
}
