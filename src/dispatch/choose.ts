import { isBlocked } from '../board/blocked.ts'
import { label } from '../board/rules.ts'
import { countDoing } from '../board/commands.ts'
import { effectivePriority, itemsByRef, priorityRank } from '../board/priority.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { dispatchOf, isAssignedTo, type Config } from '../config.ts'

/** 1: In Next and assigned to that person. 2: In Backlog and assigned to that person. 3: In Next and unassigned. 4: In Backlog and unassigned. */
export type Tier = 1 | 2 | 3 | 4

export type ChooseResult =
  | { readonly kind: 'chosen'; readonly item: BoardItem; readonly tier: Tier }
  | { readonly kind: 'none'; readonly reason: 'wip-limit' | 'no-candidate' }

/** Open issues (excluding those by excluded authors). Shared by the hand-over candidates and the way Epic children are counted */
export function isOpenIssue(item: BoardItem, config: Config): boolean {
  return item.kind === 'issue' && item.state === 'OPEN' && item.number !== null && !config.excludeAuthors.includes(item.author ?? '')
}

/** The tier of an issue that can be handed over. One that is blocked (see `isBlocked`: an empty reason is not a block) or is assigned to someone else is not handed over. */
function tierOf(item: BoardItem, member: string, config: Config): Tier | null {
  if (isBlocked(item, config)) return null
  const isUnassigned = item.assignee === null || item.assignee === ''
  if (item.status === config.statuses.next && isAssignedTo(item.assignee, member)) return 1
  if (item.status === config.statuses.backlog && isAssignedTo(item.assignee, member)) return 2
  if (item.status === config.statuses.next && isUnassigned) return 3
  if (item.status === config.statuses.backlog && isUnassigned) return 4
  return null
}

/**
 * Whether the priority keeps an issue from being handed over: `deferred` always, and none when `dispatch.unprioritized` is `skip`, or when `needsPriority` (an unassigned
 * issue in Backlog: nobody put it in Next to say it is wanted).
 */
export function isHeldByPriority(priority: string | null, needsPriority: boolean, config: Config): boolean {
  return priority === 'deferred' || (priority === null && (needsPriority || dispatchOf(config).unprioritized === 'skip'))
}

/** Whether an issue is an epic: one with sub-issues, which nobody works on itself. */
const isEpicIssue = (item: BoardItem): boolean => item.subIssues !== undefined && item.subIssues > 0

/** An issue whose title starts with release/<number>. Release issues are cut out by hand, so they do not fit the base of the handover text and are excluded from hand-over. */
const RELEASE_TITLE = /^release\/\d+/

export function isReleaseIssue(item: BoardItem): boolean {
  return RELEASE_TITLE.test(item.title)
}

export function hasSkipLabel(item: BoardItem, config: Config): boolean {
  const skip = dispatchOf(config).skipLabels
  return (item.labels ?? []).some((name) => skip.includes(name))
}

/** Per Epic, the number of people who have In Progress issues. An issue with no parent is lined up as 0 people. */
function peoplePerEpic(snapshot: Snapshot, config: Config): ReadonlyMap<string, number> {
  const doing = snapshot.items.filter((item) => isOpenIssue(item, config) && item.status === config.statuses.doing && item.epic)
  const people = new Map<string, Set<string>>()
  doing.forEach((item) => {
    const set = people.get(item.epic ?? '') ?? new Set<string>()
    set.add(item.assignee ?? '')
    people.set(item.epic ?? '', set)
  })
  return new Map([...people].map(([epic, set]) => [epic, set.size]))
}

/**
 * That person's In Progress issue that is not blocked (see `isBlocked`), and not one they wait for (`waited`). If there is one, no new issue is handed over, and the member is nudged to advance it.
 * If there are several, the one with the smallest number.
 */
export function ownDoingIssue(snapshot: Snapshot, member: string, config: Config, waited: ReadonlySet<string> = new Set()): BoardItem | null {
  const own = snapshot.items.filter(
    (item) => isOpenIssue(item, config) && item.status === config.statuses.doing && isAssignedTo(item.assignee, member) && !isBlocked(item, config) && !waited.has(label(item)),
  )
  return own.toSorted((a, b) => (a.number ?? 0) - (b.number ?? 0))[0] ?? null
}

/** How to compare the "order" field. Smaller comes first, and those with an empty field go last. */
export function compareOrder(a: number | null | undefined, b: number | null | undefined): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return a - b
}

/**
 * The issues that can be handed to a member, best first, whatever the number of issues In Progress. Whether an issue is ready is read from facts and not from the stage
 * a person set: an open issue that is not blocked, not a release or skipped by label, and not an epic, is a candidate when it is unassigned (in Next, or in Backlog when
 * it has a priority that is not `deferred`) or the member's own. Next comes before Backlog, each by priority; an unprioritized issue in Next is handed over last, or not
 * at all with `dispatch.unprioritized` at `skip`; one in Backlog needs a priority, since nobody put it in Next to say it is wanted.
 */
export function candidatesFor(snapshot: Snapshot, member: string, config: Config, waited: ReadonlySet<string> = new Set()): readonly { readonly item: BoardItem; readonly tier: Tier }[] {
  const load = peoplePerEpic(snapshot, config)
  const itemOf = itemsByRef(snapshot.items)
  const candidates = snapshot.items
    .filter((item) => isOpenIssue(item, config) && item.repo === config.defaultRepo && !hasSkipLabel(item, config) && !isReleaseIssue(item) && !waited.has(label(item)))
    .flatMap((item) => {
      const tier = tierOf(item, member, config)
      const priority = effectivePriority(item, itemOf)
      const isUnassignedTier = tier === 3 || tier === 4
      const isHeld = isHeldByPriority(priority, tier === 4, config) || (isUnassignedTier && isEpicIssue(item))
      return tier === null || isHeld ? [] : [{ item, tier, rank: priorityRank(priority) }]
    })
  return candidates
    .toSorted(
      (a, b) =>
        a.tier - b.tier ||
        a.rank - b.rank ||
        compareOrder(a.item.order, b.item.order) ||
        (load.get(a.item.epic ?? '') ?? 0) - (load.get(b.item.epic ?? '') ?? 0) ||
        (a.item.number ?? 0) - (b.item.number ?? 0),
    )
    .map(({ item, tier }) => ({ item, tier }))
}

/** The order of issues to hand over: tier, the effective priority (highest first; none after low, or not handed over when `dispatch.unprioritized` is `skip`; deferred is never handed over), the board's "order" (smaller first, none last), Epics with fewer people working, then number. */
export function chooseNext(snapshot: Snapshot, member: string, config: Config, waited: ReadonlySet<string> = new Set()): ChooseResult {
  // In Progress is counted the same way as the guard before a write (checkGuard). In Progress by excluded authors (a different development party) is also counted
  if (countDoing(snapshot, config) >= config.wipLimit) return { kind: 'none', reason: 'wip-limit' }
  const first = candidatesFor(snapshot, member, config, waited)[0]
  return first === undefined ? { kind: 'none', reason: 'no-candidate' } : { kind: 'chosen', item: first.item, tier: first.tier }
}
