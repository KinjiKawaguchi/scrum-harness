import type { Config } from '../config.ts'
import type { SessionDirectory } from '../ports/index.ts'
import { type Paths } from '../store.ts'
import { siblingStateDirs } from '../tickets/epic-sharing.ts'
import type { MachineFinding } from './machines.ts'
import { findingsOfTeam, onceOnly } from './read.ts'

/**
 * `scrum other-teams`: the high and medium findings of every team whose state folder is next to this team's, this team's too, as a JSON list. It is what the lead of
 * another machine asks over ssh (`otherTeams.machines`). Read only: nothing is written into any folder.
 */
export function otherTeamsCommand(p: Paths, _config: Config, now: Date, sessions: SessionDirectory): string {
  const shared = onceOnly(sessions)
  const found: readonly MachineFinding[] = siblingStateDirs(p.dir, true)
    .flatMap((dir) => findingsOfTeam(dir, now, shared))
    .map(({ team, finding }) => ({ team, rule: finding.rule, key: finding.key, subject: finding.subject, severity: finding.severity as 'high' | 'medium', message: finding.message, ...(finding.fix === undefined ? {} : { fix: finding.fix }) }))
  return JSON.stringify(found)
}
