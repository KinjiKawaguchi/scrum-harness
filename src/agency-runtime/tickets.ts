import { effectivePriority, itemsByRef, priorityRank } from '../board/priority.ts'
import { label } from '../board/rules.ts'
import { readWholeCopy } from '../board/shared.ts'
import { isRefreshDue, loadSnapshot } from '../board/snapshot.ts'
import { isOwn } from '../board/team-scope.ts'
import type { BoardItem } from '../board/types.ts'
import type { Config } from '../config.ts'
import { createTicketOf } from './config.ts'
import { assigneesOf, canChangeAssignee, canChangeStatus, isSeenName, statusOf } from './task-state.ts'
import type { RuntimeDeps } from './handle.ts'
import { isTarget } from './request.ts'
import type { Epic } from './bindings/Epic.js'
import type { RuntimeError, Ticket, Tickets, TicketsRequest } from './types.ts'

/** The place for a ticket in no epic, as `Tickets.createWith` gives it. An epic's is its own reference, which always holds a `#`, so the two never meet. */
export const NEW_TICKET_TARGET = 'new'

/** The labels that more than one of the items have: a reference names no one of them, since it drops the owner of the repository (`acme/app#2` and `bob/app#2` are both `app#2`). */
const sharedLabels = (items: readonly BoardItem[]): ReadonlySet<string> => new Set([...Map.groupBy(items, label)].filter(([, same]) => same.length > 1).map(([name]) => name))

/** The one item of the board that a reference names, or undefined when there is none or when more than one has it (then it is not told apart, and it is no target). */
export function itemNamed(items: readonly BoardItem[], ref: string): BoardItem | undefined {
  const same = items.filter((item) => label(item) === ref)
  return same.length === 1 ? same[0] : undefined
}

/** What a team's tickets say, with the places a ticket may be made (`createWith`, given only while the runtime lists `createTicket`) and moved (`moveWith`, given only while it lists `moveTicket`): the contract's own type. */
export type TicketsAnswer = Tickets

/** The limits of an answer, as the contract has them: a node refuses an answer beyond them whole. */
export const MOST_EPICS = 500
export const MOST_TICKETS = 5000
export const MOST_PULL_REQUESTS = 50
export const MOST_TEXT = 200

/** A done ticket in no epic is listed only for this long after it closed: older ones are history, and a long-lived board holds thousands of them. */
export const DONE_WITHOUT_EPIC_DAYS = 14

/** At most `MOST_TEXT` characters (code points, so no character is cut in two). */
const clip = (text: string): string => (text.length <= MOST_TEXT ? text : [...text].slice(0, MOST_TEXT).join(''))

const compareRefs = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })

/** An item of the board that is a ticket: an issue (not a pull request or a draft) that the team's configuration does not leave out. */
const isTicket = (item: BoardItem, config: Config): boolean => item.kind === 'issue' && item.number !== null && !config.excludeAuthors.includes(item.author ?? '')

/** The open pull requests that name the ticket as the issue they close, as GitHub names them. */
function pullRequestsOf(ref: string, openByIssue: ReadonlyMap<string, readonly BoardItem[]>): Ticket['pullRequests'] {
  return (openByIssue.get(ref) ?? [])
    .flatMap((pr) => (pr.number === null || pr.number < 1 || !/^[^/\s]+\/[^/\s]+$/.test(pr.repo) ? [] : [{ repo: pr.repo, number: pr.number, title: clip(pr.title) }]))
    .toSorted((a, b) => a.repo.localeCompare(b.repo, 'en') || a.number - b.number)
    .filter((pr, index, all) => index === 0 || pr.repo !== all[index - 1]?.repo || pr.number !== all[index - 1]?.number)
    .slice(0, MOST_PULL_REQUESTS)
}

/** Whether the board's team field of an item is empty: no team's, or a board without the field. */
const hasNoTeam = (item: BoardItem): boolean => item.team === undefined || item.team === null || item.team === ''

