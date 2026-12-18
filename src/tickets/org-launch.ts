import { talkOf } from '../agency-runtime/config.ts'
import type { Config } from '../config.ts'
import { readOrg, whyNotInOrg, type OrgReading } from '../members/org-check.ts'

/**
 * Why nothing of the team can be launched as the definition places it, or null when the definition is read and has the team's unit. While `runtime.talk` is on the
 * node passes the team a signed definition, so one that is missing, or whose newest version does not verify, is not taken as leave to launch anyone: a file of junk
 * written as the next version would otherwise turn every refusal off. With `runtime.talk` off there is no definition to be had, and nothing is refused.
 */
function unplaceable(config: Config, reading: OrgReading): string | null {
  if (reading.kind === 'unread') return talkOf(config) === null ? null : `the org definition cannot be read: ${reading.why}`
  if (reading.definition.units.some((unit) => unit.id === reading.unit)) return null
  return `the org definition does not have the unit ${reading.unit} (definition version ${reading.definition.version}), so it places no one in this team`
}

/**
 * Why a ticket session may not be launched as the org definition places its names, or null. Who belongs to which team is the signed definition's to say, not the
 * configuration's: the session runs as the team's Worker (`launch.ticket.agent`) and works for the member who starts it (`--as`, the dispatch's `as`, or the member
 * a record kept), and each must be an agent of this team's unit, or of a unit it speaks for. The line names the unit, and the team, the definition places it in.
 * Only a launch is refused: a session that runs already is left running, and M-ORG-MEMBER-MISSING reports its Worker.
 */
export function orgLaunchRefusal(config: Config, talkDir: string, names: readonly string[]): string | null {
  const reading = readOrg(talkDir, config)
  const unreadable = unplaceable(config, reading)
  if (unreadable !== null) return unreadable
  const reasons = [...new Set(names)].flatMap((name) => {
    const why = whyNotInOrg(reading, name)
    return why === null ? [] : [why]
  })
  return reasons.length === 0 ? null : `the org definition does not place it in this team: ${reasons.join('; ')}`
}
