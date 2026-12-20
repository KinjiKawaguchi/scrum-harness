import { effectivePriority, itemsByRef } from '../board/priority.ts'
import { label } from '../board/rules.ts'
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { MemberState } from '../team/types.ts'
import type { TicketScope } from '../tickets/scope.ts'
import { staffingWaits, type ReadySince } from '../team/staffing.ts'
import { logError, readJson, writeJson, type Paths } from '../store.ts'
import { isFigureTime } from './figures.ts'
import type { FiguresTrust } from './node-proof.ts'

/** What a team's `view` says of the ready work that waited with nobody to hand it to (`needsMembers`, when `describe` lists it): at most this many issues. */
export const MAX_NEEDING = 100

export type NeedingIssue = { readonly ref: string; readonly priority?: string; readonly waitedHours: number }
export type NeedsMembers = { readonly since: string; readonly issues: readonly NeedingIssue[] }

/**
 * The ready, prioritized issues that have waited unassigned for `staffing.waitHours` or more while no member of the team is idle, the longest wait first, with when the
 * oldest was first seen ready: what `T-NEEDS-MEMBERS` says, for the node to show the unit above. Null when none (the member is left out of the `view`).
 */
export function needsMembersOf(snapshot: Snapshot, members: readonly MemberState[], config: Config, scope: TicketScope, readySince: ReadySince, now: Date): NeedsMembers | null {
  const waits = staffingWaits(snapshot, members, config, scope, readySince, now)
  const since = waits.flatMap(({ item }) => readySince[label(item)] ?? []).toSorted()[0]
  if (waits.length === 0 || since === undefined) return null
  const itemOf = itemsByRef(snapshot.items)
  const issues = waits.slice(0, MAX_NEEDING).map(({ item, hours }): NeedingIssue => {
    const priority = effectivePriority(item, itemOf)
    return { ref: label(item), ...(priority === null ? {} : { priority }), waitedHours: hours }
  })
  return { since, issues }
}

/**
 * What the node handed of a team below this team's unit (`needsMembersBelow`, when `describe` lists it): which team, since when its ready work has waited, how many issues
 * and how long the longest, and when the node got the view this is read from (`asOf`, to the second, in UTC): the copy it kept of a team on another node may be old. No
 * issue is named.
 */
export type NeedsBelow = { readonly team: string; readonly label: string; readonly since: string; readonly count: number; readonly longestWaitedHours: number; readonly asOf: string }

/** What was kept of the last `view` call: the harness's time, the entries (none when the call carried none), and whether the node's proof stood for the call. */
export type KeptNeedsBelow = { readonly receivedAt: string; readonly entries: readonly NeedsBelow[]; readonly isAuthenticated: boolean }

const TEAM = /^[a-z0-9][a-z0-9-]{0,39}$/
// A label is printed in a finding that an agent reads, so only plain characters go in.
const LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._:/()&+-]{0,79}$/u
const SINCE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/
const MOST_HOURS = 24 * 365 * 10
const MOST_COUNT = 100_000

/** How long a list the node handed counts: a node that stopped calling leaves no finding behind. */
export const NEEDS_BELOW_FRESH_MINUTES = 120

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isWhole = (value: unknown, most: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most

function entryOf(raw: unknown): NeedsBelow | null {
  if (!isRecord(raw) || Object.keys(raw).length !== 6) return null
  const { team, label: name, since, count, longestWaitedHours, asOf } = raw
  const isShaped = typeof team === 'string' && TEAM.test(team) && typeof name === 'string' && LABEL.test(name) && typeof since === 'string' && SINCE.test(since) && !Number.isNaN(Date.parse(since))
  if (!isShaped || !isWhole(count, MOST_COUNT) || count < 1 || !isWhole(longestWaitedHours, MOST_HOURS) || !isFigureTime(asOf)) return null
  return { team, label: name, since, count, longestWaitedHours, asOf }
}

/** The entries of a `needsMembersBelow` list, each team once; an entry that is not of the shape is left out. Null when it is not a list. */
export function belowOf(raw: unknown): readonly NeedsBelow[] | null {
  if (!Array.isArray(raw)) return null
  const entries = raw.slice(0, MAX_NEEDING).flatMap((one) => entryOf(one) ?? [])
  return entries.filter((entry, index) => entries.findIndex((other) => other.team === entry.team) === index)
}

/**
 * After a `view` call: keeps the teams it handed, and drops what was kept when it handed none (the node leaves the member out when no team below says it). A call whose
 * proof was asked for and did not stand changes nothing: it is no word of the node's. It never fails the call it rides on.
 */
export function noteNeedsBelow(call: object, deps: { readonly p: Paths; readonly now: Date }, trust: FiguresTrust): void {
  if (trust === 'refused') return
  try {
    const handed = (call as { readonly needsMembersBelow?: unknown }).needsMembersBelow
    const entries = handed === undefined ? [] : belowOf(handed)
    if (entries === null) return
    writeJson(deps.p.needsBelow, { receivedAt: deps.now.toISOString(), entries, ...(trust === 'proven' ? {} : { unauthenticated: true }) })
  } catch (error) {
    logError(deps.p, 'needs members below', error)
  }
}

/** What was kept, or null when nothing was, the file is not of the shape, or the node handed it longer ago than `NEEDS_BELOW_FRESH_MINUTES`. */
export function readNeedsBelow(p: Paths, now: Date): KeptNeedsBelow | null {
  const raw = readJson<unknown>(p.needsBelow, null)
  if (!isRecord(raw) || typeof raw.receivedAt !== 'string') return null
  const entries = belowOf(raw.entries)
  const age = now.getTime() - Date.parse(raw.receivedAt)
  if (entries === null || !(age <= NEEDS_BELOW_FRESH_MINUTES * 60_000)) return null
  return { receivedAt: raw.receivedAt, entries, isAuthenticated: raw.unauthenticated !== true }
}

/**
 * T-CHILD-NEEDS-MEMBERS: a team below this team's unit says that ready, prioritized work has waited unassigned and no member of that team is idle. Medium: adding members is
 * the work of the lead of the unit above, which reads this team's findings; the owner is not told. One finding for each team. It says as of when the node had the team's
 * view, since the copy of a team on another node may be old, and it goes when the node no longer hands the team.
 */
export function lintChildNeedsMembers(kept: KeptNeedsBelow | null): readonly Finding[] {
  if (kept === null) return []
  return kept.entries.map((entry) =>
    makeFinding({
      rule: 'T-CHILD-NEEDS-MEMBERS',
      subject: entry.team,
      severity: 'medium',
      minutes: entry.longestWaitedHours * 60,
      message: `${entry.label} (${entry.team}), a team below this one, has ${entry.count} ready, prioritized issue${entry.count === 1 ? '' : 's'} waiting unassigned since ${entry.since.slice(0, 16)}Z, the longest ${entry.longestWaitedHours} hours, and no member of it is idle. As of ${entry.asOf} (the time the node had its view; the node handed it to this team at ${kept.receivedAt.slice(0, 16)}Z)${kept.isAuthenticated ? '' : '. Unauthenticated: runtime.nodeProof is off, so nothing shows that the node handed it'}`,
      fix: 'Add members to that team (the `members` of its configuration) or move one from another team; this is the work of the lead of the unit above, and the owner is not asked. It goes when the node no longer says the team needs members',
    }),
  )
}
