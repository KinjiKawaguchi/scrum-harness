import type { Config } from '../config.ts'
import { readOrg, whyNotInOrg } from '../members/org-check.ts'

/**
 * Why a ticket session may not be launched as the org definition places its names, or null. Who belongs to which team is the signed definition's to say, not the
 * configuration's: the session runs as the team's Worker (`launch.ticket.agent`) and works for the member who starts it (`--as`, the dispatch's `as`, or the member
 * a record kept), and each must be an agent of this team's unit, or of a unit it speaks for. The line names the unit, and the team, the definition places it in.
 * Nothing is refused when the definition is not read or lacks the team's unit (findings of their own, M-ORG-UNREAD and M-ORG-UNIT-MISSING), as for `scrum member
 * start`. Only a launch is refused: a session that runs already is left running, and M-ORG-MEMBER-MISSING reports its Worker.
 */
export function orgLaunchRefusal(config: Config, talkDir: string, names: readonly string[]): string | null {
  const reading = readOrg(talkDir, config)
  const reasons = [...new Set(names)].flatMap((name) => {
    const why = whyNotInOrg(reading, name)
    return why === null ? [] : [why]
  })
  return reasons.length === 0 ? null : `the org definition does not place it in this team: ${reasons.join('; ')}`
}
