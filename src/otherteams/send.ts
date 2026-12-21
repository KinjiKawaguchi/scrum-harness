import type { Config } from '../config.ts'
import type { Ports, SessionDirectory } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { siblingStateDirs } from '../tickets/epic-sharing.ts'
import { placementOf } from '../tickets/machines.ts'
import { oneLine, type MachineFinding } from './machines.ts'
import { findingsOfTeam, onceOnly } from './read.ts'

/** The high and medium findings of every team whose state folder is next to this team's, this team too. Read only: nothing is written into any folder. */
export function findingsOfMachine(p: Paths, now: Date, sessions: SessionDirectory): readonly MachineFinding[] {
  const shared = onceOnly(sessions)
  return siblingStateDirs(p.dir, true)
    .flatMap((dir) => findingsOfTeam(dir, now, shared))
    .map(({ team, finding }) => ({ team, rule: finding.rule, key: finding.key, subject: finding.subject, severity: finding.severity as 'high' | 'medium', message: finding.message, ...(finding.fix === undefined ? {} : { fix: finding.fix }) }))
}

/**
 * Tells the lead's team (`otherTeams.reportTo`) what the teams of this machine have found, by running `scrum other-teams report` there over ssh, once at each refresh,
 * the way the sessions of this machine are reported to the machine of a team's node. Nothing is sent when the team names no such place. The line to tell when it could
 * not be sent, else null: the lead then sees the machine as one that has not reported lately.
 */
export function sendMachineReport(p: Paths, config: Config, now: Date, machine: string, ports: Pick<Ports, 'remote' | 'sessions'>): string | null {
  const to = config.otherTeams?.reportTo
  if (to === undefined) return null
  const name = placementOf(machine, config.launch?.ticket?.machines ?? {}).name
  const result = ports.remote.run(to.ssh, [...(to.command ?? ['scrum']), 'other-teams', 'report'], JSON.stringify({ machine: name, findings: findingsOfMachine(p, now, ports.sessions) }))
  return result.isOk ? null : `the findings of the teams of this machine could not be reported to the lead's team: ${oneLine(result.output, 200)}`
}
