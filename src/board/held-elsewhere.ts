import { shortRepo, type Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { ELSEWHERE_ENTRY_MINUTES, type KeptElsewhere } from '../agency-runtime/tickets-elsewhere.ts'
import { fixWith, label } from './rules.ts'
import type { BoardItem, Snapshot } from './types.ts'

/**
 * What other teams of the org say their live agents hold, as claims by item. A claim is the word of that team's runtime, which is trusted for its own reports only, so it
 * clears nothing by itself: it moves an In Progress item that has no assignee out of the rule about the assignee (`B-DOING-NO-ASSIGNEE`) into a finding of its own that
 * names the team (`B-DOING-HELD-ELSEWHERE`). An item that has an assignee is this team's own to answer for, and no claim reaches it.
 */
export type Claim = { readonly team: string; readonly asOf: string }
export type Elsewhere = { readonly claims: ReadonlyMap<string, readonly Claim[]>; readonly isPartial: boolean; readonly isAuthenticated: boolean }

const MINUTE_MS = 60_000

/** The claims that count now: an entry counts for `ELSEWHERE_ENTRY_MINUTES` after the time the node says it read the view of the team. */
export function claimsOf(kept: KeptElsewhere | null, now: Date): Elsewhere | null {
  if (kept === null) return null
  const claims = new Map<string, Claim[]>()
  for (const entry of kept.entries) {
    if (!(now.getTime() - Date.parse(entry.asOf) <= ELSEWHERE_ENTRY_MINUTES * MINUTE_MS)) continue
    claims.set(entry.ticket, [...(claims.get(entry.ticket) ?? []), { team: entry.team, asOf: entry.asOf }])
  }
  return { claims, isPartial: kept.isPartial, isAuthenticated: kept.isAuthenticated }
}

const isDoingIssue = (item: BoardItem, config: Config): boolean => item.kind === 'issue' && item.state === 'OPEN' && item.status === config.statuses.doing

/**
 * Whether the label names one item of the board. A claim names an item by the short name of its repository, so when two repositories of the board share a short name the claim
 * could be about either: it is then taken as about neither.
 */
function isUnambiguous(item: BoardItem, items: readonly BoardItem[], config: Config): boolean {
  const named = label(item)
  const repos = new Set(items.filter((other) => label(other) === named).map((other) => other.repo))
  return repos.size <= 1 && config.repos.filter((repo) => shortRepo(repo) === shortRepo(item.repo)).length <= 1
}

/**
 * The In Progress issues with no assignee that another team claims and that nothing else already accounts for: not an item of an author the board's rules leave out, and not one
 * that `held` (the items a running session works on, here or on another machine) names, which the rules about the assignee leave out already.
 */
function claimedItems(snapshot: Snapshot | null, config: Config, elsewhere: Elsewhere | null, held: ReadonlySet<string>): readonly BoardItem[] {
  if (elsewhere === null) return []
  const items = snapshot?.items ?? []
  return items.filter((item) => isDoingIssue(item, config) && item.assignee === null && !config.excludeAuthors.includes(item.author ?? '') && !held.has(label(item)) && elsewhere.claims.has(label(item)) && isUnambiguous(item, items, config))
}

/** The labels of the items that claims leave out of B-DOING-NO-ASSIGNEE: an item with no assignee that another team claims. An item that has an assignee is never in it. */
export const claimedLeftOut = (snapshot: Snapshot | null, config: Config, elsewhere: Elsewhere | null, held: ReadonlySet<string> = new Set()): ReadonlySet<string> => new Set(claimedItems(snapshot, config, elsewhere, held).map(label))

/**
 * B-DOING-HELD-ELSEWHERE: an In Progress issue with no assignee that a live agent of another team says it holds. It is the word of that team's runtime: the finding names the
 * team and as of when, and says what to do about the board's field. Low, since the item is said to be worked on, and it goes when the node no longer lists the ticket.
 */
export function lintHeldElsewhere(snapshot: Snapshot | null, config: Config, elsewhere: Elsewhere | null, held: ReadonlySet<string> = new Set()): readonly Finding[] {
  return claimedItems(snapshot, config, elsewhere, held).flatMap((item) => {
    const claims = elsewhere?.claims.get(label(item)) ?? []
    const says = claims.map((claim) => `${claim.team} (as of ${claim.asOf.slice(0, 16)}Z)`).join(', ')
    return [
      makeFinding({
        rule: 'B-DOING-HELD-ELSEWHERE',
        subject: label(item),
        severity: 'low',
        message: `${label(item)} is In Progress with no assignee, and a live agent of ${says} says it holds it. That is the word of ${claims.length === 1 ? 'that team\'s runtime' : 'those teams\' runtimes'}${elsewhere?.isAuthenticated === true ? '' : ', which the node did not vouch for in the call'}; nobody on this team is assigned to it`,
        fix: fixWith(config, item, 'setAssignee', '<assignee>', 'Assign it to whoever works on it, or move it back to Backlog if nobody does'),
      }),
    ]
  })
}

/** The note a finding about an item that nobody on this team is assigned to carries when the node's list may have been cut, so that "nobody holds it" is not read from it. */
export const CUT_NOTE = " (the node's list of tickets other teams hold was cut at its limit, so another team may hold it)"
