import { effectivePriority, itemsByRef } from '../board/priority.ts'
import { label } from '../board/rules.ts'
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { candidatesFor } from '../dispatch/choose.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { Standby } from '../members/standby.ts'
import { isReader } from '../readergate/rules.ts'
import type { TicketScope } from '../tickets/scope.ts'
import type { MemberState } from './types.ts'

/** How long a member idles, or stands by, with ready work waiting before it is reported. */
export const READY_IDLE_MINUTES = 30

/** The most issues a finding names; the rest are counted. */
const NAMED = 5

const minutesSince = (since: string, now: Date): number => Math.floor((now.getTime() - Date.parse(since)) / 60_000)

/** What one ready issue is called in a finding: its reference and its priority (the board's own word, or the epic's), or none. */
function named(item: Snapshot['items'][number], itemOf: ReturnType<typeof itemsByRef>): string {
  const priority = effectivePriority(item, itemOf)
  return `${label(item)}${priority === null ? '' : ` [${priority}]`}`
}

/**
 * The ready issues of a member, best first: what the dispatch would hand to it (see `lintReadyWaits`), epics with sub-issues left out, and only work in the team's `scope`
 * (not another team's Epic, not an item a running session works on).
 */
export function readyFor(snapshot: Snapshot, member: string, config: Config, scope: TicketScope): readonly Snapshot['items'][number][] {
  const itemOf = itemsByRef(snapshot.items)
  return candidatesFor(snapshot, member, config)
    .filter(({ item }) => (item.subIssues === undefined || item.subIssues === 0) && scope(item, itemOf))
    .map(({ item }) => item)
}

/** The first issues of `ready` as a finding or a message names them (reference and priority), and how many more there are. */
export function readyNamed(snapshot: Snapshot, ready: readonly Snapshot['items'][number][]): string {
  const itemOf = itemsByRef(snapshot.items)
  const more = ready.length > NAMED ? ` and ${ready.length - NAMED} more` : ''
  return `${ready.slice(0, NAMED).map((item) => named(item, itemOf)).join(', ')}${more}`
}

/**
 * T-READY-WAITS: a member has been idle, or on standby, for 30 minutes or more while issues it could take are ready. Ready is what the dispatch would hand to
 * that member: open, not blocked, not an epic's release or skipped by label, in Next and assigned to it or unassigned (or in Backlog and assigned to it), not
 * deferred, on the team's part of the board; they are named in the board's order (the highest priority first). Medium: the lead either gives the member work
 * or states why not, and a standby's reason (the budget, the order of reviews) is shown next to the work so that it is a stated choice and not a silence.
 * Work that is not the team's to hand out is not counted (`workScope`: another team's Epic, an item a running session works on). A reader (`readerGate.readers`) on standby is
 * not reported: its standby is the lead's word that it reads and does not take tickets, and a reader that is no longer on standby is asked as any member is.
 * It is the finding of a member whose T-IDLE is not raised (on standby, or acknowledged); `skip` holds the names of members that have one, or are stuck, or are held.
 */
export function lintReadyWaits(members: readonly MemberState[], standby: readonly Standby[], snapshot: Snapshot | null, config: Config, scope: TicketScope, now: Date, skip: ReadonlySet<string>): readonly Finding[] {
  if (snapshot === null) return []
  return members.flatMap((member): readonly Finding[] => {
    if (member.state !== 'idle' || member.since === null || skip.has(member.name)) return []
    const reason = standby.find((one) => one.name === member.name)?.reason
    if (reason !== undefined && isReader(config, member.name)) return []
    const minutes = minutesSince(member.since, now)
    if (minutes < READY_IDLE_MINUTES) return []
    const ready = readyFor(snapshot, member.name, config, scope)
    if (ready.length === 0) return []
    return [
      makeFinding({
        rule: 'T-READY-WAITS',
        subject: member.name,
        severity: 'medium',
        minutes,
        message: `${member.name} has been ${reason === undefined ? 'idle' : `on standby (${reason}) and idle`} for ${minutes} minutes while ${ready.length} ready issue${ready.length === 1 ? ' waits' : 's wait'}: ${readyNamed(snapshot, ready)}`,
        fix: `Assign one with SendMessage${reason === undefined ? '' : `, or end the standby with ${SCRUM_CLI} member standby ${member.name} --off`}; if the work waits on purpose (the budget, the order of reviews), say so in the standby reason`,
        keySuffix: member.since,
      }),
    ]
  })
}