/** Whether a ticket in no epic is listed: an open one always, a done one for `DONE_WITHOUT_EPIC_DAYS` after it closed (one whose close time is not known is kept, since it cannot be dated). */
function isListedWithoutEpic(item: BoardItem, config: Config, now: Date): boolean {
  if (statusOf(item, config) !== 'done' || item.closedAt === undefined) return true
  const closed = Date.parse(item.closedAt)
  return Number.isNaN(closed) || now.getTime() - closed <= DONE_WITHOUT_EPIC_DAYS * 24 * 60 * 60 * 1000
}

/**
 * The tickets the team answers for (with `prioritizeWith` when `canPrioritize`, and `moveWith` when `canMove`), from the whole board (every team's items): the epics whose Team is the team's with every child, and the team's open tickets in no epic, with the done ones that closed in the last `DONE_WITHOUT_EPIC_DAYS` days.
 * `now` is the time of the request, which the age of a done ticket is counted to.
 */
export function ticketsOf(items: readonly BoardItem[], config: Config, org: string, team: string, generatedAt: string, canPrioritize = false, now: Date = new Date(generatedAt), canCreate = false, canMove = false, changes: { readonly status?: boolean; readonly assign?: boolean } = {}): TicketsAnswer | RuntimeError {
  const itemOf = itemsByRef(items)
  const tickets = items.filter((item) => isTicket(item, config))
  const refs = new Set(tickets.map(label))
  // A reference that two items share names neither as a target: `prioritizeWith` and `moveWith` are left out, so the node never offers it, and the ops answer 404.
  const shared = sharedLabels(items)
  /** The epic at the top of an item's chain of parents that are on the board, or null when it has no parent on the board. */
  const rootOf = (item: BoardItem): string | null => {
    const chain: string[] = []
    for (let parent = item.epic; parent !== undefined && parent !== null && refs.has(parent) && !chain.includes(parent); parent = itemOf(parent)?.epic) chain.push(parent)
    return chain.at(-1) ?? null
  }
  const openByIssue = Map.groupBy(
    items.filter((item) => item.kind === 'pr' && item.state === 'OPEN' && item.closes !== undefined),
    (item) => item.closes as string,
  )
  const ticketOf = (item: BoardItem): Ticket => {
    const ref = label(item)
    const priority = item.priority ?? undefined
    const effective = effectivePriority(item, itemOf) ?? undefined
    // `setStatus` and `assign` are for an open task the team owns (another team's is changed by that team's owner), with a holder `seen` can carry.
    const isChangeable = item.state === 'OPEN' && owns(item) && isTarget(ref) && !shared.has(ref) && (item.assignee === null || item.assignee === '' || isSeenName(item.assignee))
    return {
      ref,
      title: clip(item.title),
      status: statusOf(item, config),
      ...(item.team === undefined || item.team === null || item.team === '' ? {} : { team: clip(item.team) }),
      ...(item.assignee === null || item.assignee === '' ? {} : { assignee: clip(item.assignee) }),
      ...(typeof item.points === 'number' && Number.isInteger(item.points) && item.points >= 0 ? { points: item.points } : {}),
      ...(priority === undefined ? {} : { priority }),
      ...(effective === undefined ? {} : { effectivePriority: effective }),
      ...(canPrioritize && isTarget(ref) && !shared.has(ref) ? { prioritizeWith: ref } : {}),
      ...(canMove && isTarget(ref) && !shared.has(ref) ? { moveWith: ref } : {}),
      ...(changes.status === true && isChangeable ? { statusWith: ref } : {}),
      ...(changes.assign === true && isChangeable ? { assignWith: ref } : {}),
      pullRequests: pullRequestsOf(ref, openByIssue),
    }
  }
  const byOrder = (a: Ticket, b: Ticket): number => priorityRank(a.effectivePriority ?? null) - priorityRank(b.effectivePriority ?? null) || compareRefs(a.ref, b.ref)
  // A team with no scope answers for the items no team has: teams that share a board each list their own, so an item is listed by one team.
  const owns = (item: BoardItem): boolean => (config.team === undefined ? hasNoTeam(item) : isOwn(item, config.team))
  const children = Map.groupBy(
    tickets.filter((item) => rootOf(item) !== null),
    (item) => rootOf(item) as string,
  )
  // An epic is a ticket that others name as their parent, or that says it has sub-issues, and is itself under no epic on the board; the team whose Team it has answers for it.
  const epicRefs = new Set([...children.keys(), ...tickets.filter((item) => (item.subIssues ?? 0) > 0 && rootOf(item) === null).map(label)])
  const epics = [...epicRefs]
    .flatMap((ref) => {
      const epic = itemOf(ref)
      // A closed epic takes no new child, so it is given no place to make one.
      const createWith = canCreate && statusOf(epic ?? ({} as BoardItem), config) !== 'done' && isTarget(ref) ? { createWith: ref } : {}
      return epic !== undefined && owns(epic) ? [{ ...ticketOf(epic), ...createWith, children: (children.get(ref) ?? []).map(ticketOf).toSorted(byOrder) }] : []
    })
    .toSorted(byOrder)
  const withoutEpic = tickets.filter((item) => owns(item) && rootOf(item) === null && !epicRefs.has(label(item)) && isListedWithoutEpic(item, config, now)).map(ticketOf).toSorted(byOrder)
  const count = epics.reduce((sum, epic) => sum + 1 + epic.children.length, withoutEpic.length)
  if (epics.length > MOST_EPICS) return { status: 503, message: `the team has ${epics.length} epics, more than the ${MOST_EPICS} an answer may list` }
  if (count > MOST_TICKETS) return { status: 503, message: `the team has ${count} tickets, more than the ${MOST_TICKETS} an answer may list` }
  return { org, team, generatedAt, epics, withoutEpic, ...(canCreate ? { createWith: NEW_TICKET_TARGET } : {}), ...(changes.assign === true ? { assignees: [...assigneesOf(config)] } : {}) }
}

