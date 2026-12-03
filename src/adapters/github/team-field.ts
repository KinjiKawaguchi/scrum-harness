import { TeamValueError } from '../../board/team-scope.ts'
import type { Config } from '../../config.ts'
import { singleSelectField } from './field-options.ts'
import type { GhRun } from './gh.ts'

/**
 * Checks that the board has the team field and that this team's value is one of its options. A misspelled value would scope the board to nothing and
 * every check would pass, so it fails the read instead. Returns the field's options (none when the board is not narrowed to a team), which the board copy keeps.
 */
export function assertTeamValue(run: GhRun, config: Config): readonly string[] | undefined {
  const scope = config.team
  if (scope === undefined) return undefined
  const field = singleSelectField(run, config, scope.field)
  if (field === null) throw new Error(`the board has no single-select field "${scope.field}" (team.field), so the board cannot be narrowed to the team`)
  const names = field.options.map((one) => one.name)
  if (!names.includes(scope.value)) throw new TeamValueError(scope.value, scope.field, names)
  return names
}
