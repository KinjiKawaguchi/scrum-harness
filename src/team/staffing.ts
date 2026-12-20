import { effectivePriority, itemsByRef } from '../board/priority.ts'
import { label } from '../board/rules.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { candidatesFor } from '../dispatch/choose.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { orgUnitOf } from '../members/org-check.ts'
import type { TicketScope } from '../tickets/scope.ts'
import type { MemberState } from './types.ts'

/**
 * T-NEEDS-MEMBERS: ready, prioritized work waits unassigned and no member of the team is idle to take it. The team's lead is told to add members; the team has too few.
 * It is what no finding of a member can say: a team with an empty roster has no member whose idleness would be reported, and its work waits without a word.
 *
 * Ready is what the dispatch would hand to a member that has no work: open, not blocked (by an issue, an unanswered request, or the board's reason), unassigned, in Next or in Backlog,
 * not a release or skipped by label, and not an epic of sub-issues. It has a priority that is not `deferred` (unprioritized and deferred work is left out, as the dispatch
 * leaves it out), and it is work the team's tickets could take: for a team made for one Epic, only a child of that Epic, and nothing while another team names the same Epic
 * (`TicketScope`, the one the ticket start asks too). The wait counts from when the harness first saw the issue ready (`ReadySince`), since the board does not say when an issue became ready.
 */

/** How long ready work waits unassigned before the lead is told, in hours, when the configuration does not say. `staffing.waitHours` of 0 turns the finding off. */
export const DEFAULT_WAIT_HOURS = 24

/** When each issue that is ready now was first seen ready (ISO 8601), by reference. An issue that is not ready any more is not in it. */
export type ReadySince = Readonly<Record<string, string>>

const NOBODY = '\u0000nobody'

/** The hours ready work waits before the lead is told: `staffing.waitHours`, else 24; 0 is off. A value that is not a number of hours (negative, not finite) is the default. */
export function waitHoursOf(config: Config): number {
  const hours = config.staffing?.waitHours
  return typeof hours === 'number' && Number.isFinite(hours) && hours >= 0 ? hours : DEFAULT_WAIT_HOURS
}

/** The issues that are ready and prioritized and that nobody has: the ones a member with no work would be handed. */
export function readyUnassigned(snapshot: Snapshot, config: Config, scope: TicketScope): readonly BoardItem[] {
  const itemOf = itemsByRef(snapshot.items)
  return candidatesFor(snapshot, NOBODY, config)
    .filter(({ tier, item }) => (tier === 3 || tier === 4) && effectivePriority(item, itemOf) !== null && scope(item, itemOf))
    .map(({ item }) => item)
}

/** The record after a read of the board: an issue ready before keeps the time it was first seen; one ready now is added at `now`; one no longer ready is dropped. The same record when nothing changed. */
export function noteReadySince(before: ReadySince, snapshot: Snapshot, config: Config, scope: TicketScope, now: Date): ReadySince {
  const refs = readyUnassigned(snapshot, config, scope).map(label)
  const next = Object.fromEntries(refs.map((ref) => [ref, before[ref] ?? now.toISOString()]))
  const isSame = Object.keys(next).length === Object.keys(before).length && refs.every((ref) => before[ref] === next[ref])
  return isSame ? before : next
}

export type StaffingWait = { readonly item: BoardItem; readonly hours: number }

/** The ready issues that have waited `waitHours` or more, the longest wait first; none while a member of the team is idle, or when the finding is off. */
export function staffingWaits(snapshot: Snapshot, members: readonly MemberState[], config: Config, scope: TicketScope, readySince: ReadySince, now: Date): readonly StaffingWait[] {
  const limit = waitHoursOf(config)
  if (limit === 0 || members.some((member) => config.members.includes(member.name) && member.state === 'idle')) return []
  return readyUnassigned(snapshot, config, scope)
    .flatMap((item): StaffingWait[] => {
      const since = readySince[label(item)]
      const hours = since === undefined ? 0 : Math.floor((now.getTime() - Date.parse(since)) / 3_600_000)
      return since !== undefined && hours >= limit ? [{ item, hours }] : []
    })
    .toSorted((a, b) => b.hours - a.hours)
}

const NAMED = 5

/** The issues of a finding or a message: reference, priority and how long each waited, and how many more there are. */
export function waitsNamed(waits: readonly StaffingWait[], snapshot: Snapshot): string {
  const itemOf = itemsByRef(snapshot.items)
  const more = waits.length > NAMED ? ` and ${waits.length - NAMED} more` : ''
  return `${waits.slice(0, NAMED).map(({ item, hours }) => `${label(item)} [${effectivePriority(item, itemOf)}] (${hours} h)`).join(', ')}${more}`
}

/** The team the work waits in, as the lead knows it: the unit of the org definition, else the lead's own name. */
export const teamNameOf = (config: Config): string => orgUnitOf(config) ?? config.techlead

/** The words of the finding: which team, which issues, how long, and what to do. */
export function staffingText(config: Config, waits: readonly StaffingWait[], snapshot: Snapshot): string {
  const limit = waitHoursOf(config)
  return `Add members to ${teamNameOf(config)}: ${waits.length} ready, prioritized issue${waits.length === 1 ? ' has' : 's have'} waited unassigned for ${limit} hours or more and no member of the team is idle: ${waitsNamed(waits, snapshot)}. Add or move a member within your delegation, or file a request if the owner's hands are needed (a key's grant, say).`
}

export function lintStaffing(snapshot: Snapshot | null, members: readonly MemberState[], config: Config, scope: TicketScope, readySince: ReadySince, now: Date): readonly Finding[] {
  if (snapshot === null) return []
  const waits = staffingWaits(snapshot, members, config, scope, readySince, now)
  if (waits.length === 0) return []
  return [
    makeFinding({
      rule: 'T-NEEDS-MEMBERS',
      subject: teamNameOf(config),
      severity: 'medium',
      minutes: (waits[0]?.hours ?? 0) * 60,
      message: staffingText(config, waits, snapshot),
      fix: 'Add members to the team (the `members` of its configuration), or move one from another team, or file a request when the owner\'s hands are needed; once a member is idle, or the issues are taken, this finding goes away',
    }),
  ]
}
