import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { RefreshFailure } from './refresh-failure.ts'
import type { Snapshot } from './types.ts'

/** A board copy as stale as after 3 failed re-fetches in a row. Tells the TechLead that the findings are being shown at that staleness. */
const STALE_FACTOR = 3

/** A copy this old is no longer a lag but a refresh that has stopped working: the finding is high, so that the Stop hook and the liaison say it. */
const STOPPED_MINUTES = 24 * 60

const isStale = (snapshot: Snapshot, config: Config, now: Date): boolean => now.getTime() - Date.parse(snapshot.fetchedAt) > config.refreshSeconds * STALE_FACTOR * 1000

/**
 * B-SNAPSHOT-STALE: the board copy is older than three times `refreshSeconds` (the refresh is failing). Medium; high once the copy is a day old. It says why the last
 * refresh failed when the harness kept that (a failure to read the board is otherwise a line in `errors.log` only), and the high one has a key of its own, so that it is told again.
 */
export function lintFreshness(snapshot: Snapshot | null, failure: RefreshFailure | null, config: Config, now: Date): readonly Finding[] {
  if (snapshot === null) return []
  if (!isStale(snapshot, config, now)) return []
  const minutes = Math.floor((now.getTime() - Date.parse(snapshot.fetchedAt)) / 60_000)
  const isStopped = minutes >= STOPPED_MINUTES
  const cause = failure === null ? 'A failing refresh is suspected' : `The last refresh failed at ${failure.at}: ${failure.message}`
  return [
    makeFinding({
      rule: 'B-SNAPSHOT-STALE',
      subject: 'board',
      severity: isStopped ? 'high' : 'medium',
      message: `The board copy is still from ${minutes} minutes ago${isStopped ? ', more than a day' : ''}. ${cause}. The board findings are as of then`,
      fix: 'See errors.log and fetch-failed-* in ~/.claude/scrum/log/',
      ...(isStopped ? { keySuffix: 'stopped' } : {}),
    }),
  ]
}

/**
 * B-TEAM-VALUE: the refresh fails because this team's `team.value` is not an option of the board's team field (the options were renamed, or the value is misspelled). High, from the
 * first failed refresh, naming the options: the board copy is not rewritten, and nothing else says so before B-SNAPSHOT-STALE.
 */
export function lintTeamValue(failure: RefreshFailure | null): readonly Finding[] {
  if (failure === null || failure.kind !== 'team-value') return []
  const { field = 'team', value = '', options = [] } = failure
  return [
    makeFinding({
      rule: 'B-TEAM-VALUE',
      subject: value,
      severity: 'high',
      message: `The refresh has failed since ${failure.at}: "${value}" (team.value) is not an option of the board's "${field}" field. The options are ${options.map((one) => `"${one}"`).join(', ')}. The board copy is not rewritten`,
      fix: 'Set team.value in the configuration to one of the options (the options may have been renamed), and the next refresh reads the board again',
    }),
  ]
}

/**
 * B-TEAM-VALUE-UNKNOWN: a team on this machine has used the board with a `team.value` that is not an option of the board's team field (as this team's last read saw them). The teams of a
 * machine share the board and the ledger of what they ask of it, so each team can say what the others' values would be checked against; a value in the ledger has been in use within
 * two hours. High: that team's refresh fails, and only its own `errors.log` says so. This team's own value is B-TEAM-VALUE.
 */
export function lintTeamValues(snapshot: Snapshot | null, teamsInUse: readonly string[], config: Config, now: Date): readonly Finding[] {
  const options = snapshot?.teamOptions
  // A copy that is stale has the options of a day the board may have changed since: it would name teams that have been put right.
  if (snapshot === null || options === undefined || isStale(snapshot, config, now)) return []
  return [...new Set(teamsInUse)]
    .filter((team) => team !== '' && team !== config.team?.value && !options.includes(team))
    .toSorted()
    .map((team) =>
      makeFinding({
        rule: 'B-TEAM-VALUE-UNKNOWN',
        subject: team,
        severity: 'high',
        message: `A team on this machine uses the board with team.value "${team}", which is not an option of the board's team field (${options.map((one) => `"${one}"`).join(', ')}), so its refresh fails`,
        fix: `Set team.value in the configuration of that team to one of the options, or add "${team}" to the board's field if it is a new team`,
      }),
    )
}
