import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { ticketWorkerNames } from '../tickets/worker-names.ts'
import { baseName } from '../usage/attribution.ts'
import type { StateMark } from './state-log.ts'
import type { MemberState } from './types.ts'

/** How many days a resident member may go with no session of its name before T-NO-SESSION says so. */
export const NO_SESSION_DAYS = 3

/**
 * T-NO-SESSION: a member on the team's list that is meant to be resident (not a ticket Worker) has no live session, and no session of its name was seen
 * on this machine for `NO_SESSION_DAYS` days, or ever (the state log keeps the sessions the hooks saw for 90 days). Medium: work assigned to it waits for nobody. It goes
 * away when a session of that name runs or the member is taken off the list; `scrum ack` holds it back for a member that is meant to be away.
 */
export function lintNoSession(members: readonly MemberState[], marks: readonly StateMark[], config: Config, now: Date): readonly Finding[] {
  const workers = ticketWorkerNames(config)
  const limit = now.getTime() - NO_SESSION_DAYS * 86_400_000
  return members.flatMap((member) => {
    if (member.state !== 'unknown' || !config.members.includes(member.name) || workers.has(member.name)) return []
    const seen = marks.filter((mark) => baseName(mark.name) === member.name).map((mark) => Date.parse(mark.at))
    const last = seen.length === 0 ? null : Math.max(...seen)
    if (last !== null && last > limit) return []
    const since = last === null ? 'no session of that name was ever seen on this machine' : `the last session of that name was seen ${Math.floor((now.getTime() - last) / 86_400_000)} days ago`
    return [
      makeFinding({
        rule: 'T-NO-SESSION',
        subject: member.name,
        severity: 'medium',
        message: `${member.name} is on the team's list but has no session: ${since}`,
        fix: `Start it (${SCRUM_CLI} member start ${member.name}), put it on standby (${SCRUM_CLI} member standby ${member.name}), or take it off \`members\` in the configuration`,
      }),
    ]
  })
}
