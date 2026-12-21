import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { ticketWorkerNames } from '../tickets/worker-names.ts'
import { baseName } from '../usage/attribution.ts'
import type { StateMark } from './state-log.ts'
import type { MemberState } from './types.ts'

/** How many hours a resident member may go with no session of its name before T-NO-SESSION says so. */
export const NO_SESSION_HOURS = 24

/** The longest an acknowledgement of T-NO-SESSION lasts (hours): a resident member that has no session for a whole day is already in a wrong state, and it is looked at again each day. */
export const NO_SESSION_ACK_HOURS = 24

/** Why an acknowledgement of T-NO-SESSION is not taken, or null: it lasts at most `NO_SESSION_ACK_HOURS`. */
export const noSessionAckRefusal = (durationMs: number): string | null =>
  durationMs > NO_SESSION_ACK_HOURS * 3_600_000 ? `A T-NO-SESSION acknowledgement lasts at most ${NO_SESSION_ACK_HOURS} hours (up to --for ${NO_SESSION_ACK_HOURS}h)` : null

/**
 * T-NO-SESSION: a member on the team's list that is meant to be resident (not a ticket Worker, and not the lead, which the finding is told to) has no live session, and no session of its name was seen
 * on this machine for `NO_SESSION_HOURS` hours, or ever (the state log keeps the sessions the hooks saw for 90 days). Medium: work assigned to it waits for nobody. It goes
 * away when a session of that name runs or the member is taken off the list; `scrum ack` holds it back for a member that is meant to be away.
 */
export function lintNoSession(members: readonly MemberState[], marks: readonly StateMark[], config: Config, now: Date): readonly Finding[] {
  const workers = ticketWorkerNames(config)
  const limit = now.getTime() - NO_SESSION_HOURS * 3_600_000
  return members.flatMap((member) => {
    if (member.state !== 'unknown' || !config.members.includes(member.name) || member.name === config.techlead || workers.has(member.name)) return []
    const seen = marks.filter((mark) => baseName(mark.name) === member.name).map((mark) => Date.parse(mark.at))
    const last = seen.length === 0 ? null : Math.max(...seen)
    if (last !== null && last > limit) return []
    const since = last === null ? 'no session of that name was ever seen on this machine' : `the last session of that name was seen ${Math.floor((now.getTime() - last) / 3_600_000)} hours ago`
    return [
      makeFinding({
        rule: 'T-NO-SESSION',
        subject: member.name,
        severity: 'medium',
        message: `${member.name} is on the team's list but has no session: ${since}`,
        fix: `Start it (${SCRUM_CLI} member start ${member.name}), or take it off \`members\` in the configuration; if it is away on purpose: ${SCRUM_CLI} ack T-NO-SESSION ${member.name} --for ${NO_SESSION_ACK_HOURS}h --reason "<why>"`,
      }),
    ]
  })
}
