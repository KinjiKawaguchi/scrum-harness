import type { Config } from '../config.ts'
import { teamNamesOf } from '../config.ts'
import { readOrg, whyNotInOrg } from '../members/org-check.ts'
import type { Paths } from '../store.ts'

/** What `scrum request address` asks before a request is addressed to a name: the problem with it, or null when it can be addressed to it. */
export type AddresseeCheck = (name: string) => string | null

/**
 * The names a request can be addressed to: a member of the team (the lead, or one of `members`), and, when the harness has read the org definition and it has the team's
 * unit, an agent of that unit, since a request addressed to a name the definition lacks is the finding R-AGENT-REMOVED again.
 */
export function addresseeCheckOf(p: Paths, config: Config | null): AddresseeCheck {
  if (config === null) return () => 'there is no configuration, so the names of the team are not known'
  return (name) => (teamNamesOf(config).includes(name) ? whyNotInOrg(readOrg(p.talk, config), name) : `${name} is not a member of this team (the lead, or one of the members of the configuration)`)
}