/** The board as the team's tickets are read from it, and the answer made from it; an error when the board has not been read. */
export function readTickets(deps: RuntimeDeps, org: string, team: string): { readonly items: readonly BoardItem[]; readonly answer: TicketsAnswer } | { readonly error: RuntimeError } {
  const { p, config, now, ports } = deps
  if (isRefreshDue(p, config, now)) deps.spawnRefresh()
  const whole = readWholeCopy(ports.board)
  if (whole === null && config.team !== undefined) return { error: { status: 503, message: 'the whole board has not been read yet (the teams of this machine share one copy of it); a refresh was started' } }
  const snapshot = whole === null ? loadSnapshot(p) : null
  if (whole === null && snapshot === null) return { error: { status: 503, message: 'the board has not been read yet; a refresh was started' } }
  const items = whole === null ? (snapshot?.items ?? []) : whole.board.items
  const generatedAt = new Date(whole === null ? (snapshot?.fetchedAt ?? now.toISOString()) : whole.fetchedAt).toISOString()
  const canCreate = createTicketOf(config) !== null && ports.ticketMaker !== null
  const answer = ticketsOf(items, config, org, team, generatedAt, ports.writer.setPriority !== undefined, now, canCreate, ports.writer.canSetStatus === true, { status: canChangeStatus(deps), assign: canChangeAssignee(deps) })
  return 'status' in answer ? { error: answer } : { items, answer }
}

/**
 * The tickets op. It reads the whole board as the teams of the machine last read it (so a child of another team is in its epic), and never the tracker: when
 * a refresh is due it starts one in the background, as `view` does. A team that is alone on its board needs no shared copy, since its own copy is the whole board.
 */
export function tickets(request: TicketsRequest, deps: RuntimeDeps): { readonly result: TicketsAnswer } | { readonly error: RuntimeError } {
  const read = readTickets(deps, request.org, request.team)
  return 'error' in read ? read : { result: read.answer }
}
